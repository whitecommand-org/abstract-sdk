import { test, expect } from "bun:test";
import { BaseSession } from "../src/session.ts";
import type { AgentEvent, Capabilities, Input, ProviderName, RunOptions } from "../src/types.ts";

const CAPS: Capabilities = {
  hooks: false,
  customTools: false,
  mcp: false,
  persistence: false,
  multimodalInput: false,
  reasoningStream: false,
  permissions: false,
  telemetry: false,
  cancel: false,
};

class FakeSession extends BaseSession {
  readonly provider: ProviderName = "codex";
  readonly capabilities = CAPS;
  readonly native = {};
  constructor(private script: AgentEvent[]) {
    super();
  }
  protected async *streamEvents(_input: Input, _options?: RunOptions) {
    for (const ev of this.script) yield ev;
  }
  async abort() {}
  async dispose() {}
}

const script: AgentEvent[] = [
  { type: "session.start", sessionId: "s-1", provider: "codex" },
  { type: "turn.start" },
  { type: "message", text: "Hello " },
  { type: "message", text: "world" },
  {
    type: "turn.complete",
    usage: { inputTokens: 5, outputTokens: 7 },
  },
  { type: "session.idle" },
];

test("run() folds messages into finalText and captures usage", async () => {
  const s = new FakeSession(script);
  const result = await s.run("hi");
  expect(result.finalText).toBe("Hello world");
  expect(result.usage).toEqual({ inputTokens: 5, outputTokens: 7 });
  expect(result.isError).toBe(false);
  expect(s.id).toBe("s-1");
});

test("run() prefers turn.complete.finalText when provided", async () => {
  const s = new FakeSession([
    { type: "message", text: "partial" },
    { type: "turn.complete", usage: null, finalText: "the real answer" },
  ]);
  const result = await s.run("hi");
  expect(result.finalText).toBe("the real answer");
});

test("on() dispatches typed and catch-all handlers", async () => {
  const s = new FakeSession(script);
  const messages: string[] = [];
  let allCount = 0;
  s.on("message", (e) => messages.push(e.text));
  s.on(() => allCount++);
  await s.run("hi");
  expect(messages).toEqual(["Hello ", "world"]);
  expect(allCount).toBe(script.length);
});

test("runStreamed yields every event in order", async () => {
  const s = new FakeSession(script);
  const types: string[] = [];
  for await (const ev of s.runStreamed("hi")) types.push(ev.type);
  expect(types).toEqual([
    "session.start",
    "turn.start",
    "message",
    "message",
    "turn.complete",
    "session.idle",
  ]);
});

test("session.error sets isError", async () => {
  const s = new FakeSession([{ type: "session.error", message: "nope" }]);
  const result = await s.run("hi");
  expect(result.isError).toBe(true);
});
