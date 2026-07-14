import { test, expect } from "bun:test";
import type { Thread, ThreadEvent } from "@openai/codex-sdk";
import {
  CodexSession,
  toCodexInput,
  toCodexOptions,
  toCodexThreadOptions,
} from "../src/adapters/codex.ts";

test("toCodexThreadOptions maps sandbox + permissionMode", () => {
  const opts = toCodexThreadOptions({
    model: "gpt-5",
    cwd: "/work",
    sandbox: "full-access",
    permissionMode: "bypass",
  });
  expect(opts.model).toBe("gpt-5");
  expect(opts.workingDirectory).toBe("/work");
  expect(opts.sandboxMode).toBe("danger-full-access");
  expect(opts.approvalPolicy).toBe("never");
});

test("toCodexThreadOptions never fakes unsupported permission modes", () => {
  // 'plan' has no Codex equivalent — must NOT become 'untrusted' (or anything).
  expect(toCodexThreadOptions({ permissionMode: "plan" }).approvalPolicy).toBeUndefined();
  expect(toCodexThreadOptions({ permissionMode: "accept-edits" }).approvalPolicy).toBeUndefined();
  expect(toCodexThreadOptions({ permissionMode: "auto" }).approvalPolicy).toBeUndefined();
});

test("toCodexThreadOptions maps reasoningEffort, additionalDirectories, webSearch", () => {
  const opts = toCodexThreadOptions({
    reasoningEffort: "high",
    additionalDirectories: ["/data"],
    webSearch: true,
  });
  expect(opts.modelReasoningEffort).toBe("high");
  expect(opts.additionalDirectories).toEqual(["/data"]);
  expect(opts.webSearchEnabled).toBe(true);
});

test("codex providerOptions reach the correct option bag (escape hatch wins)", () => {
  const thread = toCodexThreadOptions({
    sandbox: "read-only",
    providerOptions: { networkAccessEnabled: true, webSearchEnabled: false, sandboxMode: "workspace-write" },
  });
  expect(thread.networkAccessEnabled).toBe(true);
  expect(thread.webSearchEnabled).toBe(false);
  // providerOptions overrides the unified sandbox mapping.
  expect(thread.sandboxMode).toBe("workspace-write");

  const client = toCodexOptions({ providerOptions: { apiKey: "sk-x", baseUrl: "http://h" } });
  expect(client.apiKey).toBe("sk-x");
  expect(client.baseUrl).toBe("http://h");
});

test("toCodexInput maps structured parts", () => {
  expect(toCodexInput("hi")).toBe("hi");
  expect(
    toCodexInput([
      { type: "text", text: "look" },
      { type: "image", path: "/a.png" },
    ]),
  ).toEqual([
    { type: "text", text: "look" },
    { type: "local_image", path: "/a.png" },
  ]);
});

function fakeThread(events: ThreadEvent[]): Thread {
  return {
    id: "t-1",
    async runStreamed() {
      return {
        events: (async function* () {
          for (const e of events) yield e;
        })(),
      };
    },
    async run() {
      throw new Error("unused");
    },
  } as unknown as Thread;
}

test("CodexSession normalizes a full event stream", async () => {
  const events: ThreadEvent[] = [
    { type: "thread.started", thread_id: "t-42" },
    { type: "turn.started" },
    {
      type: "item.completed",
      item: { id: "m1", type: "agent_message", text: "Done." },
    },
    {
      type: "item.started",
      item: {
        id: "c1",
        type: "command_execution",
        command: "ls",
        aggregated_output: "",
        status: "in_progress",
      },
    },
    {
      type: "item.completed",
      item: {
        id: "c1",
        type: "command_execution",
        command: "ls",
        aggregated_output: "file.txt",
        exit_code: 0,
        status: "completed",
      },
    },
    {
      type: "turn.completed",
      usage: {
        input_tokens: 3,
        cached_input_tokens: 0,
        output_tokens: 4,
        reasoning_output_tokens: 0,
      },
    },
  ];

  const session = new CodexSession(fakeThread(events));
  const result = await session.run("do it");

  expect(session.id).toBe("t-42");
  expect(result.finalText).toBe("Done.");
  expect(result.usage).toEqual({
    inputTokens: 3,
    outputTokens: 4,
    cachedInputTokens: 0,
    reasoningTokens: 0,
  });

  const toolStart = result.events.find((e) => e.type === "tool.start");
  const toolDone = result.events.find((e) => e.type === "tool.complete");
  expect(toolStart && toolStart.type === "tool.start" && toolStart.tool.name).toBe(
    "command_execution",
  );
  expect(toolDone && toolDone.type === "tool.complete" && toolDone.tool.output).toBe("file.txt");
});

test("CodexSession surfaces incremental reasoning deltas", async () => {
  const events: ThreadEvent[] = [
    { type: "item.updated", item: { id: "r1", type: "reasoning", text: "Think" } },
    { type: "item.updated", item: { id: "r1", type: "reasoning", text: "Thinking" } },
    { type: "item.completed", item: { id: "r1", type: "reasoning", text: "Thinking hard" } },
  ];
  const session = new CodexSession(fakeThread(events));
  const deltas: string[] = [];
  for await (const ev of session.runStreamed("x")) {
    if (ev.type === "reasoning.delta") deltas.push(ev.text);
  }
  expect(deltas).toEqual(["Think", "ing"]);
});

test("capabilities reflect Codex limitations", () => {
  const session = new CodexSession(fakeThread([]));
  expect(session.capabilities.hooks).toBe(false);
  expect(session.capabilities.customTools).toBe(false);
  expect(session.capabilities.cancel).toBe(true);
});
