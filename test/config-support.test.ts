import { test, expect } from "bun:test";
import {
  CONFIG_SUPPORT,
  isConfigSupported,
  validateConfig,
} from "../src/config-support.ts";
import { UnsupportedConfigError } from "../src/errors.ts";

test("codex drops permissionMode 'plan' with a warning", () => {
  const { cleaned, warnings } = validateConfig("codex", { permissionMode: "plan" });
  expect(cleaned.permissionMode).toBeUndefined();
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toMatchObject({ provider: "codex", field: "permissionMode", value: "plan" });
});

test("codex keeps permissionMode 'bypass' and all sandbox values", () => {
  const { cleaned, warnings } = validateConfig("codex", {
    permissionMode: "bypass",
    sandbox: "read-only",
  });
  expect(cleaned.permissionMode).toBe("bypass");
  expect(cleaned.sandbox).toBe("read-only");
  expect(warnings).toHaveLength(0);
});

test("claude keeps all permission modes incl. plan", () => {
  const { cleaned, warnings } = validateConfig("claude", { permissionMode: "plan" });
  expect(cleaned.permissionMode).toBe("plan");
  expect(warnings).toHaveLength(0);
});

test("claude drops sandbox (uses SandboxSettings instead)", () => {
  const { cleaned, warnings } = validateConfig("claude", { sandbox: "read-only" });
  expect(cleaned.sandbox).toBeUndefined();
  expect(warnings[0]?.field).toBe("sandbox");
});

test("copilot drops sandbox and non-default permissionMode", () => {
  const { cleaned, warnings } = validateConfig("copilot", {
    sandbox: "workspace-write",
    permissionMode: "bypass",
  });
  expect(cleaned.sandbox).toBeUndefined();
  expect(cleaned.permissionMode).toBeUndefined();
  expect(warnings.map((w) => w.field).sort()).toEqual(["permissionMode", "sandbox"]);
});

test("'default' permissionMode is always allowed (no warning)", () => {
  for (const p of ["claude", "codex", "copilot"] as const) {
    const { warnings } = validateConfig(p, { permissionMode: "default" });
    expect(warnings).toHaveLength(0);
  }
});

test("providerOptions is always preserved", () => {
  const { cleaned } = validateConfig("codex", {
    permissionMode: "plan",
    providerOptions: { skipGitRepoCheck: true },
  });
  expect(cleaned.providerOptions).toEqual({ skipGitRepoCheck: true });
});

test("systemPrompt/maxTurns dropped for codex, kept for claude", () => {
  const codex = validateConfig("codex", { systemPrompt: "x", maxTurns: 3 });
  expect(codex.cleaned.systemPrompt).toBeUndefined();
  expect(codex.cleaned.maxTurns).toBeUndefined();
  expect(codex.warnings).toHaveLength(2);

  const claude = validateConfig("claude", { systemPrompt: "x", maxTurns: 3 });
  expect(claude.warnings).toHaveLength(0);
});

test("strict mode throws on the first violation", () => {
  expect(() => validateConfig("codex", { permissionMode: "plan" }, { strict: true })).toThrow(
    UnsupportedConfigError,
  );
  expect(() =>
    validateConfig("codex", { permissionMode: "bypass" }, { strict: true }),
  ).not.toThrow();
});

test("isConfigSupported reflects the matrix", () => {
  expect(isConfigSupported("codex", "permissionMode", "plan")).toBe(false);
  expect(isConfigSupported("codex", "permissionMode", "bypass")).toBe(true);
  expect(isConfigSupported("codex", "sandbox", "full-access")).toBe(true);
  expect(isConfigSupported("copilot", "sandbox")).toBe(false);
  expect(isConfigSupported("claude", "hooks")).toBe(true);
  expect(isConfigSupported("codex", "hooks")).toBe(false);
});

test("reasoningEffort value support differs per provider", () => {
  // 'max' is Claude-only; 'minimal' is Codex-only.
  expect(validateConfig("claude", { reasoningEffort: "max" }).warnings).toHaveLength(0);
  expect(validateConfig("claude", { reasoningEffort: "minimal" }).warnings).toHaveLength(1);

  expect(validateConfig("codex", { reasoningEffort: "minimal" }).warnings).toHaveLength(0);
  expect(validateConfig("codex", { reasoningEffort: "max" }).cleaned.reasoningEffort).toBeUndefined();

  expect(validateConfig("copilot", { reasoningEffort: "minimal" }).warnings).toHaveLength(1);
  expect(validateConfig("copilot", { reasoningEffort: "high" }).warnings).toHaveLength(0);

  // 'high' is the common value — supported everywhere.
  for (const p of ["claude", "codex", "copilot"] as const) {
    expect(validateConfig(p, { reasoningEffort: "high" }).cleaned.reasoningEffort).toBe("high");
  }
});

test("tool allow/deny + additionalDirectories + webSearch applicability", () => {
  // allowedTools: claude+copilot yes, codex no.
  expect(validateConfig("codex", { allowedTools: ["Bash"] }).cleaned.allowedTools).toBeUndefined();
  expect(validateConfig("claude", { allowedTools: ["Bash"] }).warnings).toHaveLength(0);
  expect(validateConfig("copilot", { disallowedTools: ["Bash"] }).warnings).toHaveLength(0);

  // additionalDirectories: claude+codex yes, copilot no.
  expect(validateConfig("copilot", { additionalDirectories: ["/x"] }).cleaned.additionalDirectories).toBeUndefined();
  expect(validateConfig("codex", { additionalDirectories: ["/x"] }).warnings).toHaveLength(0);

  // webSearch: claude+codex yes, copilot no.
  expect(validateConfig("copilot", { webSearch: true }).warnings).toHaveLength(1);
  expect(validateConfig("codex", { webSearch: true }).warnings).toHaveLength(0);
});

test("unrecognized providerOptions key warns but is kept (codex)", () => {
  const { cleaned, warnings } = validateConfig("codex", {
    providerOptions: { networkAccessEnabled: true, bogusKey: 1 },
  });
  expect(cleaned.providerOptions).toEqual({ networkAccessEnabled: true, bogusKey: 1 });
  const w = warnings.find((x) => x.field === "providerOptions");
  expect(w?.value).toBe("bogusKey");
  // networkAccessEnabled is a recognized codex key -> no warning for it.
  expect(warnings.filter((x) => x.field === "providerOptions")).toHaveLength(1);
});

test("CONFIG_SUPPORT exposes value sets for introspection", () => {
  const codex = CONFIG_SUPPORT.codex;
  expect("values" in codex.permissionMode && codex.permissionMode.values).toEqual([
    "default",
    "bypass",
  ]);
  expect("values" in codex.sandbox && codex.sandbox.values).toEqual([
    "read-only",
    "workspace-write",
    "full-access",
  ]);
});
