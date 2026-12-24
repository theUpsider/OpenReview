import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createTestPluginApi } from "./test/plugin-api.js";
import { expect, it, vi } from "vitest";
import plugin from "./index.js";

it("advertises only a native tab and keeps the separate gateway-authenticated HTTP route", () => {
  const api = createTestPluginApi({ id: "docreview", registerHttpRoute: vi.fn() });
  const register = vi.spyOn(api.session.controls, "registerControlUiDescriptor");
  plugin.register(api);
  expect(register).toHaveBeenCalledWith(
    expect.objectContaining({
      surface: "tab",
      id: "docreview",
      slug: "openreview",
      requiredScopes: ["operator.read"],
    }),
  );
  expect(register.mock.calls[0]?.[0]).not.toHaveProperty("path");
  expect(register.mock.calls[0]?.[0]).not.toHaveProperty("placement");
  expect(api.registerHttpRoute).toHaveBeenCalledWith(
    expect.objectContaining({
      path: "/plugins/docreview",
      match: "prefix",
      auth: "gateway",
    }),
  );
});

type RegisteredService = {
  start: (ctx: { config: Record<string, unknown>; stateDir: string }) => void | Promise<void>;
  stop?: (ctx: unknown) => void | Promise<void>;
};

type GatewayHandler = (options: {
  params: Record<string, unknown>;
  client: { internal?: Record<string, unknown> };
  respond: (ok: boolean, payload?: unknown, error?: unknown) => void;
}) => Promise<void>;

it("starts the service with gateway ports, runs pre-review in the background context and stops cleanly", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docreview-entry-"));
  let service: RegisteredService | undefined;
  try {
    const draft = path.join(root, "draft.md");
    await fs.writeFile(draft, "Alpha is wrong.\n");
    const registerService = vi.fn();
    const registerGatewayMethod = vi.fn();
    const runInBackgroundContext = vi.fn(<T>(run: () => T): T => run());
    const gatewayRequest = vi.fn(async () => ({ cards: {} }));
    const complete = vi.fn(async (input: { messages: { content: string }[] }) => {
      const prompt = input.messages[0]?.content ?? "";
      const quote = prompt.includes("Beta is wrong.") ? "Beta is wrong." : "Alpha is wrong.";
      return {
        text: JSON.stringify({ suggestions: [{ quote, comment: "Needs a decision." }] }),
        provider: "local",
        model: "reviewer",
      };
    });
    const api = createTestPluginApi({
      id: "docreview",
      pluginConfig: { fileRoots: [root], preAnnotation: { enabled: true, thinking: "off" } },
      runtime: {
        gateway: { request: gatewayRequest },
        system: { captureSessionEventTarget: vi.fn(), enqueueSessionEvent: vi.fn() },
        llm: { complete },
      },
      lifecycle: { runInBackgroundContext },
      registerService,
      registerGatewayMethod,
    });
    plugin.register(api);
    service = registerService.mock.calls[0]?.[0] as RegisteredService;
    expect(service).toMatchObject({ id: "docreview", apiVersion: 2 });
    const ctx = { config: {}, stateDir: path.join(root, "state") };
    await service!.start(ctx);

    const handler = (method: string): GatewayHandler => {
      const found = registerGatewayMethod.mock.calls.find(([name]) => name === method)?.[1];
      expect(found, `${method} registered`).toBeTypeOf("function");
      return found as GatewayHandler;
    };
    const ingest = async (
      params: Record<string, unknown>,
      internal: Record<string, unknown> = {},
    ) => {
      const respond = vi.fn();
      await handler("docreview.document.ingestBytes")({
        params,
        client: { internal },
        respond,
      });
      expect(respond.mock.calls[0]?.[0]).toBe(true);
      return (respond.mock.calls[0]?.[1] as { document: { id: string } }).document;
    };
    const status = async (documentId: string) => {
      const respond = vi.fn();
      await handler("docreview.preannotation.status")({
        params: { documentId },
        client: {},
        respond,
      });
      return { ok: respond.mock.calls[0]?.[0], body: respond.mock.calls[0]?.[1] };
    };

    const draftRespond = vi.fn();
    await handler("docreview.document.ingest")({
      params: { path: draft },
      client: {},
      respond: draftRespond,
    });
    expect(draftRespond.mock.calls[0]?.[0]).toBe(true);
    const draftDocument = (draftRespond.mock.calls[0]?.[1] as { document: { id: string } })
      .document;
    await vi.waitFor(async () => {
      expect(await status(draftDocument.id)).toMatchObject({
        ok: true,
        body: { status: "done", count: 1, model: "local/reviewer" },
      });
    });
    expect(runInBackgroundContext).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0]?.[0]).toMatchObject({
      purpose: "docreview.preannotation",
      reasoning: "off",
      messages: [expect.objectContaining({ role: "user" })],
    });

    const cardDocument = await ingest(
      {
        name: "card.md",
        contentBase64: Buffer.from("Beta is wrong.\n").toString("base64"),
        reference: "workboard-attachment:card-1:card.md",
        origin: { agentId: "writer", sessionKey: "agent:writer:chat", cardId: "card-1" },
      },
      { pluginRuntimeOwnerId: "workboard" },
    );
    await vi.waitFor(async () => {
      expect(await status(cardDocument.id)).toMatchObject({ ok: true, body: { status: "done" } });
    });
    const listRespond = vi.fn();
    await handler("docreview.documents.list")({ params: {}, client: {}, respond: listRespond });
    expect(listRespond.mock.calls[0]?.[0]).toBe(true);
    expect(gatewayRequest).toHaveBeenCalledWith(
      "workboard.reviewRequests.context",
      { cardIds: ["card-1"] },
      { scopes: ["operator.read"] },
    );

    await service!.stop?.(ctx);
    const afterStop = vi.fn();
    await handler("docreview.preannotation.status")({
      params: { documentId: draftDocument.id },
      client: {},
      respond: afterStop,
    });
    expect(afterStop.mock.calls[0]?.[0]).toBe(false);
  } finally {
    await service?.stop?.({});
    await fs.rm(root, { recursive: true, force: true });
  }
});
