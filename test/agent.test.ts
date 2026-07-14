import { test, expect } from "bun:test";
import { AbstractAgent } from "../src/agent.ts";
import {
  requireCapability,
  UnsupportedCapabilityError,
  UnsupportedConfigError,
} from "../src/errors.ts";
import type { Capabilities, ConfigWarning } from "../src/types.ts";

test("AbstractAgent.createSession returns a Codex-backed session offline", async () => {
  const agent = new AbstractAgent({ provider: "codex" });
  const session = await agent.createSession({ cwd: process.cwd() });
  expect(session.provider).toBe("codex");
  expect(typeof session.runStreamed).toBe("function");
});

test("agent defaults merge into per-session config", async () => {
  const agent = new AbstractAgent({ provider: "codex", defaults: { sandbox: "read-only" } });
  const session = await agent.createSession();
  // sandbox is consumed by the adapter; here we just confirm session construction succeeds.
  expect(session.provider).toBe("codex");
});

test("lenient mode warns (not throws) on inapplicable config", async () => {
  const warnings: ConfigWarning[] = [];
  const agent = new AbstractAgent({
    provider: "codex",
    onConfigWarning: (w) => warnings.push(w),
  });
  await agent.createSession({ permissionMode: "plan", providerOptions: { skipGitRepoCheck: true } });
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toMatchObject({ field: "permissionMode", value: "plan" });
});

test("strictConfig throws UnsupportedConfigError on inapplicable config", async () => {
  const agent = new AbstractAgent({ provider: "codex", strictConfig: true });
  await expect(agent.createSession({ permissionMode: "plan" })).rejects.toThrow(
    UnsupportedConfigError,
  );
});

test("configSupport exposes the provider matrix", () => {
  const support = AbstractAgent.configSupport("codex");
  expect("values" in support.permissionMode && support.permissionMode.values).toContain("bypass");
  const agent = new AbstractAgent({ provider: "claude" });
  expect(agent.configSupport().hooks).toBe(true);
});

test("requireCapability throws UnsupportedCapabilityError when missing", () => {
  const caps: Capabilities = {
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
  expect(() => requireCapability("codex", caps, "hooks")).toThrow(UnsupportedCapabilityError);
  expect(() => requireCapability("codex", { ...caps, hooks: true }, "hooks")).not.toThrow();
});
