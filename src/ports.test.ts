import { expect, it, vi } from "vitest";
import { createTestPluginApi } from "../test/plugin-api.js";
import type { CardFeedbackInput } from "./lifecycle.js";
import { createWorkboardPorts } from "./ports.js";

it("maps card facts, card feedback and session checks through gateway requests", async () => {
  const facts = {
    status: "blocked",
    archived: false,
    asks: true,
    reviewRequests: [],
  };
  const request = vi.fn(async (method: string) => {
    switch (method) {
      case "workboard.reviewRequests.context":
        return { cards: { "card-1": facts } };
      case "workboard.reviewRequests.feedback":
        return { wakeSessionKey: "agent:ops:chat", agentId: "ops" };
      case "sessions.describe":
        return { session: { key: "agent:ops:chat" } };
      default:
        return {};
    }
  });
  const ports = createWorkboardPorts(
    createTestPluginApi({ runtime: { gateway: { request } } }),
  );
  expect([...(await ports.cards(["card-1"])).entries()]).toEqual([["card-1", facts]]);
  expect(request).toHaveBeenCalledWith(
    "workboard.reviewRequests.context",
    { cardIds: ["card-1"] },
    { scopes: ["operator.read"] },
  );
  const input: CardFeedbackInput = {
    cardId: "card-1",
    documentId: "doc_1",
    deliveryId: "fb_1",
    outcome: "accepted",
    body: "OpenReview: accepted.",
  };
  await expect(ports.feedback.cardFeedback!(input)).resolves.toEqual({
    wakeSessionKey: "agent:ops:chat",
    agentId: "ops",
  });
  expect(request).toHaveBeenCalledWith(
    "workboard.reviewRequests.feedback",
    { ...input },
    { scopes: ["operator.write"] },
  );
  await expect(ports.feedback.sessionExists!("ops", "agent:ops:chat")).resolves.toBe(true);
  expect(request).toHaveBeenCalledWith(
    "sessions.describe",
    { key: "agent:ops:chat", agentId: "ops" },
    { scopes: ["operator.read"] },
  );
});

it("wakes a creator session through the system event API and surfaces refusals", async () => {
  const expectedTarget = { sessionId: "s1", generation: 2 };
  const captureSessionEventTarget = vi.fn(async () => expectedTarget);
  const enqueueSessionEvent = vi.fn(() => ({
    accepted: Promise.resolve({ ok: true as const, runId: "run-1" }),
  }));
  const ports = createWorkboardPorts(
    createTestPluginApi({
      runtime: {
        gateway: { request: vi.fn() },
        system: { captureSessionEventTarget, enqueueSessionEvent },
      },
    }),
  );
  await ports.feedback.wake!({
    agentId: "ops",
    sessionKey: "agent:ops:chat",
    text: "OpenReview feedback",
    idempotencyKey: "fb_1",
  });
  expect(captureSessionEventTarget).toHaveBeenCalledWith("ops", "agent:ops:chat");
  expect(enqueueSessionEvent).toHaveBeenCalledWith("OpenReview feedback", {
    agentId: "ops",
    sessionKey: "agent:ops:chat",
    expectedTarget,
    contextKey: "docreview:feedback:agent:ops:chat",
    idempotencyKey: "fb_1",
    deliveryContext: { channel: "webchat" },
  });

  const refused = createWorkboardPorts(
    createTestPluginApi({
      runtime: {
        gateway: { request: vi.fn() },
        system: {
          captureSessionEventTarget: vi.fn(async () => expectedTarget),
          enqueueSessionEvent: vi.fn(() => ({
            accepted: Promise.resolve({ ok: false as const, error: "session is gone" }),
          })),
        },
      },
    }),
  );
  await expect(
    refused.feedback.wake!({
      agentId: "ops",
      sessionKey: "agent:ops:chat",
      text: "OpenReview feedback",
      idempotencyKey: "fb_2",
    }),
  ).rejects.toThrow(/session is gone/u);
});
