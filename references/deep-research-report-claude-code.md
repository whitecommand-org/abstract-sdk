# Claude Agent SDK (TypeScript) – In-Depth Developer Guide

**Executive Summary:** The Claude Agent SDK (TypeScript) lets you programmatically build autonomous Claude agents with rich capabilities (built-in tools, streaming/multimodal input, subagents, memory, etc.). It runs a Claude Code CLI process under the hood, communicating via streams. You interact with it by calling `query()` (async generator) or its helpers, while configuring options (e.g. allowed tools, permissions, hooks). The SDK supports hooking into 12 lifecycle events (e.g. `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`, etc.), and can emit structured telemetry (OpenTelemetry spans, metrics, and log events). You can retrieve detailed data from each run: complete conversation transcripts (including intermediate reasoning and tool outputs), tool inputs/outputs (via hook callbacks or session APIs), session IDs and tool-use IDs, usage/cost metrics, and full execution traces. The SDK also supports advanced features of Claude Code (skills, slash-commands, project memory, plugins) via a `settingSources:['project']` option. This guide covers all core concepts, types, examples, event hooks, observability, and best practices for production automation. *(Assumes latest SDK v0.3.x in TypeScript.)*

## Capabilities & Features

- **Built-in Tools:** The SDK exposes all of Claude Code’s native tools. Key ones include file tools (`Read`, `Write`, `Edit`), shell (`Bash`, `PowerShell`), search (`Glob`, `Grep`), web (`WebSearch`, `WebFetch`), monitoring logs (`Monitor`), interactive prompts (`AskUserQuestion`), subagent orchestration (`Agent` tool), and more. (A full tool list is in the official Tools Reference.) Tools requiring sensitive access (like file writes, network) can be locked down by `allowedTools` or permission rules. Custom tools can be added via MCP servers or plugins.
- **Agent Loop & Modes:** By default the SDK runs a persistent *streaming* agent session. You supply user messages via an async generator to `query()`, and consume an async iterator of events/messages. There is also a *single-turn* mode that uses existing session state and exits after one result. Streaming mode supports multi-turn, interruptions, and real-time feedback; single-turn is simpler for one-off queries.
- **Sessions & Memory:** Each agent run has a unique `session_id`. By default the SDK remembers conversation history only in that session (no persistent long-term memory unless you implement one). You can resume or fork sessions (e.g. `forkSession`), and retrieve transcripts via `getSessionMessages(sessionId)`. The SDK can auto-save conversation state to disk or any storage if configured. You can also tag sessions (`tagSession`) and list past sessions (`listSessions`) with metadata.
- **Hooks & Permissions:** The SDK provides a rich hook system to monitor or control the agent’s actions. There are **12 hook events** (e.g. `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Stop`, `SubagentStart`, `SubagentStop`, `PreCompact`, `PermissionRequest`, `Notification`, `SessionEnd`). You register `HookCallback` functions under `options.hooks` keyed by event name. For example, a `PreToolUse` hook can *deny* a tool call before it runs. Each hook receives a typed input object (with fields like `hook_event_name`, `session_id`, `tool_name`, `tool_input`, etc.) and returns a `HookJSONOutput` (with `hookSpecificOutput`, optional `systemMessage` or `additionalContext`, etc.). The SDK also respects simpler permission settings: static allowlists/denylists (`allowedTools`/`disallowedTools`) and the interactive `canUseTool` prompt. 
- **Subagents:** Agents can spawn *subagents* via the `Agent` tool or skills. A subagent has its own context window and optional pinned working directory. Hooks and permissions apply across subagent contexts, and telemetry spans nest appropriately.
- **MCP (Model Context Protocol):** The SDK includes helpers for integrating external knowledge or tools via MCP. You can connect to remote MCP servers (`mcp_servers` parameter) and convert MCP prompts, tools, and resources with helper functions. This allows scaling to many tools and data sources.
- **Streaming & Multimodal Input:** The agent supports streaming user messages and receiving partial responses. It also supports **multimodal content**: you can attach images or other content blocks to user messages. For example, a user message’s `content` can be an array mixing text and image blocks (base64, URL, etc.). The agent will process visual input (e.g. diagrams) alongside text prompts for analysis.
- **Output Formats:** By default the agent’s outputs are rich content blocks. The final assistant response appears as a “result” message with `.result` field. You can also emit structured JSON output or use skills for structured tasks. Any tool error thrown as a `ToolError` can include rich content (text/images) as seen by the model.
- **Observability & Telemetry:** For production use, the SDK can export **OpenTelemetry** metrics, events, and traces from the Claude CLI process. Metrics include token and cost counters; log events include each prompt, API call, error, and tool result; traces (beta) include spans for each model request and tool invocation. Telemetry is configured via env vars (e.g. `CLAUDE_CODE_ENABLE_TELEMETRY=1`, `OTEL_METRICS_EXPORTER`, etc.).
- **Declarative Configuration:** All Claude Code project features are supported. By setting `settingSources: ['project']`, agents obey `.claude/` config files: *Skills* (reusable workflows), *Slash Commands*, *Memory* (`CLAUDE.md` instructions), and *Plugins*. These let you augment the agent with custom prompts, commands or tools defined in the codebase.
- **Security & Environment:** The SDK can run commands in a sandbox (e.g. no file or network I/O) for untrusted code. Settings like `sandbox.credentials` control if environment variables or credential files are inherited by sandboxed tools. Tools like `AskUserQuestion` surface user inputs securely. By default, the SDK does *not* use any Claude.ai login; you must supply an API key or cloud provider credentials (e.g. `export ANTHROPIC_API_KEY=...`, or set `CLAUDE_CODE_USE_BEDROCK=1` etc. for AWS/GCP/Azure integration). Anthropic’s policies forbid embedding a user login or custom rate-limiting for Claude.ai sessions.

## Core Concepts and Types

- **Client Entry Point:** You start queries with the `query(...)` function (or helper object). It returns an async iterable of messages/events for a session. All interactions (messages, tools, errors, events) come through this stream.
- **Messages and Events:** The SDK defines message types: 
  - **`SDKUserMessage`** (user input), 
  - **`SDKAssistantMessage`** (Claude’s thinking or partial response), 
  - **`SDKResultMessage`** (final assistant answer, or error result with `result` field), 
  - **`SDKSystemMessage`** (session metadata, e.g. an initial message with `subtype: "init"` carrying the `session_id`).  
  Each message has a `type` field (`"user"`, `"assistant"`, `"result"`, `"system"` etc.) and relevant fields (`message.content`, `result`, `data`, etc.). For example, the first `SystemMessage` of type `"init"` includes a unique `session_id`. During streaming, each partial turn or final result appears as a message event. You can inspect `message.type` and `message.subtype` to distinguish them.
- **Tool Results:** When the agent uses a tool, its output is reported back in the message stream. By default, a successful tool invocation yields an `AssistantMessage` (with content), followed by a `ResultMessage` containing `result`. In SDK v0.2.93+ the `ResultMessage` may include a `terminal_reason` field (e.g. `"completed"`, `"aborted_tools"`, `"max_turns"`) to indicate why the session ended.
- **AgentDefinition:** For subagents, you use the `AgentDefinition` interface to specify another agent’s prompt or agent name and a parent tool-use context. This lets you programmatically spawn or resume subagents with `parent_tool_use_id`.
- **Configuration Objects:** `ClaudeAgentOptions` (or `QueryOptions`) is the main config type: it includes fields like `allowedTools: string[]`, `disallowedTools`, `maxTurns`, `maxBudgetUsd`, `permissionMode` (e.g. `"restrict"` by default), `hooks` (an object mapping hook event names to matcher lists), `plugins`, `agents` (subagent definitions), and `env` (env vars to pass to CLI). For example:
  ```ts
  const options = { 
    allowedTools: ["Read","Edit","Bash"], 
    maxTurns: 5, 
    permissionMode: "restrict",
    settingSources: ["project"] 
  };
  ```
- **Hook Types:** The SDK exports types for hooks: `HookEvent` (a union of all event name literals) and `HookCallback` (the signature `(input, toolUseId, {signal}) => Promise<HookJSONOutput>`). Each event has a specific input interface (e.g. `PreToolUseHookInput` extends `BaseHookInput` with `tool_name` and `tool_input` fields). The output (`HookJSONOutput`) can include `hookSpecificOutput` (e.g. `permissionDecision`) plus optional `systemMessage` or `additionalContext` strings. See the Hooks guide for all event schemas.
- **Session Interfaces:** The SDK provides methods/types for session management: `SDKSessionInfo` (metadata like `session_id`, `createdAt`, `tag`), and methods like `listSessions()` (paginated list of `SDKSessionInfo`), `getSessionInfo(sessionId)` (details), `getSessionMessages(sessionId, {limit, offset, includeSystemMessages?})` (retrieve past conversation turns and tool events), and `tagSession(id, tag)` to annotate. Also `listSubagents(sessionId)` and `getSubagentMessages(subagentId)` let you inspect any subagent’s dialogue. 
- **Observability Types:** For telemetry, the SDK does not expose its own types, but you configure OpenTelemetry exporters via environment variables (`OTEL_METRICS_EXPORTER`, `OTEL_LOGS_EXPORTER`, etc.). Trace spans are named (`claude_code.interaction`, `claude_code.llm_request`, `claude_code.tool`, `claude_code.hook`).
- **Other Types:** You’ll also encounter `PermissionMode` (e.g. `"bypass" | "require"`), `McpServerStatus` (report on connected MCP tools), and other utility types (e.g. `ToolOutput`, `AgentToolOutput` for `Agent` tool results).

## Usage Examples (TypeScript)

**Authentication & Setup:** First install and configure your API key:  
```bash
npm install @anthropic-ai/claude-agent-sdk
export ANTHROPIC_API_KEY=your-api-key        # or set in your environment
```  
You may also run on AWS/GCP/Azure by setting env vars as shown in the docs.

**Basic Agent Loop:** This example streams the agent’s responses and prints the final result:  
```ts
import { query } from '@anthropic-ai/claude-agent-sdk';

async function runAgent() {
  for await (const msg of query({
    prompt: "List all files in the current directory",
    options: { allowedTools: ["Bash","Glob"] }
  })) {
    if (msg.type === "result" && msg.subtype === "success") {
      console.log("Agent result:", msg.result);
    }
  }
}
runAgent();
```
This runs an agent with `Bash` and `Glob` tools. It prints the final answer when a `ResultMessage` with `subtype: "success"` appears. If an error occurs, you can wrap the loop in a try/catch to handle it.

**Streaming Conversation with Image:** Use an async generator to yield user messages (including images):  
```ts
import { query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { readFile } from 'fs/promises';

async function* userPrompts(): AsyncGenerator<SDKUserMessage> {
  yield { type: "user", message: {role:"user", content:"Review the diagram below"} };
  // Attach an image in the next message
  const imgData = await readFile('diagram.png', 'base64');
  yield {
    type: "user",
    message: {
      role: "user",
      content: [
        {type: "text", text: "Architecture diagram:"},
        {type: "image", source: {type: "base64", media_type:"image/png", data: imgData}}
      ]
    }
  };
}

(async () => {
  for await (const msg of query({
    prompt: userPrompts(),
    options: { allowedTools: ["Read","Edit","Bash"] }
  })) {
    // Look for the final result message
    if (msg.type === "result" && msg.subtype === "success") {
      console.log("Answer:", msg.result);
    }
  }
})();
```
Here the agent first sees a text prompt, then an image upload (as a structured content block). The SDK processes the image for visual analysis while continuing the conversation.

**Using Hooks:** To intercept tool calls or user inputs, define hook callbacks. This example audits all `Edit` or `Write` calls:  
```ts
import { query, HookCallback } from '@anthropic-ai/claude-agent-sdk';

const auditHook: HookCallback = async (input, toolUseId) => {
  console.log(`Hook ${input.hook_event_name} on tool ${input.tool_name}, session ${input.session_id}`);
  return {};  // no-op (allow)
};

(async () => {
  for await (const msg of query({
    prompt: "Refactor the authentication module",
    options: {
      hooks: {
        PreToolUse: [
          { matcher: "Edit|Write", hooks: [auditHook] }
        ],
        PostToolUse: [
          { matcher: "Edit|Write", hooks: [auditHook] }
        ]
      }
    }
  })) {
    console.log(msg);
  }
})();
```
This registers `auditHook` for both `PreToolUse` and `PostToolUse` on `Edit`/`Write` tools. It logs each tool invocation. You could return `{ hookSpecificOutput: { permissionDecision: "deny", … } }` to block a call.

**Error Handling and Retries:** You can catch errors from the async generator. For example, if a missing file causes your prompt generator to throw, wrap the loop in `try/catch`. The SDK will report errors as result messages. Use options like `maxTurns`, `maxBudgetUsd`, or implement `retry` logic around the query call for resilience.

**MCP and Custom Tools:** To add custom tools, connect to an MCP server (using helpers from `@modelcontextprotocol/sdk`) or define a `betaTool`/`betaZodTool`. Then pass your tool definitions in `options.tools`. For brevity we omit code here, but the SDK provides helpers to register your JS functions as Claude-callable tools.

**Deployment Patterns:** In production, you might run agents in servers or containers. You can pre-warm the CLI with `await query.startup()` before serving requests. Configure telemetry by setting environment variables (see below). Ensure secrets (API keys) are loaded securely (e.g. via secrets manager) and not logged. For long sessions or many agents, consider tagging sessions (e.g. by user or job id) and using `listSessions`/`getSessionInfo` to monitor.

## Execution Tracking and Observability

- **Streaming vs Single:** The default *streaming* mode lets the agent run continuously. Each turn of the agent loop is reported incrementally. In *single-turn* mode (`maxTurns: 1` or equivalent), the SDK collects the whole turn and ends. Streaming mode can be interrupted (the generator can be broken to stop) and provides intermediate messages.
- **Session and Tool IDs:** Every run has a unique `session_id` (available in the first `SystemMessage`). Each tool invocation is assigned a `tool_use_id`. Hooks receive `tool_use_id` and `session_id` in their input, allowing you to correlate events. You can record these IDs to link outputs or audit logs. (For example, you could store `(session_id, tool_use_id, tool_input)` on `PreToolUse`, and match with `(tool_use_id, tool_output)` on `PostToolUse`.)
- **OpenTelemetry (Metrics, Logs, Traces):** When you enable telemetry (`CLAUDE_CODE_ENABLE_TELEMETRY=1` and exporters), the CLI emits:
  - **Metrics:** Counters for tokens used, costs spent, number of tool calls, etc..
  - **Log Events:** Structured events for each prompt sent, each API call made, any errors, and tool results.
  - **Traces:** (Beta) Span traces for each agent interaction. Span types include `claude_code.interaction` (one loop), `claude_code.llm_request` (each API call), `claude_code.tool` (each tool call), and `claude_code.hook` (hooks). Spans carry attributes like model name, latencies, and session ID. The `TRACEPARENT` context is automatically propagated so you can link agent spans into your app’s traces.
- **Telemetry Configuration:** You pass OTEL settings via env vars. For example:
  ```ts
  const env = {
    CLAUDE_CODE_ENABLE_TELEMETRY: "1",
    OTEL_METRICS_EXPORTER: "otlp",
    OTEL_LOGS_EXPORTER: "otlp",
    OTEL_TRACES_EXPORTER: "otlp",
    OTEL_EXPORTER_OTLP_ENDPOINT: "https://your.collector:4318",
    CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: "1", // enable trace spans
    ...process.env
  };
  // Pass these into options.env or container configuration
  ```
  Now the SDK’s CLI will push telemetry to your observability backend. (For local testing, the `console` exporter prints JSON to STDOUT, but this must not be used with the SDK’s pipe.)
- **Logs and Debugging:** You can run the CLI in debug mode (`--debug` flag) or set `CLAUDE_CODE_DEBUG_FILE=<path>` to capture verbose logs of hook execution, CLI decisions, etc. Hook scripts write stdout/stderr to a debug log. This is useful for troubleshooting hook matching or CLI errors (though it does not affect the SDK output stream).
- **Tracking Cost & Usage:** Besides telemetry, the SDK exposes usage data. After a query, the final `ResultMessage` includes `message.usage` (input/output tokens, etc.). You can also call `agent.getContextUsage()` to see how prompt tokens were spent. For longer-term tracking, Anthropic’s Usage API (via the Claude API) can give you monthly and weekly token usage or allow listing of current rate-limit windows. The SDK v0.3.x added `SDKRateLimitInfo` with weekly usage fields.
- **Exit Reasons:** The final result message (or hook output) may include an `exit_code` and `terminal_reason` explaining why the loop ended (completed normally, hit max turns or budget, user abort, tool error, etc.).

## Event Handling: Receivers and Payloads

There are multiple ways to receive data and events from a running agent:

- **SDK Streaming API:** The primary interface is the `query()` async iterator. You receive every message/event as it occurs. Each message object has a `type` and content:
  - e.g. `{ type: "assistant", message: {content: "Thinking..."}}`,
  - or `{ type: "result", result: "Final answer."}`.
  - System messages may appear: e.g. `{ type: "system", subtype: "init", data: {session_id: "..."} }`.
  This stream covers intermediate thoughts, tool calls, notifications, and the final answer. You simply `for await (const msg of query(...))` to handle each.
- **Hook Callbacks:** By registering callbacks via `options.hooks`, you get *callbacks* on lifecycle events. These are in-process listeners, not part of the query stream (unless you opt into emitting them). For example, on `PreToolUse`, your `HookCallback(input, toolUseId, ctx)` fires before a tool runs. You can examine and modify `input.tool_input` or return a decision. When your hook returns, you do not automatically get an event in `query()`, but if you enable the `includeHookEvents` option, the SDK will emit synthetic messages of types `hook_started`, `hook_progress`, and `hook_response` in the stream, with JSON payloads of hook input/output. The hook events’ input payload includes fields like `session_id`, `tool_use_id`, `tool_name`, `tool_input`, etc. (see example below).  
- **Webhooks (HTTP Hooks):** The underlying CLI supports HTTP webhooks: you can configure a hook in a JSON settings file to POST to an external endpoint on certain events. The SDK itself does not call webhooks directly, but you can simulate this by writing a hook script that does an HTTP fetch. (E.g. a `UserPromptSubmit` hook could POST the user input to your web service before allowing the agent to proceed.)
- **Polling/Clients:** For backend monitoring, you can use `getSessionMessages()` to poll the session transcript. This returns a list of all message and tool events (as JSON) from that session. By repeatedly calling it or using pagination (`limit`, `offset`), you can monitor progress or retrieve logs after completion.
- **Event Payload Schemas:** Each hook event name has a defined JSON schema. For example, a `PreToolUse` hook input might look like:
  ```json
  {
    "hook_event_name": "PreToolUse",
    "session_id": "sess-123",
    "tool_use_id": "tu-456",
    "tool_name": "Edit",
    "tool_input": { "file_path": "app.js", "patch": "--- ..." }
  }
  ```
  A hook’s return JSON follows the `HookJSONOutput` shape. To deny a tool call, for instance, you’d return:
  ```json
  {
    "hookSpecificOutput": {
      "hookEventName": "PreToolUse",
      "permissionDecision": "deny",
      "permissionDecisionReason": "Protected file"
    }
  }
  ```
  (This matches the types shown in the hooks reference.)  
- **Example Handler:** A sample `UserPromptSubmit` hook payload contains the submitted prompt text and session info. An SDK user’s handler might be:
  ```ts
  const userHook: HookCallback = async (input) => {
    if (input.hook_event_name === 'UserPromptSubmit') {
      console.log(`User said: ${input.prompt}`);
      // Optionally append guidance or block
      return { systemMessage: "Formatting your code..." };
    }
    return {};
  };
  ```
- **Comparing Methods:** The table below summarizes how you can capture agent activity:

  | **Method**                 | **Description / Use**                                | **Data Captured**                                                       |
  |----------------------------|------------------------------------------------------|-------------------------------------------------------------------------|
  | **Streaming API (`query()`)** | Async iterable of message events                   | Conversation turns, final answer, tool results, notifications           |
  | **Hook Callbacks**         | In-process JS functions via `options.hooks`         | Pre/Post tool calls, user inputs, stops, subagent start/stop, etc.      |
  | **Telemetry (OpenTelemetry)** | Exports to OTLP collector (`metrics`, `logs`, `traces`) | Token/cost counters, each API call and tool invocation as spans, structured logs with prompts/errors |
  | **Session APIs** (`getSessionMessages`) | Poll transcript or history after run       | All messages (including system/tool events) from a session (JSON) |
  | **External Hooks (HTTP)**  | Custom HTTP endpoints (via hook scripts/settings)    | Any event you configure (e.g. POST on `UserPromptSubmit`)               |

## Data and Observability

**Retrievable Data:** The SDK surfaces nearly every piece of runtime data:

- **Intermediate Steps:** Every reasoning turn and tool invocation appears in the output stream or session log. In streaming mode, you see partial Assistant messages (`type: "assistant"`) and each final `type: "result"`.
- **Tool I/O:** You can inspect tool inputs in hook callbacks (e.g. `input.tool_input`). Tool outputs are returned by `ResultMessage.result`. The session transcript (via `getSessionMessages`) contains entries for each tool call with its input and output (including stack traces on failure).
- **Agent State:** The full conversation context (system/user/assistant messages) is in the transcript file. The SDK provides `getSessionMessages` (with `includeSystemMessages` flag) which returns the JSON of all messages in order, including the initial system prompt and session metadata.
- **Memory Contents:** If your project has a `.claude/CLAUDE.md`, it is sent as context on session start. The CLI does not maintain long-term memory beyond that. However, any in-session memory (facts or docs you feed to Claude) appears as `assistant` messages or system context in the transcript.
- **Embeddings:** (Not directly in agent mode.) If you use embedded lookups or the embedding API separately, that is external to this SDK.
- **Token Usage & Cost:** The final message (`result`) includes a `.usage` object showing `input_tokens`, `output_tokens`, and `total_tokens`. Alternatively, exported metrics include token counters. There is also a token-count breakdown by prompt section available via `getContextUsage()`.
- **Cost Metrics:** Telemetry metrics include `cost_usd` counters. The SDK also respects a `maxBudgetUsd` option to stop if a cost limit is hit.
- **Provenance:** Each piece of output is tagged by context: `session_id` and `tool_use_id` allow tracing who did what. Telemetry spans also carry `session.id`. When subagents run, their spans are linked under the parent’s span chain.
- **Execution Traces:** Full traces (if enabled) provide a timeline of the agent’s actions. Spans have attributes like model, prompt text length, command executed, exit codes, etc. You can filter by `session_id` to view the entire run across services.
- **Event Payloads:** The SDK can (if enabled) output its own event payloads. For example, if `includeHookEvents` is true, you will see JSON messages in the stream named `"hook_started"`, `"hook_progress"`, and `"hook_response"`. Each contains the full hook input and output JSON.

**Data Schema (Sample):** The following JSON excerpt (abbreviated) shows a `PreToolUse` hook event payload that the SDK might supply to your callback:

```json
{
  "hook_event_name": "PreToolUse",
  "session_id": "sess-abc123",
  "tool_use_id": "tool-789",
  "tool_name": "Edit",
  "tool_input": { "path": "server.js", "diff": { /* patch data */ } }
}
```

A hook callback returning a denial would send back something like:

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "deny",
    "permissionDecisionReason": "Cannot edit core files"
  }
}
```

These schemas match the SDK’s TypeScript types (e.g. `PreToolUseHookInput` and `HookJSONOutput`). For full schemas, see the official Hooks Reference.

<table>
<thead>
<tr><th>Method</th><th>Description</th><th>Data/Events</th></tr>
</thead>
<tbody>
<tr><td><b>query() (Async Iterable)</b></td>
<td>Primary streaming API. Use `for await` to consume messages as they arrive.</td>
<td>All agent messages: system notifications, assistant text (partial/full), tool outputs (`result`), termination reason.</td>
</tr>
<tr><td><b>Hooks (callbacks)</b></td>
<td>Register `options.hooks` (e.g. PreToolUse, Stop) to run JS code on events.</td>
<td>Hook-specific input (tool name, user prompt, etc.) and output (e.g. modified inputs, decisions). Useful for logging, gating, or injecting context.</td>
</tr>
<tr><td><b>OpenTelemetry (via OTLP)</b></td>
<td>Enable CLI telemetry via env vars. Data is sent to your collector.</td>
<td><ul><li><b>Metrics</b>: tokens used, costs, session counts, lines read/written, etc.</li><li><b>Logs/Events</b>: each prompt, API call, error, tool result, etc.</li><li><b>Spans</b>: `claude_code.interaction`, `.llm_request`, `.tool`, `.hook`, etc. (with attributes like model, latency).</li></ul></td>
</tr>
<tr><td><b>Session Polling (API)</b></td>
<td>Periodic calls like `getSessionMessages(sessionId)` to retrieve the transcript.</td>
<td>Full conversation history of a session (JSON), including all messages, tool inputs/outputs, and system events.</td>
</tr>
<tr><td><b>Custom Webhooks</b></td>
<td>Not built-in, but you can script hooks to HTTP endpoints.</td>
<td>You control: could POST user inputs or decisions to your service, or trigger on custom events like `UserPromptSubmit`.</td>
</tr>
</tbody>
</table>

## Security, Rate Limits & Best Practices

- **Authentication:** Use API keys or cloud credentials. Do **not** embed user logins. As Anthropic requires, agent-based apps must use the official APIs (key or cloud flags) rather than any `claude.ai` login flow.
- **Permissions:** Restrict tools with `allowedTools` or hooks. For example, disallow `Bash` if risky. The SDK’s hook system lets you enforce security policies programmatically (e.g. deny editing `.env` files as shown above). Always handle user input carefully, especially before passing it to shell commands.
- **Rate Limits:** The Claude API has usage quotas. The SDK can check usage via the Usage API. Monitor token usage and costs (from telemetry or `message.usage`) and set sensible `maxTurns` or `maxBudgetUsd`. The SDK’s rate-limit info now includes a 7-day rolling window and per-model caps. In high-load scenarios, consider external rate limiting (e.g. limit queries per minute in your server).
- **Data Handling:** Logs and telemetry may contain prompts or code. Mask any sensitive data if sending to third-party observability. The SDK allows scrubbing attributes or disabling session_id in metrics.
- **Deployment:** Run agents in isolated processes (the SDK does this by default). You can configure a sandbox mode (`options.sandbox`) to forbid file or network access from tools. Regularly update the SDK to get security fixes. Follow Anthropic’s branding and legal guidelines (don’t present your app as “Claude Code” and comply with their Terms).
- **Debugging:** Use `--debug` mode or `CLAUDE_CODE_DEBUG_LOG_LEVEL=verbose` for deep diagnostics. Keep debug logs separate. For live systems, log only necessary info and use sampling for telemetry to control cost.

</br>

**Sources:** Official Anthropic Claude Agent SDK documentation and repository, as well as changelogs and API reference for the latest TypeScript SDK. The above information comes from Anthropic’s docs (claude.com) and SDK repo (anthropics/claude-agent-sdk-typescript). The SDK is assumed to be the latest stable v0.3.x.  (For complete API reference, see Anthropic’s docs or GitHub.)