import { test, expect } from "bun:test";
import type { CopilotClient, CopilotSession, SessionEvent } from "@github/copilot-sdk";
import {
  CopilotSessionAdapter,
  mapCopilotEvent,
  toCopilotClientOptions,
  toCopilotSessionConfig,
} from "../src/adapters/copilot.ts";

function ev(partial: Record<string, unknown>): SessionEvent {
  return partial as unknown as SessionEvent;
}

test("mapCopilotEvent normalizes assistant + tool events", () => {
  expect(mapCopilotEvent(ev({ type: "assistant.message", data: { content: "hi" } }))).toEqual([
    { type: "message", text: "hi", raw: expect.anything() },
  ]);
  expect(
    mapCopilotEvent(ev({ type: "assistant.message_delta", data: { deltaContent: "x" } })),
  ).toEqual([{ type: "message.delta", text: "x", raw: expect.anything() }]);

  const toolComplete = mapCopilotEvent(
    ev({
      type: "tool.execution_complete",
      data: { toolCallId: "tc1", success: true, result: { content: "ok" } },
    }),
  );
  expect(toolComplete[0]?.type).toBe("tool.complete");
  expect(toolComplete[0] && toolComplete[0].type === "tool.complete" && toolComplete[0].tool.output).toBe(
    "ok",
  );
});

test("mapCopilotEvent maps usage to turn.complete", () => {
  const out = mapCopilotEvent(
    ev({ type: "assistant.usage", data: { inputTokens: 2, outputTokens: 9, cost: 0.01 } }),
  );
  expect(out[0]).toEqual({
    type: "turn.complete",
    usage: { inputTokens: 2, outputTokens: 9, cachedInputTokens: undefined, reasoningTokens: undefined, totalCostUsd: 0.01 },
    raw: expect.anything(),
  });
});

test("toCopilotClientOptions maps cwd, env, token + routes client providerOptions", () => {
  const opts = toCopilotClientOptions({
    cwd: "/w",
    env: { FOO: "bar" },
    providerOptions: { gitHubToken: "gho_x", logLevel: "debug", reasoningSummary: "auto" },
  });
  expect(opts.workingDirectory).toBe("/w");
  expect(opts.env).toEqual({ FOO: "bar" });
  expect(opts.gitHubToken).toBe("gho_x");
  expect(opts.useLoggedInUser).toBe(false);
  expect(opts.logLevel).toBe("debug"); // routed to client options
  // reasoningSummary is a session key, not a client key — must NOT leak into client options.
  expect((opts as Record<string, unknown>)["reasoningSummary"]).toBeUndefined();
});

test("toCopilotSessionConfig maps tools + reasoningEffort + spreads session providerOptions", () => {
  const cfg = toCopilotSessionConfig({
    model: "gpt-5",
    reasoningEffort: "high",
    allowedTools: ["bash"],
    disallowedTools: ["write"],
    providerOptions: {
      reasoningSummary: "auto", // session key → spread in
      logLevel: "debug", // client key → NOT spread into session config
    },
  }) as Record<string, unknown>;
  expect(cfg["model"]).toBe("gpt-5");
  expect(cfg["reasoningEffort"]).toBe("high");
  expect(cfg["availableTools"]).toEqual(["bash"]);
  expect(cfg["excludedTools"]).toEqual(["write"]);
  expect(cfg["reasoningSummary"]).toBe("auto");
  expect(cfg["logLevel"]).toBeUndefined();
});

// --- Fake CopilotSession to exercise the emitter -> generator bridge ---
function fakeSession(emit: SessionEvent[]): { session: CopilotSession; client: CopilotClient } {
  let handler: ((e: SessionEvent) => void) | undefined;
  const session = {
    sessionId: "cs-1",
    on(h: (e: SessionEvent) => void) {
      handler = h;
      return () => {
        handler = undefined;
      };
    },
    async send() {
      queueMicrotask(() => {
        for (const e of emit) handler?.(e);
      });
      return "msg-1";
    },
    async abort() {},
    async disconnect() {},
  } as unknown as CopilotSession;
  const client = { async stop() {} } as unknown as CopilotClient;
  return { session, client };
}

test("CopilotSessionAdapter bridges events and ends on session.idle", async () => {
  const { session, client } = fakeSession([
    ev({ type: "assistant.message_delta", data: { deltaContent: "Hel" } }),
    ev({ type: "assistant.message_delta", data: { deltaContent: "lo" } }),
    ev({ type: "assistant.message", data: { content: "Hello" } }),
    ev({ type: "session.idle", data: {} }),
  ]);
  const adapter = new CopilotSessionAdapter(client, session);
  const result = await adapter.run("hi");
  expect(result.finalText).toBe("Hello");
  expect(result.events[0]?.type).toBe("session.start");
  expect(result.events.some((e) => e.type === "message.delta")).toBe(true);
});
