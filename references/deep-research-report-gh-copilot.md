# Executive Summary  
The GitHub Copilot Agent SDK for TypeScript lets developers embed Copilot’s AI agent runtime into Node.js apps and services. It provides classes like **`CopilotClient`** and **`Session`** to create agent sessions, send prompts, and receive results. Key capabilities include agentic workflows (streaming LLM responses, multi-step reasoning), built-in and custom tools (including MCP servers), session persistence (pause/resume), fine-grained prompt customization, and comprehensive observability (events, logging, OpenTelemetry). Authentication is flexible (GitHub OAuth tokens, environment variables or even BYOK for third-party models). The SDK emits rich events for every agent action – AI message deltas, tool invocations, progress updates, permission requests, and session lifecycle events – which can be consumed via callbacks or event emitters. Developers can also register pre/post hooks to intercept tool calls, transform results, or inject context. All request/response data (prompts, intermediate reasoning, tool outputs, usage stats) are accessible, with well-defined TypeScript types. Error handling is supported via events and hook callbacks, and the SDK integrates with OpenTelemetry for tracing. Below is a detailed, developer-centric overview of the SDK’s features, usage patterns, events and data flows.

## Capabilities & Features  
The Copilot SDK offers rich agentic capabilities:  

- **LLM Agent Loop**: Turn-based interaction (“assistant.turn_start/end”, “assistant.intent”, “assistant.message”) with streaming deltas and final answers.  
- **Custom Tools & MCP**: Register synchronous or asynchronous tools (e.g. shell, edit, grep or custom code). Connect to GitHub’s Model Context Protocol (MCP) servers. Override or extend built-in tools.  
- **Session Persistence**: Sessions retain conversation history, tool state, and context. By default state is in-memory, but can be persisted (giving session IDs, mountable state directories, or cloud-backed sessions) so workflows can pause/resume or survive restarts.  
- **Prompt Customization**: Fine-grained control over the agent’s system prompt (modify identity, tone, tool rules, etc.) without rebuilding it entirely.  
- **Hooks & Observability**: Intercept agent behavior at key points: pre/post tool calls, session start/end, permission and user input requests. Subscribe to streaming events (assistant thinking, message deltas, tool progress, errors, usage) for logging, UI updates, or metrics. The SDK supports OpenTelemetry tracing (W3C context propagation across client/server/tool calls) via a `TelemetryConfig`.  
- **Authentication**: Supports GitHub OAuth (interactive or via GitHub App tokens), environment tokens (e.g. `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`), and BYOK for OpenAI/Microsoft/Anthropic keys. The `CopilotClient` auto-detects credentials or accepts explicit `gitHubToken` in options.  
- **Toolchains & Integration**: Can be used in local scripts, web services, or CI/CD pipelines. Integration examples include CI runners (GitHub Actions, Jenkins, Azure Pipelines) and multi-agent frameworks (e.g. Microsoft Agent Framework).  
- **Rate Limits & Quotas**: Uses standard Copilot usage quotas/credits (no additional SDK-specific limits reported).  

These features are summarized in the official changelog and docs.  

## Core Concepts and Components  
- **`CopilotClient`**: The entrypoint. Instantiates the SDK, manages the Copilot CLI process, and provides methods like `createSession()`, `resumeSession()`, `listSessions()`, and `stop()`. It takes options (`CopilotClientOptions`) for auth, telemetry, timeouts, etc.  
- **`Session` (or `CopilotSession`)**: Represents a conversation. Created via `client.createSession(config)`. Contains methods to send user prompts (`send()` / `sendAndWait()`), stream events (`session.on(...)`), and respond to permission or input requests (`respondToPermission`, `respondToUserInput`, etc.). A session maintains state (history, working directory, etc.).  
- **Tools**: Functions registered with a session for the agent to call. In TS, use `session.registerTool(toolName, handler)` or helper APIs (e.g. `defineTool`) to expose custom functionality. Tools can be async and produce structured results.  
- **Hooks**: Callback functions in `SessionConfig.hooks` for intercepting agent workflow. Available hooks include `onPreToolUse`, `onPostToolUse`, `onSessionStart`, `onSessionEnd`, `onUserPromptSubmitted`, `onPermissionRequest`, etc. Hooks receive input context and can allow/deny or modify tool calls and alter prompts.  
- **Event Emitter**: Sessions emit `SessionEvent`s. Use `session.on(eventType, handler)` or `session.on(handler)` to subscribe. Common event types: assistant (turn_start, reasoning_delta, message, turn_end), tool (execution_start, progress, execution_complete, user_requested), permission/user_input/elicitation requests, session lifecycle (idle, error, shutdown), etc.  
- **Configuration (`SessionConfig`)**: When creating a session, configure: model, temperature, streaming (bool), initial prompts, working directory, `hooks`, `onPermissionRequest` handler, `sessionId` for persistence, and advanced settings like `infiniteSessions` for context window compaction.  
- **Lifecycle**: Typical flow:  
  1. **Create Session**: `const session = await client.createSession(config)`.  
  2. **Send Prompts**: `await session.sendAndWait({ prompt: "..." })` or `.send()`. With `streaming: true`, intermediate deltas arrive via events.  
  3. **Tool Invocations**: When the model requests a tool (as part of a message), the SDK emits a `assistant.message` with `toolRequests[]`. The SDK (Copilot CLI) automatically runs allowed tools, or calls hook to decide. The tool is executed (emitting `tool.execution_*` events). The result is injected back.  
  4. **Receive Response**: The final assistant answer is available (in events or the resolved send promise).  
  5. **Repeat or End**: Can send more prompts, or end. `session.disconnect()` gracefully ends the session.  

Each session has a unique `sessionId` and each turn/tool-call has unique IDs (`turnId`, `toolCallId`) for correlating events. A simple flow is illustrated below.

```mermaid
sequenceDiagram
    participant User
    participant Client
    participant Session as "Copilot Session"
    participant Model
    participant Tool
    User->>Client: start session + user prompt
    Client->>Session: createSession(config)
    Client->>Session: sendAndWait(prompt)
    Session->>Model: prompt->LLM
    Model-->>Session: response with toolRequests (if any)
    alt Tool needed
      Session->>Tool: executeTool(toolName, args)
      Tool-->>Session: result
      Session->>Model: send tool results to LLM
      Model-->>Session: final response
    end
    Session-->>Client: return final answer
    Client->>Session: disconnect()
```

## Authentication & Security  
The SDK automatically handles GitHub Copilot authentication based on context. By default it uses an interactive GitHub OAuth flow (like the Copilot CLI). For programmatic use:  
- **OAuth/App Tokens**: Pass a GitHub token in `new CopilotClient({ gitHubToken: YOUR_TOKEN, useLoggedInUser: false })`. Supported token prefixes: `gho_`, `ghu_`, `github_pat_` (not classic `ghp_`).  
- **Env Vars**: If `useLoggedInUser: false`, the client checks `COPILOT_GITHUB_TOKEN`, then `GH_TOKEN` or `GITHUB_TOKEN` automatically. For example:  
  ```ts
  // With COPILOT_GITHUB_TOKEN in env, no code change needed:
  const client = new CopilotClient(); 
  ```  
- **BYOK (Bring Your Own Key)**: Instead of GitHub auth, you can supply `provider: { modelProvider, apiKey, endpoint }` to use Azure OpenAI, OpenAI, or Anthropic keys. This bypasses Copilot licensing (you pay your provider). (See BYOK docs for details.)  
- **Permissions**: The SDK operates under the identity of the authenticated user (or service account). Multi-tenancy support is available by giving each session a per-user token (see *Multi-tenancy and server mode* in official docs). Transport uses JSON-RPC over stdio or HTTP, authenticated by the token.

## TypeScript Usage Examples  

### Initialization & Session Creation  
Install via npm: `npm install @github/copilot-sdk`. A minimal example:  

```ts
import { CopilotClient } from "@github/copilot-sdk";

const client = new CopilotClient({
  // Optionally pass a GitHub token or telemetry config here
});
const session = await client.createSession({
  model: "gpt-4.1",
  // Optional: sessionId for persistence, streaming:true for live output, hooks:{...}, etc.
});

// Send a prompt and await the response
const response = await session.sendAndWait({ prompt: "What is 2 + 2?" });
console.log(response?.data.content);  // prints "4"

// Clean up
await client.stop();
```


With **streaming** enabled, you can process chunks as they arrive:

```ts
const client = new CopilotClient();
const session = await client.createSession({
  model: "gpt-4.1",
  streaming: true,
});

// Handle partial answer deltas
session.on("assistant.message_delta", event => {
  process.stdout.write(event.data.deltaContent);
});
session.on("session.idle", () => {
  console.log();  // new line when response complete
});
await session.sendAndWait({ prompt: "Tell me a short joke." });

// Clean up
await client.stop();
```


### Sending Prompts & Chaining Tasks  
For longer interactions, call `session.sendAndWait(...)` for each user message. The `session.sendAndWait` promise resolves to the final assistant message event data. You can also call `session.send()` (non-blocking) if only streaming output via events is needed. To chain actions, loop with `sendAndWait` or use the callback model (hooks/events).

### Tool Invocation & Hooks  
Register custom tools or override built-ins via `session.registerTool` or hooks. For example, to add a simple tool:

```ts
// Define a custom tool handler
session.registerTool("echo", async (args: any) => {
  // args = { input: string } for example
  return { result: args.input }; 
});

// Use onPreToolUse hook to permit the tool
const session2 = await client.createSession({
  model: "gpt-4.1",
  hooks: {
    onPreToolUse: async (input) => {
      if (input.toolName === "echo") {
        return { permissionDecision: "allow" };
      }
      return { permissionDecision: "deny" };
    }
  }
});
```

More commonly, use pre/post hooks to inspect or modify tool calls:
```ts
const session = await client.createSession({
  model: "gpt-4.1",
  hooks: {
    onPreToolUse: async (input) => {
      console.log(`Tool about to run: ${input.toolName}(${JSON.stringify(input.args)})`);
      return { permissionDecision: "allow" };
    },
    onPostToolUse: async (input) => {
      console.log(`Tool result: ${JSON.stringify(input.toolResult)}`);
      return null;  // no modifications
    }
  }
});
```


### Authentication (continued)  
If you prefer using a GitHub App or environment vars:
```ts
// Using an explicit OAuth token (no interactive login)
const client = new CopilotClient({
  gitHubToken: process.env.MY_GH_TOKEN,
  useLoggedInUser: false
});

// Or rely on env var (GH_TOKEN/COPILOT_GITHUB_TOKEN)
process.env.COPILOT_GITHUB_TOKEN = "gho_xyz...";
const client2 = new CopilotClient();  // automatically picks up the token
```


## Eventing and Data Types  

### Session Events  
The SDK emits a **stream of events** (if `streaming: true`) or at least logged events that can be replayed on resume. Use `session.on(type, handler)` or `session.on(handler)` (which catches all events) to subscribe. Event objects have `{ id, timestamp, parentId, type, data }`. Key event categories:  

- **Assistant events** (the agent’s thinking process):  
  - `assistant.turn_start`: beginning of a turn (data includes `turnId`).  
  - `assistant.intent`: human-readable intent string.  
  - `assistant.reasoning` / `assistant.reasoning_delta`: extended “chain-of-thought” content (full or incremental chunks).  
  - `assistant.message` / `assistant.message_delta`: assistant’s response (with `data.content` or `data.deltaContent`). The complete message includes fields like `messageId`, `content`, and any `toolRequests[]` if the model requested tools.  
  - `assistant.turn_end`: end of turn (data includes same `turnId`).  

- **Tool execution events**:  
  - `tool.execution_start`: a tool begins (data: `toolCallId`, `toolName`, `arguments`, etc.).  
  - `tool.execution_progress`: ephemeral progress updates from the tool (e.g. “Fetching...”).  
  - `tool.execution_partial_result`: streaming output from a running tool.  
  - `tool.execution_complete`: tool finished (data includes `success`, `result` or `error`). On success, `result` has `{ content, detailedContent, contents }` – the output sent back to the LLM.  
  - `tool.user_requested`: when a user explicitly asked to run a tool (data: `toolName`, `arguments`).  

- **Session lifecycle**:  
  - `session.idle`: the agent is awaiting user input (no tasks pending).  
  - `session.error`: an error occurred (data: `errorType`, message, stack, status code).  
  - `session.title_changed`: auto-generated title updated (data: new title).  
  - `session.context_changed`: working directory/branch changed (data: cwd, gitRoot, repo, branch).  
  - `session.usage_info`: periodic context usage stats (`tokenLimit`, `currentTokens`, etc.).  
  - `session.task_complete`: agent signaled task done (data: `summary`).  
  - `session.shutdown`: session ended (data: shutdownType, errorReason, token usage, model metrics, etc.).  

- **Permission & Input events**:  
  - `permission.requested`: SDK asks the user/app for permission (data: `requestId`, `permissionRequest` object describing the action – e.g. shell command, file write, URL fetch). Use `session.respondToPermission(requestId, decision)` to allow/deny. The request is a union with `kind` (e.g. `"shell"`, `"write"`, `"read"`, `"url"`, `"memory"`, `"custom-tool"`) and fields like command text, file diff, etc.  
  - `permission.completed`: permission was resolved (approved or denied).  
  - `user_input.requested` / `user_input.completed`: agent solicits a question or multiple-choice from the user (provide response via `session.respondToUserInput`).  
  - `elicitation.requested` / `elicitation.completed`: structured form input needed (MCP elicitation protocol).  
  - `external_tool.requested` / `external_tool.completed`: the agent wants an “external tool” (handled by the SDK consumer). Respond with `session.respondToExternalTool()` and return data.  

- **Sub-agent and skills** (when using custom agents within an agent):  
  - `subagent.started`/`completed`/`failed`: a chained agent execution. Data includes `agentName`, `toolCallId`, and error if any.  
  - `subagent.selected`/`deselected`: when a different agent is chosen.  
  - `skill.invoked`: when a skill (prompts/skills plugin) is activated (data includes skill name, content, allowed tools).  

- **Miscellaneous**:  
  - `abort`: turn aborted (e.g. user interrupt).  
  - `user.message`: user’s own message recorded in timeline.  
  - `system.message`: injected system/developer prompt.  
  - `exit_plan_mode.requested` / `exit_plan_mode.completed`: agent’s plan mode (for multi-step plans).

A code example subscribing to all events and to specific types:  
```ts
session.on((event) => {
  console.log(event.type, event.data);
});
session.on("assistant.message_delta", evt => {
  process.stdout.write(evt.data.deltaContent);
});
```


### Data Types & Schemas  
Each event’s `data` has a known schema (see [Streaming session events reference](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/streaming-events) for full details). For example:  
- **Assistant message** (`assistant.message`):  
  ```ts
  interface AssistantMessageData {
    messageId: string;
    content: string;
    toolRequests: { toolCallId: string; name: string; arguments: any; type: string }[];
    parentToolCallId?: string;
    outputTokens: number;
    // ...encrypted fields omitted
  }
  ```  
- **Tool completion** (`tool.execution_complete`):  
  ```ts
  interface ToolExecutionResult {
    toolCallId: string;
    success: boolean;
    result?: { content: string; detailedContent?: string; contents?: ContentBlock[] };
    error?: { message: string; code?: string };
    // plus telemetry: cost, provider call IDs, parentToolCallId...
  }
  ```  
- **Permission request** (`permission.requested`):  
  ```ts
  interface PermissionRequestedData {
    requestId: string;
    permissionRequest: 
      | { kind: "shell", fullCommandText: string, intention: string, commands: string[], possiblePaths: string[] }
      | { kind: "write", fileName: string, diff: string, intention: string, newFileContents?: string }
      | { kind: "url", url: string, intention: string }
      // etc. (read, mcp, memory, custom-tool)
    ;
    // `toolCallId` may be present linking to the triggering tool call.
  }
  ```  
- **Session usage** (`assistant.usage`): emitted each turn (or via `session.on("assistant.usage", ...)`), includes token/credit breakdown.  

All event data (inputs, outputs, reasoning, diagnostics, telemetry) is accessible via these events or via methods on `Session` responses. For example, after `await session.sendAndWait(...)`, the returned object includes `data: AssistantMessageData`, and one can inspect usage:  
```ts
const result = await session.sendAndWait({ prompt: "..." });
console.log(result.data.reasoningText);  // final reasoning text (if any)
console.log(result.data.outputTokens);
```

### Logs, Tracing, and Execution Tracking  
- **Event Logs**: All *persisted* events are saved to disk in the session directory. On `resumeSession`, they are replayed, so you can `session.on("assistant.message", ...)` after resuming and catch prior conversation.  
- **Run IDs**: Every event has an `id` (UUID) and a `parentId` linking to its predecessor. Within data, unique IDs like `turnId`, `toolCallId`, `requestId` let you correlate phases.  
- **Progress and Streaming**: Streaming deltas (`assistant.message_delta`, `assistant.reasoning_delta`, `tool.execution_partial_result`, `tool.execution_progress`) update incrementally. The `assistant.usage` event provides token usage and model choice per turn.  
- **Status Codes**: Errors emit `session.error` with HTTP status (e.g. rate-limit) and custom error types. Tool failures appear in `tool.execution_complete` with `success: false`.  
- **Observability**: Integrate with OpenTelemetry by supplying `TelemetryConfig` to `CopilotClient`. For example:  
  ```ts
  const client = new CopilotClient({
    telemetry: { otlpEndpoint: "http://localhost:4318", captureContent: true }
  });
  ```
  This emits CLI spans to an OTLP collector. To correlate with your app’s tracing, implement `onGetTraceContext` to inject current trace context into RPC calls.  

## Error Handling & Retries  
The SDK surfaces errors via events and thrown exceptions (promises). Common patterns:  
- **Permissions**: If the model requests an unauthorized action, a `permission.requested` event fires. The app must call `session.respondToPermission(requestId, decision)` to allow/deny. If denied, the agent typically skips the action.  
- **Try/Catch**: API errors (network, authentication) from `createSession`, `sendAndWait`, etc., reject the promise. Wrap calls in try/catch and handle (retry logic if transient).  
- **Error Hook**: Use the `hooks.onError` callback to centrally handle runtime errors in sessions.  
- **Retrying Tools**: For tool failures (`tool.execution_complete.success = false`), you might trigger a retry via a new session message or guide the agent with an updated prompt (tools aren’t auto-retried unless you build a loop).  
- **Rate Limits**: If encountering rate-limit errors, respect backoff (the `statusCode` and `errorType` in `session.error` will indicate e.g. `"rate_limit"`). There is no built-in auto-retry, so implement your own cooldown/retry policy.  

## Event Mechanisms Comparison  

| Mechanism        | Description                                                         | Example                                     |
|------------------|---------------------------------------------------------------------|---------------------------------------------|
| **Event Emitter**| Subscribe via `session.on(eventType, handler)` for real-time events (deltas, tool output, etc.). Automatically used for streaming sessions. | `session.on("assistant.message_delta", ev => ...);` |
| **Session Hooks**| Callbacks configured in `SessionConfig.hooks` (pre/post tool, session start/end, etc.). Run synchronously between agent steps. | `hooks: { onPreToolUse: async (ctx) => { ... } }` |
| **Prompts/Responses**| Explicit API calls (`sendAndWait`) return a final answer data object. Less granular but simpler. | `const res = await session.sendAndWait({prompt});` |
| **Polling**      | No built-in polling; one could periodically call `listSessions()` or check logs. Not typically needed. | N/A |
| **Webhooks/HTTP**| Not native in SDK. For cloud agents or integrations, you might wrap callbacks in an HTTP server or use external triggers (e.g. a GitHub Action webhook invoking an agent script). | (Custom implementation) |

## Data Access Summary  

- **Inputs**: User messages, system prompts, and tool arguments (all sent via `session.send()` or in hook input).  
- **Outputs**: Assistant messages (`data.content`), tool results (`data.result.content/detailedContent`), and entire event streams.  
- **Intermediate States**: Extended reasoning (`assistant.reasoning`/`_delta`), ephemeral progress updates (`tool.execution_progress`), and partial results.  
- **Diagnostics/Metadata**: `session.error`, `session.usage_info` (token usage), `assistant.usage` (model endpoint usage), spans/traces (if telemetry enabled), and plugin/memory events.  
- **Telemetry**: Captured via OpenTelemetry (OTLP or file) and via events like `assistant.usage` with token costs.  
- **Event Schema**: Fully described in the [Streaming session events reference](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/streaming-events).  

If any detail is unspecified by the docs (e.g. unpublished configuration options), treat it as unknown or default (the SDK typically documents all CLI-exposed options in `CopilotClientOptions`).

## Integration Patterns  
- **CI/CD Pipelines**: The SDK can run inside build pipelines. Use environment tokens (e.g. GitHub Actions `${{ secrets.GITHUB_TOKEN }}`) for auth, and execute Node.js scripts that use `CopilotClient`. Microsoft’s [Copilot SDK Automation Accelerator](https://github.com/microsoft/Github-Copilot-SDK-Automation-Accelerator) provides templates and wrappers (GitHub Action, Azure Pipelines, etc.) for common DevOps tasks. For example, one might call an agent to analyze infrastructure or code in a Jenkins job.  
- **Editors/Local Dev**: In a local dev environment, the SDK can be embedded in tools (e.g. a VS Code extension or a CLI utility) to automate tasks. The Copilot CLI itself uses the same SDK under the hood. You can invoke `CopilotClient` from scripts or REPLs, or use the bundled CLI via `copilot run`.  
- **Service Integration**: Build a web service that accepts user requests and queries Copilot sessions. Combine with GitHub API: e.g. an agent that reads PRs and comments suggestions. The event-driven model fits serverless or microservices.  

## Tables

**Capabilities & Features** (summary)  

| Category          | Feature                                           | Notes / Config Options                                                                        |
|-------------------|---------------------------------------------------|----------------------------------------------------------------------------------------------|
| Agent Loop        | Streaming responses, turn-based reasoning events   | `session.sendAndWait()`, `streaming: true`, subscribe to `assistant.*` events |
| Custom Tools      | Register or override tools (bash, edit, grep, etc)| `session.registerTool` or `hooks.onPreToolUse`, connect to MCP servers       |
| Prompt Control    | System prompt sections customization               | Provide `additionalContext` via `onSessionStart`, or pre-pend developer prompts              |
| Session Management| Persistence, resume, infinite sessions            | `createSession({sessionId, infiniteSessions:{…}})`, `client.resumeSession(id)`, `session.disconnect()` |
| Authentication    | OAuth tokens, env vars, BYOK                       | `CopilotClientOptions.gitHubToken`, `useLoggedInUser`, BYOK `provider` settings|
| Observability     | Event streaming, OpenTelemetry, logs             | `session.on(...)`, TelemetryConfig (OTLP, file)              |
| Hooks            | Pre/Post tool, session start/end, errors          | `SessionConfig.hooks` callbacks: `onPreToolUse`, `onSessionStart`, `onError`, etc.|
| Multi-Agent       | Skills, sub-agents, plan mode                     | Events `subagent.*`, `skill.invoked`, plan approval events (exit_plan_mode)                 |
| Context Control   | Working dir, Git repo context                    | Methods: `session.changeDirectory()`, `session.loadRepoContext()` (implied by events)         |

**Event Mechanisms** (comparison) – see above table on event mechanisms.

---

**Execution Flow (Mermaid)** – Agent processing sequence (see above Mermaid diagram).  

