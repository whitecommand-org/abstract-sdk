/**
 * Single source of truth for *which* `SessionConfig` fields (and enum values) actually apply
 * to each provider. The abstraction is honest: anything not supported here is dropped with a
 * warning (or throws in strict mode) instead of being silently faked.
 *
 * Grounded in the installed SDK type definitions:
 *  - codex   `ThreadOptions` (`sandboxMode`, `approvalPolicy` — no plan mode, no systemPrompt)
 *  - claude  `Options` (`permissionMode` incl. `plan`, `systemPrompt`, `hooks`, `mcpServers`)
 *  - copilot `SessionConfig` (no sandbox / no static permission mode; per-action handler)
 */
import { UnsupportedConfigError } from "./errors.ts";
import type {
  ConfigWarning,
  PermissionMode,
  ProviderName,
  ReasoningEffort,
  Sandbox,
  SessionConfig,
} from "./types.ts";

/** A scalar field is either supported (`true`) or unsupported with a reason. */
export type FieldSupport = true | { reason: string };

/** An enum field that supports only a subset of values. */
export interface ValueSupport<T extends string> {
  values: T[];
  /** Why the *other* values are unsupported. */
  reason: string;
}

/** What a single provider supports, field by field. */
export interface ProviderConfigSupport {
  model: FieldSupport;
  cwd: FieldSupport;
  env: FieldSupport;
  systemPrompt: FieldSupport;
  maxTurns: FieldSupport;
  /** Supported sandbox values, or a reason the field is unsupported entirely. */
  sandbox: ValueSupport<Sandbox> | { reason: string };
  /** Supported permission modes — always includes `"default"` (a no-op override). */
  permissionMode: ValueSupport<PermissionMode>;
  /** Supported reasoning-effort values, or a reason the field is unsupported entirely. */
  reasoningEffort: ValueSupport<ReasoningEffort> | { reason: string };
  allowedTools: FieldSupport;
  disallowedTools: FieldSupport;
  additionalDirectories: FieldSupport;
  webSearch: FieldSupport;
  hooks: FieldSupport;
  mcpServers: FieldSupport;
  tools: FieldSupport;
}

const ALL_SANDBOX: Sandbox[] = ["read-only", "workspace-write", "full-access"];
const ALL_PERMISSION_MODES: PermissionMode[] = [
  "default",
  "auto",
  "accept-edits",
  "bypass",
  "plan",
];

export const CONFIG_SUPPORT: Record<ProviderName, ProviderConfigSupport> = {
  claude: {
    model: true,
    cwd: true,
    env: true,
    systemPrompt: true,
    maxTurns: true,
    sandbox: {
      reason:
        "Claude controls access via permissionMode + a structured SandboxSettings object, " +
        "not a simple enum; pass providerOptions.sandbox to use it.",
    },
    permissionMode: { values: ALL_PERMISSION_MODES, reason: "" },
    reasoningEffort: {
      values: ["low", "medium", "high", "xhigh", "max"],
      reason: "Claude's effort levels do not include 'minimal'.",
    },
    allowedTools: true,
    disallowedTools: true,
    additionalDirectories: true,
    webSearch: true,
    hooks: true,
    mcpServers: true,
    tools: { reason: "Claude exposes custom tools via MCP servers (mcpServers), not `tools`." },
  },
  codex: {
    model: true,
    cwd: true,
    env: true,
    systemPrompt: { reason: "Codex has no system-prompt option; prepend instructions to the prompt." },
    maxTurns: { reason: "Codex does not expose a max-turns limit." },
    sandbox: { values: ALL_SANDBOX, reason: "" },
    permissionMode: {
      values: ["default", "bypass"],
      reason:
        "Codex only has an approval policy; 'auto', 'accept-edits' and 'plan' have no Codex " +
        "equivalent (Codex has no plan mode). Use sandbox to limit access.",
    },
    reasoningEffort: {
      values: ["minimal", "low", "medium", "high", "xhigh"],
      reason: "Codex reasoning effort does not include 'max'.",
    },
    allowedTools: { reason: "The Codex SDK has no tool allow-list." },
    disallowedTools: { reason: "The Codex SDK has no tool deny-list." },
    additionalDirectories: true,
    webSearch: true,
    hooks: { reason: "The Codex SDK does not support hooks." },
    mcpServers: { reason: "Codex MCP is configured via providerOptions.config, not mcpServers." },
    tools: { reason: "The Codex SDK does not support SDK-level custom tools." },
  },
  copilot: {
    model: true,
    cwd: true,
    env: true,
    systemPrompt: {
      reason: "Not wired in this version; use providerOptions or session.native systemMessage.",
    },
    maxTurns: { reason: "Copilot does not expose a max-turns limit." },
    sandbox: {
      reason: "Copilot has no sandbox; access is gated per-action via onPermissionRequest.",
    },
    permissionMode: {
      values: ["default"],
      reason:
        "Copilot has no static permission mode; control approvals via " +
        "providerOptions.onPermissionRequest.",
    },
    reasoningEffort: {
      values: ["low", "medium", "high", "xhigh"],
      reason: "Copilot reasoning effort does not include 'minimal' or 'max'.",
    },
    allowedTools: true,
    disallowedTools: true,
    additionalDirectories: {
      reason: "Copilot has no additionalDirectories; use cwd / providerOptions.baseDirectory.",
    },
    webSearch: { reason: "Copilot has no web-search toggle in the SDK." },
    hooks: { reason: "Not wired in this version; use session.native." },
    mcpServers: { reason: "Not wired in this version; use session.native." },
    tools: { reason: "Not wired in this version; use session.native." },
  },
};

/** Is `field` (optionally with a specific enum `value`) supported by `provider`? */
export function isConfigSupported(
  provider: ProviderName,
  field: keyof ProviderConfigSupport,
  value?: string,
): boolean {
  const support = CONFIG_SUPPORT[provider][field];
  if (field === "sandbox" || field === "permissionMode" || field === "reasoningEffort") {
    const vs = support as ValueSupport<string> | { reason: string };
    if (!("values" in vs)) return false;
    return value === undefined ? true : vs.values.includes(value);
  }
  return (support as FieldSupport) === true;
}

/** Native option keys that `providerOptions` may carry, routed to the correct option bag. */
export const CODEX_CLIENT_OPTION_KEYS = ["codexPathOverride", "baseUrl", "apiKey", "config"] as const;
export const CODEX_THREAD_OPTION_KEYS = [
  "model",
  "sandboxMode",
  "workingDirectory",
  "skipGitRepoCheck",
  "modelReasoningEffort",
  "networkAccessEnabled",
  "webSearchMode",
  "webSearchEnabled",
  "approvalPolicy",
  "additionalDirectories",
] as const;
export const COPILOT_CLIENT_OPTION_KEYS = [
  "workingDirectory",
  "baseDirectory",
  "env",
  "gitHubToken",
  "useLoggedInUser",
  "telemetry",
  "logLevel",
  "sessionIdleTimeoutSeconds",
  "connection",
  "mode",
] as const;

/**
 * Recognized `providerOptions` keys per provider, used only to warn on likely typos.
 * `"*"` (claude) means "anything goes" (Claude merges all options through directly).
 * Copilot's session surface is large, so its remaining keys are accepted without warning.
 */
export const KNOWN_PROVIDER_OPTION_KEYS: Record<ProviderName, readonly string[] | "*"> = {
  claude: "*",
  codex: [...CODEX_CLIENT_OPTION_KEYS, ...CODEX_THREAD_OPTION_KEYS],
  copilot: "*",
};

/** Scalar fields validated for presence/absence of support. */
const SCALAR_FIELDS: Array<keyof ProviderConfigSupport> = [
  "model",
  "cwd",
  "env",
  "systemPrompt",
  "maxTurns",
  "allowedTools",
  "disallowedTools",
  "additionalDirectories",
  "webSearch",
  "hooks",
  "mcpServers",
  "tools",
];

/**
 * Validate `config` against a provider's support matrix. Returns a `cleaned` copy with every
 * unsupported field/value removed (so adapters never see — and never fake — them) plus the
 * list of warnings. In `strict` mode the first violation throws `UnsupportedConfigError`.
 *
 * `providerOptions` (the escape hatch) is always preserved untouched.
 */
export function validateConfig(
  provider: ProviderName,
  config: SessionConfig,
  options: { strict?: boolean } = {},
): { cleaned: SessionConfig; warnings: ConfigWarning[] } {
  const support = CONFIG_SUPPORT[provider];
  const cleaned: SessionConfig = { ...config };
  const warnings: ConfigWarning[] = [];

  const reject = (field: keyof SessionConfig, reason: string, value?: string) => {
    if (options.strict) throw new UnsupportedConfigError(provider, field, value);
    warnings.push({ provider, field, reason, ...(value !== undefined ? { value } : {}) });
    delete cleaned[field];
  };

  for (const field of SCALAR_FIELDS) {
    if (config[field as keyof SessionConfig] === undefined) continue;
    const fs = support[field] as FieldSupport;
    if (fs !== true) reject(field as keyof SessionConfig, fs.reason);
  }

  // sandbox — field-level support, then value-level.
  if (config.sandbox !== undefined) {
    const s = support.sandbox;
    if (!("values" in s)) reject("sandbox", s.reason, config.sandbox);
    else if (!s.values.includes(config.sandbox)) reject("sandbox", s.reason, config.sandbox);
  }

  // permissionMode — value-level only ("default" is always allowed).
  if (config.permissionMode !== undefined && config.permissionMode !== "default") {
    const pm = support.permissionMode;
    if (!pm.values.includes(config.permissionMode)) {
      reject("permissionMode", pm.reason, config.permissionMode);
    }
  }

  // reasoningEffort — field-level support, then value-level.
  if (config.reasoningEffort !== undefined) {
    const re = support.reasoningEffort;
    if (!("values" in re)) reject("reasoningEffort", re.reason, config.reasoningEffort);
    else if (!re.values.includes(config.reasoningEffort)) {
      reject("reasoningEffort", re.reason, config.reasoningEffort);
    }
  }

  // providerOptions — never dropped (escape hatch), but warn on keys we don't recognize
  // so typos surface instead of being silently ignored by the adapter routing.
  const known = KNOWN_PROVIDER_OPTION_KEYS[provider];
  if (known !== "*" && config.providerOptions) {
    for (const key of Object.keys(config.providerOptions)) {
      if (!known.includes(key)) {
        warnings.push({
          provider,
          field: "providerOptions",
          value: key,
          reason: `Unrecognized providerOptions key "${key}" for ${provider}; it will be ignored.`,
        });
      }
    }
  }

  return { cleaned, warnings };
}
