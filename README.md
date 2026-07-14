# abstract-sdk

One portable TypeScript interface over three coding-agent SDKs:

- **Claude Code** — `@anthropic-ai/claude-agent-sdk`
- **OpenAI Codex** — `@openai/codex-sdk`
- **GitHub Copilot** — `@github/copilot-sdk`

Write agent code once; switch providers with a single flag. Provider differences are
exposed honestly through per-session `capabilities` rather than hidden.

> 📖 **Full guide, API reference, and a "common mistakes" section:** [`docs/USAGE.md`](docs/USAGE.md)

## Install

```bash
bun install
```

## Usage

```ts
import { AbstractAgent } from "./src/index.ts";

const agent = new AbstractAgent({ provider: "codex" }); // or "claude" | "copilot"
const session = await agent.createSession({ cwd: process.cwd(), sandbox: "read-only" });

// One-shot
const result = await session.run("List the files here");
console.log(result.finalText, result.usage);

// Streaming (normalized events across all providers)
for await (const event of session.runStreamed("Explain this repo")) {
  if (event.type === "message.delta") process.stdout.write(event.text);
}

// Event-emitter style
session.on("tool.start", (e) => console.log("tool:", e.tool.name));

await session.dispose();
```

One-shot convenience helper:

```ts
import { query } from "./src/index.ts";
const { finalText } = await query({ provider: "claude", prompt: "2+2?" });
```

## Capabilities

Each session declares what its provider supports. Feature gaps (e.g. Codex has no hooks or
SDK-level custom tools) are surfaced via `session.capabilities` and
`UnsupportedCapabilityError`, never silently ignored.

| Capability        | Claude | Codex | Copilot |
|-------------------|:------:|:-----:|:-------:|
| hooks             |   ✓    |   ✗   |    ✓    |
| customTools       |   ✓    |   ✗   |    ✓    |
| mcp               |   ✓    | (later) |  ✓    |
| persistence       |   ✓    |   ✓   |    ✓    |
| multimodalInput   |   ✓    |   ✓   |    ✓    |
| reasoningStream   |   ✓    |   ✓   |    ✓    |
| permissions       |   ✓    |   ✗   |    ✓    |
| cancel            |   ✓    |   ✓   |    ✓    |

## Normalized event model

`runStreamed()` and `on()` emit a single discriminated `AgentEvent` union:
`session.start` · `session.idle` · `session.error` · `turn.start` · `turn.complete` ·
`message(.delta)` · `reasoning(.delta)` · `tool.start|delta|complete` · `permission.request`
· `item` · `raw`. Every event carries `raw` with the untouched provider payload, and
`session.native` is an escape hatch to the underlying SDK object.

## Develop

```bash
bun test            # unit + bridge tests (offline, no API calls)
bunx tsc --noEmit   # typecheck incl. conformance assertions vs. real SDK types
bun run examples/smoke.ts codex   # live cross-provider smoke (needs creds)
```
