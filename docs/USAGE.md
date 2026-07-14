# Abstract Agent SDK — Complete Usage Guide

One portable TypeScript interface over three coding-agent SDKs:

| Provider | Underlying package | Native shape |
|----------|--------------------|--------------|
| `claude` | `@anthropic-ai/claude-agent-sdk` | `query()` async generator |
| `codex`  | `@openai/codex-sdk` | `Codex → Thread → run/runStreamed` |
| `copilot`| `@github/copilot-sdk` | `CopilotClient → CopilotSession → send/on` |

You write agent code once against `AbstractAgent` / `Session`, and switch providers with a
single flag. Provider differences are **exposed** through `session.capabilities` and a
typed `UnsupportedCapabilityError`, never silently hidden.

---

## 1. Install & prerequisites

```bash
bun install
```

Each provider authenticates differently. Set the credentials for whichever provider(s) you use:

| Provider | Auth | Notes |
|----------|------|-------|
| `claude`  | `ANTHROPIC_API_KEY` | Or Bedrock/Vertex env vars. |
| `codex`   | `codex login` (ChatGPT) or `CODEX_API_KEY` | **Requires the cwd to be a git repo** unless you pass `skipGitRepoCheck`. |
| `copilot` | `COPILOT_GITHUB_TOKEN` (or `GH_TOKEN` / `GITHUB_TOKEN`) | Token prefixes `gho_`, `ghu_`, `github_pat_` (not classic `ghp_`). |

> The Copilot and Claude adapters spawn a CLI child process. **Always call
> `session.dispose()`** (or use the one-shot `query()` helper) so the process is torn down.

---

## 2. Quick start

### One-shot

```ts
import { query } from "../src/index.ts";

const result = await query({
  provider: "claude",            // "claude" | "codex" | "copilot"
  prompt: "What is 2 + 2?",
  config: { cwd: process.cwd() },
});

console.log(result.finalText);   // "4"
console.log(result.usage);       // { inputTokens, outputTokens, ... }
// query() creates a session, runs once, and disposes for you.
```

### Reusable agent + session

```ts
import { AbstractAgent } from "../src/index.ts";

const agent = new AbstractAgent({
  provider: "codex",
  defaults: { cwd: process.cwd(), sandbox: "workspace-write" }, // applied to every session
});

const session = await agent.createSession();   // createSession is ASYNC — await it
try {
  const r1 = await session.run("List the files here");
  const r2 = await session.run("Now summarize the README");   // same conversation
} finally {
  await session.dispose();
}
```

---

## 3. The three ways to consume a turn

All three work on **every** provider; pick whichever fits your app.

### a) `run()` — one-shot, aggregated

```ts
const result = await session.run("Explain this repo");
// RunResult: { finalText, events[], usage, isError, native }
```

`run()` internally drains `runStreamed()` and folds the events for you, so you don't have to
worry about the `message` vs `message.delta` distinction (see §7, pitfall #1).

### b) `runStreamed()` — async generator of normalized events

```ts
for await (const event of session.runStreamed("Refactor auth")) {
  switch (event.type) {
    case "message.delta": process.stdout.write(event.text); break; // streamed chunks
    case "message":       console.log(event.text); break;          // full reply in one go
    case "tool.start":    console.log("tool:", event.tool.name); break;
    case "turn.complete": console.log("usage:", event.usage); break;
  }
}
```

### c) `on()` — event-emitter style

```ts
const off = session.on("tool.start", (e) => console.log(e.tool.name));
session.on((e) => log(e));            // catch-all: receives every event
// ...
off();                                // unsubscribe
await session.run("do the thing");    // handlers fire during run() and runStreamed()
```

---

## 4. The normalized event model

`runStreamed()` and `on()` emit a single discriminated union, `AgentEvent`. Every variant
carries `raw` (the untouched provider payload) for full-fidelity consumers.

| `event.type` | Payload | When |
|--------------|---------|------|
| `session.start` | `sessionId`, `provider` | First event; id is also stored on `session.id`. |
| `session.idle` | — | Turn finished, agent idle. |
| `session.error` | `message` | Provider/stream error. Sets `RunResult.isError`. |
| `turn.start` | — | A turn began. |
| `turn.complete` | `usage`, `finalText?` | Turn ended; carries token/cost usage. |
| `message.delta` | `text` | Incremental assistant text (token streaming). |
| `message` | `text` | Complete assistant reply delivered at once. |
| `reasoning.delta` | `text` | Incremental extended-thinking text. |
| `reasoning` | `text` | Complete reasoning block. |
| `tool.start` | `tool: ToolCall` | A tool invocation started. |
| `tool.delta` | `tool: ToolCall` | Tool produced incremental output. |
| `tool.complete` | `tool: ToolCall` | Tool finished (`status: completed`/`failed`). |
| `permission.request` | `request` | Capability-gated approval request. |
| `item` | `itemType`, `raw` | A provider item with no normalized mapping (e.g. Codex `todo_list`). |
| `raw` | `raw` | Any provider event with no mapping. |

```ts
interface ToolCall { id: string; name: string; input?: unknown; output?: string; status?: "running" | "completed" | "failed" }
interface Usage    { inputTokens: number; outputTokens: number; cachedInputTokens?: number; reasoningTokens?: number; totalCostUsd?: number }
```

> **Which events actually fire is provider-dependent.** Claude/Copilot tend to stream
> `message.delta`; Codex usually emits a single `message`. Handle both. (See §7, pitfall #1.)

---

## 5. Configuration

`SessionConfig` is the portable subset. Each adapter consumes what it supports and ignores
the rest. Pass per-agent defaults via `new AbstractAgent({ defaults })` and/or per-session via
`createSession(config)` (session config is merged over the defaults).

```ts
interface SessionConfig {
  model?: string;
  cwd?: string;
  sandbox?: "read-only" | "workspace-write" | "full-access";
  permissionMode?: "default" | "auto" | "accept-edits" | "bypass" | "plan";
  reasoningEffort?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  allowedTools?: string[];
  disallowedTools?: string[];
  additionalDirectories?: string[];
  webSearch?: boolean;
  systemPrompt?: string;
  maxTurns?: number;
  env?: Record<string, string>;
  hooks?: Record<string, unknown>;       // reserved — see wiring table below
  tools?: unknown[];                      // reserved — see wiring table below
  mcpServers?: Record<string, unknown>;  // reserved — see wiring table below
  providerOptions?: Record<string, unknown>; // escape hatch — see §5.2
}
```

### Applicability matrix — which fields actually apply to each provider

This is the **authoritative** matrix. A field/value marked ✗ for a provider is **not** silently
faked — it is dropped with a warning (or throws in strict mode). See §5.1.

| Field | claude | codex | copilot |
|-------|--------|-------|---------|
| `model` / `cwd` / `env` | ✅ | ✅ | ✅ |
| `systemPrompt` | ✅ | ✗ (no such option) | ✗ (use `providerOptions`/native) |
| `maxTurns` | ✅ | ✗ | ✗ |
| `sandbox` (`read-only`/`workspace-write`/`full-access`) | ✗ (Claude uses a `SandboxSettings` object + `permissionMode`) | ✅ all 3 → `sandboxMode` (`full-access`→`danger-full-access`) | ✗ (no sandbox; per-action `onPermissionRequest`) |
| `permissionMode` | ✅ all (`accept-edits`→`acceptEdits`, `bypass`→`bypassPermissions`, `plan`, `auto`, `default`) | ⚠️ only `default` + `bypass`→`never`. **`auto`/`accept-edits`/`plan` have no Codex equivalent** | ✗ only `default`; use `providerOptions.onPermissionRequest` |
| `reasoningEffort` | ✅ `low`/`medium`/`high`/`xhigh`/`max` → `effort` (no `minimal`) | ✅ `minimal`/`low`/`medium`/`high`/`xhigh` → `modelReasoningEffort` (no `max`) | ✅ `low`/`medium`/`high`/`xhigh` → `reasoningEffort` (no `minimal`/`max`) |
| `allowedTools` / `disallowedTools` | ✅ → `allowedTools`/`disallowedTools` | ✗ (no tool filtering) | ✅ → `availableTools`/`excludedTools` |
| `additionalDirectories` | ✅ | ✅ | ✗ (use `cwd`/`providerOptions.baseDirectory`) |
| `webSearch` | ✅ → allow/deny `WebSearch` tool | ✅ → `webSearchEnabled` | ✗ |
| `hooks` | ✅ → `Options.hooks` | ✗ | ✗ (not wired) |
| `mcpServers` | ✅ → `Options.mcpServers` | ✗ | ✗ (not wired) |
| `tools` | ✗ (use `mcpServers`) | ✗ | ✗ |

Key facts to remember:
- **`plan` is Claude-only.** Codex has no plan mode; Copilot can't be forced into one via config.
- **`sandbox` is effectively Codex-only** here (Claude's is a different shape, not wired).
- **`auto` / `accept-edits` are Claude-only.**
- **`reasoningEffort` works on all three, but value sets differ:** `minimal` is Codex-only, `max` is Claude-only.
- **`additionalDirectories` is Claude+Codex; `allowedTools`/`disallowedTools` are Claude+Copilot.**

### 5.1 What happens to inapplicable config

By default the agent **drops** the field and **warns**; it never applies a misleading mapping.

```ts
const agent = new AbstractAgent({
  provider: "codex",
  onConfigWarning: (w) => log(w),     // default: console.warn
});
await agent.createSession({ permissionMode: "plan" });
// → warns: permissionMode "plan" not supported by codex; dropped. Run proceeds normally.
```

Opt into fail-fast with `strictConfig` (throws `UnsupportedConfigError`):

```ts
const agent = new AbstractAgent({ provider: "codex", strictConfig: true });
await agent.createSession({ permissionMode: "plan" }); // throws UnsupportedConfigError
```

Introspect support up front instead of trial-and-error:

```ts
import { AbstractAgent, isConfigSupported, CONFIG_SUPPORT } from "../src/index.ts";

AbstractAgent.configSupport("codex").permissionMode; // { values: ["default","bypass"], reason }
isConfigSupported("codex", "permissionMode", "plan"); // false
isConfigSupported("codex", "sandbox", "full-access"); // true
CONFIG_SUPPORT.copilot.sandbox;                       // { reason: "Copilot has no sandbox…" }
```

`providerOptions` is the escape hatch and is **never** dropped — use it to reach
provider-native knobs the portable config doesn't cover. Keys are routed to the correct native
option bag, and **escape-hatch values override** the unified-field mappings. Unrecognized keys
are kept but produce a typo-detection warning (codex only; claude/copilot accept any key).

### 5.2 Provider-specific escape hatch (`providerOptions`)

Every native option is now reachable. Recognized keys are routed as follows:

| Provider | Routed `providerOptions` keys |
|----------|-------------------------------|
| `codex` (client) | `apiKey`, `baseUrl`, `config` (raw `--config` object), `codexPathOverride` |
| `codex` (thread) | `model`, `sandboxMode`, `workingDirectory`, `skipGitRepoCheck`, `modelReasoningEffort`, `networkAccessEnabled`, `webSearchMode`, `webSearchEnabled`, `approvalPolicy`, `additionalDirectories` |
| `copilot` (client) | `workingDirectory`, `baseDirectory`, `env`, `gitHubToken`, `useLoggedInUser`, `telemetry`, `logLevel`, `sessionIdleTimeoutSeconds`, `connection`, `mode` |
| `copilot` (session) | any other key → spread into the Copilot `SessionConfig` (e.g. `onPermissionRequest`, `reasoningSummary`, `contextTier`, `infiniteSessions`, `customAgents`, `mcpServers`) |
| `claude` | any key — shallow-merged directly onto the Claude `Options` object |

```ts
// Reach Codex-specific knobs not in the portable config:
await agent.createSession({
  sandbox: "workspace-write",
  providerOptions: {
    networkAccessEnabled: true,   // → ThreadOptions.networkAccessEnabled
    webSearchMode: "live",        // → ThreadOptions.webSearchMode
  },
});
// A typo like `providerOptions: { netwrokAccess: true }` is kept but warns.
```

Example — run Codex outside a git repo with full file access:

```ts
const agent = new AbstractAgent({
  provider: "codex",
  defaults: {
    cwd: process.cwd(),
    sandbox: "workspace-write",
    permissionMode: "bypass",
    providerOptions: { skipGitRepoCheck: true },
  },
});
```

---

## 6. Capabilities — what each provider supports

`session.capabilities` advertises what the **provider** can do. Check it before relying on a
feature, and use `requireCapability` to fail loudly.

```ts
import { requireCapability } from "../src/index.ts";

if (session.capabilities.permissions) {
  session.on("permission.request", (e) => console.log(e.request.description));
}

// Throws UnsupportedCapabilityError("codex", "hooks") on Codex:
requireCapability(session.provider, session.capabilities, "hooks");
```

| Capability | claude | codex | copilot |
|------------|:------:|:-----:|:-------:|
| hooks | ✓ | ✗ | ✓ |
| customTools | ✓ | ✗ | ✓ |
| mcp | ✓ | ✗* | ✓ |
| persistence | ✓ | ✓ | ✓ |
| multimodalInput | ✓ | ✓ | ✓ |
| reasoningStream | ✓ | ✓ | ✓ |
| permissions | ✓ | ✗ | ✓ |
| telemetry | ✓ | ✗* | ✓ |
| cancel | ✓ | ✓ | ✓ |

\* Codex *can* do MCP/telemetry via raw CLI `config`, but it is not surfaced through the
unified API in this version — reach it with `providerOptions.config` or `session.native`.

### ⚠️ Capability ≠ wired in this version

`capabilities.hooks === true` means the **provider** supports hooks, **not** that the unified
`config.hooks`/`config.tools`/`config.mcpServers` fields are forwarded for that provider yet.
Current wiring of the reserved fields:

| Reserved field | claude | codex | copilot |
|----------------|--------|-------|---------|
| `config.hooks` | ✅ forwarded to `Options.hooks` | ❌ ignored | ❌ ignored (use `providerOptions`/`native`) |
| `config.mcpServers` | ✅ forwarded to `Options.mcpServers` | ❌ ignored | ❌ ignored |
| `config.tools` | ❌ not wired (use MCP) | ❌ ignored | ❌ ignored |

For not-yet-wired features, drop down to the underlying SDK via `session.native` (typed as
the real `Thread` / `CopilotSession` / Claude driver object).

---

## 7. Common mistakes & gotchas

**0. `permissionMode: "plan"` (or `auto`/`accept-edits`) only works on Claude.**
Codex has no plan mode and no per-category approval; Copilot has no static permission mode.
Setting these on the wrong provider drops them with a warning (or throws under `strictConfig`)
— it is **not** applied. Likewise `sandbox` only applies to Codex here. Check the §5
applicability matrix or `AbstractAgent.configSupport(provider)` before relying on a field.

**1. Only handling `message.delta` (missing the reply).**
Codex usually emits the full answer as a single `message` event, not streamed `message.delta`
chunks. If your stream loop only handles `message.delta`, the reply silently disappears.
→ Handle **both** `message` and `message.delta`, or just use `session.run()` (it folds them).

```ts
case "message.delta": buffer += event.text; break;
case "message":       if (!buffer) console.log(event.text); break; // avoid double-print
```

**2. Forgetting `await session.dispose()`.**
Copilot/Claude spawn a CLI child process. Without `dispose()` the process lingers and your
program may not exit. Prefer `try { … } finally { await session.dispose() }`, the one-shot
`query()` helper, or `await using session = …` (sessions implement `Symbol.asyncDispose`).

**3. `createSession()` is async.**
It returns a `Promise<Session>` (Copilot starts a server first). `await` it — calling
`.run()` on the promise will throw.

**4. Codex requires a git repo.**
Running Codex in a non-git cwd throws. Either run inside a repo or set
`providerOptions: { skipGitRepoCheck: true }`.

**5. `sandbox` + `permissionMode` interaction (Codex).**
`sandbox: "read-only"` blocks file writes regardless of approval policy. If the agent needs to
edit files, use `sandbox: "workspace-write"` (or `"full-access"`). On Codex only
`permissionMode: "bypass"` is honored (→ `approvalPolicy: "never"`, no interactive prompts);
other modes are dropped (see pitfall #0). Combine `sandbox` + `bypass` deliberately.

**6. Expecting `config.hooks`/`config.tools` to work everywhere.**
They are currently forwarded only as shown in the wiring table (§6) — `hooks`/`mcpServers` to
Claude only. On other providers they are no-ops today. Use `session.native` meanwhile.

**7. `systemPrompt` is Claude-only.**
Codex and Copilot ignore it. To steer Codex, prepend instructions to your prompt or pass
`providerOptions.config`.

**8. `env` replaces the environment on Codex.**
The Codex CLI stops inheriting `process.env` once `env` is set. The adapter merges a
string-only view of `process.env` back in for you — but if you override `PATH`/`HOME`,
make sure they're still valid.

**9. Multimodal image paths must exist and be local.**
`{ type: "image", path }` is read from disk (Claude → base64, Codex → `local_image`,
Copilot → file attachment). A missing/remote path will fail. Only pass images when
`capabilities.multimodalInput` is true.

**10. Reasoning events are model-dependent.**
`capabilities.reasoningStream` is true, but `reasoning`/`reasoning.delta` only fire for models
that actually emit extended thinking. Don't assume they'll appear.

**11. A turn that never goes idle can hang `runStreamed()`.**
The loop ends when the provider signals completion (`turn.completed`/`session.idle`). If you
need a hard stop, pass `RunOptions.signal` and/or call `session.abort()`.

**12. `abort()` and Claude.**
`session.abort()` aborts via an internal `AbortController`. Claude's `query.interrupt()` only
applies to streaming-input mode and is best-effort here; the abort controller is the reliable
path. Check `capabilities.cancel` first.

---

## 8. Cancellation

```ts
const controller = new AbortController();
const p = session.run("long task…", { signal: controller.signal });
setTimeout(() => controller.abort(), 5_000);   // or: await session.abort()
```

`RunOptions`:

```ts
interface RunOptions {
  signal?: AbortSignal;   // honored when capabilities.cancel === true
  outputSchema?: unknown; // JSON schema for structured output (codex/claude; copilot ignores)
}
```

---

## 9. Persistence & resuming

All three persist conversations; resume with the session id captured from `session.id` (or the
`session.start` event):

```ts
const id = session.id;                 // store this
// later / another process:
const resumed = await agent.resumeSession(id!, { cwd: process.cwd() });
await resumed.run("continue where we left off");
```

- **claude** → `Options.resume`
- **codex** → `resumeThread(id)` (state in `~/.codex/sessions`)
- **copilot** → `client.resumeSession(id)`

---

## 10. The `native` escape hatch

When you need a provider feature the unified API doesn't cover yet, reach the real SDK object:

```ts
import type { Thread } from "@openai/codex-sdk";
const thread = session.native as Thread;     // codex
// import type { CopilotSession } from "@github/copilot-sdk"; // copilot
```

---

## 11. Errors

```ts
import {
  AbstractSdkError,           // base class
  UnsupportedCapabilityError, // requested an unsupported capability
  UnsupportedConfigError,     // strictConfig: a config field/value doesn't apply to provider
  ProviderError,              // wraps an underlying SDK error
} from "../src/index.ts";
```

---

## 12. Live smoke test

```bash
bun run examples/smoke.ts codex   "List files, then stop."
bun run examples/smoke.ts claude
bun run examples/smoke.ts copilot
```

Same consumer code path drives all three — proof the abstraction holds.

## 13. Development

```bash
bun test            # 23 offline unit/bridge tests (no API calls)
bunx tsc --noEmit   # typecheck + conformance assertions vs. real SDK types
```
