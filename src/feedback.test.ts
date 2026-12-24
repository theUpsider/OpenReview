import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { FeedbackOutbox, type FeedbackRecord } from "./feedback.js";

const CLOCK = () => new Date("2026-12-22T10:00:00.000Z");

function delivery(id: string) {
  return {
    id,
    documentId: "doc_1",
    outcome: "accepted" as const,
    revisionId: "rev_1",
    verdictAt: "2026-12-22T10:00:00.000Z",
    notBefore: "2026-12-22T10:00:00.000Z",
    graceMs: 0,
  };
}

it("releases the exclusive claim when a pass fails", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docreview-outbox-"));
  try {
    const outbox = new FeedbackOutbox({ root, now: CLOCK, log: () => {} });
    const id = "fb_abc123";
    await outbox.enqueue(delivery(id));
    // A circular payload makes the write after the sender fail, exercising the error path.
    outbox.setSender(async (record) => {
      (record as FeedbackRecord & { self?: FeedbackRecord }).self = record;
    });
    await expect(outbox.tick()).rejects.toThrow();
    const claim = path.join(root, "outbox", `${id}.json.claim`);
    await expect(fs.access(claim)).rejects.toThrow();
    const delivered = vi.fn();
    outbox.setSender(async (record) => {
      delivered(record.id);
    });
    await outbox.tick();
    expect(delivered).toHaveBeenCalledWith(id);
    expect((await outbox.read(id))?.state).toBe("delivered");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("logs a failing background pass triggered by retry", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docreview-outbox-"));
  try {
    const logs: string[] = [];
    const outbox = new FeedbackOutbox({
      root,
      now: CLOCK,
      log: (message) => logs.push(message),
    });
    await outbox.enqueue(delivery("fb_abc125"));
    const tick = vi.spyOn(outbox, "tick").mockRejectedValueOnce(new Error("tick boom"));
    try {
      await expect(outbox.retry("fb_abc125")).resolves.toMatchObject({ id: "fb_abc125" });
      await vi.waitFor(() =>
        expect(logs.some((line) => line.includes("feedback outbox pass failed"))).toBe(true),
      );
    } finally {
      tick.mockRestore();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("logs a failing initial pass started in the background", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docreview-outbox-"));
  try {
    const logs: string[] = [];
    const outbox = new FeedbackOutbox({
      root,
      now: CLOCK,
      log: (message) => logs.push(message),
    });
    await outbox.enqueue(delivery("fb_abc124"));
    outbox.setSender(async (record) => {
      (record as FeedbackRecord & { self?: FeedbackRecord }).self = record;
    });
    outbox.start(60_000);
    try {
      await vi.waitFor(() =>
        expect(logs.some((line) => line.includes("feedback outbox pass failed"))).toBe(true),
      );
    } finally {
      outbox.stop();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
