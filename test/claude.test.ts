import { test, expect } from "bun:test";
import { createClaudeSession, toClaudeOptions } from "../src/adapters/claude.ts";

test("toClaudeOptions maps core fields and permission mode", () => {
  const opts = toClaudeOptions({
    model: "claude-opus-4-8",
    cwd: "/proj",
    systemPrompt: "be terse",
    maxTurns: 3,
    permissionMode: "accept-edits",
  });
  expect(opts.model).toBe("claude-opus-4-8");
  expect(opts.cwd).toBe("/proj");
  expect(opts.systemPrompt).toBe("be terse");
  expect(opts.maxTurns).toBe(3);
  expect(opts.permissionMode).toBe("acceptEdits");
  expect(opts.includePartialMessages).toBe(true);
});

test("toClaudeOptions threads resume id", () => {
  const opts = toClaudeOptions({}, "session-xyz");
  expect(opts.resume).toBe("session-xyz");
});

test("toClaudeOptions maps reasoningEffort, tool lists, and webSearch", () => {
  const opts = toClaudeOptions({
    reasoningEffort: "max",
    additionalDirectories: ["/data"],
    allowedTools: ["Bash"],
    disallowedTools: ["WebFetch"],
    webSearch: true,
  });
  expect(opts.effort).toBe("max");
  expect(opts.additionalDirectories).toEqual(["/data"]);
  expect(opts.allowedTools).toEqual(["Bash", "WebSearch"]); // webSearch folded in
  expect(opts.disallowedTools).toEqual(["WebFetch"]);
});

test("toClaudeOptions disables web search via disallowedTools", () => {
  const opts = toClaudeOptions({ webSearch: false });
  expect(opts.disallowedTools).toEqual(["WebSearch"]);
});

test("Claude session reports full capabilities", () => {
  const session = createClaudeSession({});
  expect(session.provider).toBe("claude");
  expect(session.capabilities.hooks).toBe(true);
  expect(session.capabilities.customTools).toBe(true);
  expect(session.capabilities.multimodalInput).toBe(true);
});
