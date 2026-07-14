# Executive Summary  
The **Codex Agent SDK (TypeScript)** is a client library that embeds the local [Codex CLI](https://github.com/openai/codex) coding agent into your applications.  It spawns the Codex process and exchanges structured JSONL events via STDIN/STDOUT, allowing full programmatic control of the agent.  Using the SDK, developers can start and resume coding *threads*, send user prompts, and receive rich, real-time feedback (tool outputs, file diffs, intermediate responses, etc.).  The SDK supports synchronous runs (`thread.run()`), streaming runs (`thread.runStreamed()`), schema-guided outputs, image inputs, workspace sandboxing, and more. Key data (final agent response, token usage, all intermediate **items** and **events**) are exposed through well-defined TypeScript types.  This report catalogues **every capability** of the TypeScript SDK – classes, types, execution control, event channels, data access methods, security considerations, integration patterns, and known limitations.  It is aimed at developers building CI/CD pipelines or applications that automate code generation and need to hook into every detail of a Codex agent run.

## Capabilities & Features  
- **Agent Types & Orchestration:** The SDK provides a single *Codex* coding agent which can perform multi-step tasks via *threads* and *turns*.  You start a fresh thread with `codex.startThread()` (optionally in a given directory), or resume a persisted thread with `codex.resumeThread(threadId)`.  Each `Thread` represents an ongoing coding session; calling `thread.run(prompt)` sends a new *turn* (prompt) to the agent and returns the final response.  Threads support *continuations* – just call `run()` repeatedly to carry on the conversation.  The CLI also supports **subagents/collaboration** (spawned threads via collaboration mode), though that is an advanced feature outside the core SDK interface.  

- **Tools & Plugins:** Codex has built-in tools (similar to ChatGPT “tools”) for shell commands, file editing, web search, etc.  When these tools run, the SDK surfaces them as **item events**. For example, a `command_execution` item contains the executed shell command, its output, exit code, and status.  A `file_change` item contains a list of file diffs and patch status.  A `web_search` item contains search queries and results.  The SDK does not ship first-party “plugins” like ChatGPT, but it does emit *MCP (Model Context Protocol)* tool calls for integrations. Tools are enabled or disabled via CLI config (e.g. sandbox settings).  

- **Memory & State:** Persistent state is managed via threads. Each thread’s history and context are saved under `~/.codex/sessions/`; if your process dies, you can call `resumeThread(id)` to pick up where you left off.  (There is no separate “memory” API like ChatGPT; Codex’s “memory” features such as Chronicle are experimental and local-only.)  Threads inherit the working directory (must be a git repo by default) and a configurable sandbox environment.  

- **Sandboxing & Environment:** By default, Codex runs in a safe, **read-only** sandbox (no file writes) that requires approval for shell commands. You can relax this (to `workspace-write` or even `danger-full-access`) via the SDK options.  Network/web access is separately controllable (`--search` flag for web search, environment variables for custom services).  The SDK allows explicit overrides: you can set the current working directory (`startThread({ workingDirectory: ... })`) or even skip the git-repo check (`skipGitRepoCheck: true`), and you can supply a custom `env` map (e.g. to restrict `PATH` or API keys) when creating the `Codex` client.  You can also pass arbitrary CLI config via the `config` option (as a JSON object), which the SDK serializes into repeated `--config key=value` flags.  

- **Streaming & Responses:** The SDK fully supports Codex’s streaming event API. By default, `thread.run()` waits for completion and returns only the final response, but you can call `thread.runStreamed()` to get an **async iterator** of every event as it happens.  This emits “turn.started”, intermediate “item.*” events, and “turn.completed/failed”.  Streaming is crucial for real-time updates (progress bars, partial answers, tool outputs, etc.).  The agent can also produce **structured JSON output**: you can pass an `outputSchema` (JSON schema or Zod schema) to `run()` and Codex will try to format its final answer to match it.  Image inputs are also supported: pass an array with `{type: "local_image", path: "./img.png"}` alongside text parts, and the SDK sends images to Codex via the `--image` flag.  

- **Endpoints:** The primary endpoint is the *local CLI* (spawned by the SDK). However, Codex also supports a remote **app-server** mode.  You can start the Codex app server (`codex app-server --listen ws://...`) to accept WebSocket connections. Then the SDK (or any CLI client) can connect to it via `--remote ws://host:port` and even pass an auth token via `--remote-auth-token-env`. This lets multiple clients control Codex over the network with WebSockets (useful for scaling or GUI apps).  Aside from WebSocket, the SDK only uses STDIO JSONL and does not have built-in HTTP callbacks or polling – it relies on the streaming/event API or on re-running/resuming threads.

## Core Concepts & Types  

| Concept              | TS Class/Type                    | Description |
|----------------------|----------------------------------|-------------|
| **Codex SDK Client** | `import { Codex } from "@openai/codex-sdk"; const codex = new Codex(opts);` | Main entry-point. Holds options (API key, environment, CLI path). Use `codex.startThread(opts)` to spawn a new agent session. |
| **Thread**           | `Thread` (returned by `codex.startThread` or `codex.resumeThread`) | Represents a single coding session with persistent state. Methods:  
- `thread.run(input, runOpts) → Promise<RunResult>`: sends a prompt, returns result.  
- `thread.runStreamed(input, runOpts) → Promise<{ events: AsyncIterable<Event> }>`: streams events.  
- Properties: `thread.id` (session ID).  
| **RunResult (Turn)** | `{items: ItemOutput[], finalResponse: string, usage: Usage}` | The result of `thread.run()`. Contains `finalResponse` (the agent’s last message), an array of all `items` output by tools or the model during the turn, and `usage` tokens (input/output tokens). |
| **Input**            | `string` or `Array<{type: 'text'|'local_image', ...}>` | The user’s prompt. Can be a simple text string or a structured array mixing text and local images. |
| **OutputSchema**     | `JSON` object or Zod schema→JSON schema | When provided to `run()`, instructs Codex to format its final answer as JSON conforming to this schema.|
| **Event**            | `{ type: string, [fields]: any }` | Represents a streamed event (see below). Types include `"thread.started"`, `"turn.started"`, `"turn.completed"`, `"turn.failed"`, `"item.started"`, `"item.updated"`, `"item.completed"`, and `"error"`.  Each event object includes fields like `threadId`, `turnId`, and either an `item` (for item events) or `usage` (for turn.completed). |
| **Item**             | e.g. `AgentMessageItem`, `CommandExecutionItem`, etc. | Individual outputs within a turn. Each has `item.type` (an **ItemType** string, e.g. `"agent_message"`, `"reasoning"`, `"command_execution"`, `"file_change"`, `"web_search"`, `"todo_list"`, or `"error"`).  For example: a *command_execution* item includes fields like `command`, `status`, `output`; a *file_change* item contains `changes: [{path, kind}]` and a `status` (in_progress/completed). (These are emitted in `"item.started/updated/completed"` events.) |
| **Usage**            | `{ input_tokens: number, output_tokens: number, ... }` | Token usage statistics for the turn (input, output, cached, etc.). Returned in the `RunResult.usage` and also in the final `"turn.completed"` event. |

*(Table: Codex SDK conceptual mapping to TS types/APIs and their roles. Item fields are as emitted by the underlying JSONL stream.)*

## Starting, Controlling and Tracking Execution  

- **Synchronous Runs:** By default, use `await thread.run(prompt)`.  This sends the prompt, waits for Codex to finish the turn, and returns a `RunResult` with `finalResponse` and usage. It automatically handles the entire completion process. Successive `run()` calls continue the same session.  

- **Streaming Runs:** To monitor progress or capture intermediate output, use `const { events } = await thread.runStreamed(prompt)`. This returns an `AsyncIterable<Event>` that yields each event as Codex emits it. For example:  
  ```ts
  const { events } = await thread.runStreamed("Diagnose the test failure");
  for await (const event of events) {
    if (event.type === "item.updated") {
      console.log("New agent text:", (event as any).content);
    }
    if (event.type === "item.completed" && event.item.type === "command_execution") {
      console.log("Command output:", event.item.output);
    }
    if (event.type === "turn.completed") {
      console.log("Final answer:", event.usage);
    }
  }
  ```  
  This loop will see events such as `"turn.started"`, multiple `"item.*"` events (streaming tokens or tool results), and finally `"turn.completed"`.

- **Resume Threads:** Since threads are saved to disk (`~/.codex/sessions`), you can resume a session by ID. Simply call:  
  ```ts
  const thread = codex.resumeThread(threadId);
  await thread.run("Continue from here...");
  ```  
  This reconstructs the `Thread` in memory and lets you pick up the conversation. (In practice, you might store `thread.id` in an environment variable or database to resume later.)

- **Cancellation:** *Not currently supported by the SDK.* Once a `run()` or `runStreamed()` is started, there is no built-in `abort()` or `cancel()` method (an open feature request). To interrupt, you would need to kill the process or exit manually.  

- **Retries & Timeouts:** The SDK does not automatically retry failed runs beyond what the CLI does (it will surface rate-limit messages). You can catch exceptions and retry yourself. For long-running tasks, you may implement your own timeout by racing `thread.run()` against a timer.  

- **Concurrency:** The SDK is mostly single-threaded; to parallelize you would create multiple `Codex` instances or spawn child processes. (One can enable `persist_threads` and `thread_pool_size` via external tools like Promptfoo, but the core SDK does not include a thread pool.)  

- **Working Directory & Config:** Customize via options:  
  - **Working Directory:** `codex.startThread({ workingDirectory: "/path/to/project" })` runs Codex in that folder (defaults to current directory). It will require a Git repo by default, unless you set `skipGitRepoCheck: true`.  
  - **Environment Variables:** By default the child process inherits `process.env`. You can override with `new Codex({ env: { PATH: "/usr/bin" } })` to lock in specific vars. (The SDK still injects essential vars like `CODEX_API_KEY`.)  
  - **CLI Config Overrides:** The `config` option merges into CLI flags. E.g. `new Codex({ config: { show_raw_agent_reasoning: true, sandbox_workspace_write: { network_access: true } } })` will pass `--config show_raw_agent_reasoning=true --config sandbox_workspace_write.network_access=true` to Codex. Thread options (like `workingDirectory`) take precedence if overlapping.  

- **Logging/Debugging:** Use the `show_raw_agent_reasoning` flag to see internal reasoning steps. Set `log_level` in config for more verbose logs. When debugging, you can also run the CLI manually with `codex debug ...`. The SDK doesn’t capture CLI STDERR by default.

## Event Mechanisms & Delivery  

Codex emits a rich **JSONL event stream** for every run. The TypeScript SDK provides two ways to consume events:

1. **Streaming Async Iterator:** As described above, `thread.runStreamed()` yields events in real-time to your code. This requires no extra setup. You simply loop over the async generator and handle events by type.

2. **WebSocket / Remote (App-Server) Mode:** For advanced use, you can run `codex app-server` in “remote-control” mode. This listens on a WebSocket (or Unix socket) and serves the same event protocol to remote clients. The SDK can connect by using the `--remote ws://host:port` CLI flag (or via its `Codex` options). If the app-server requires auth, pass `--remote-auth-token-env MY_TOKEN_VAR`; Codex will read that env var and include it (only over secure `wss://` or local `ws://` connections). In this mode, each event (thread/turn/item) is sent over the socket instead of stdio, but the schema is identical. Reconnection logic, delivery guarantees, and error handling would be managed by the app-server, but the SDK simply behaves the same once connected.

3. **Callbacks/Polling:** The SDK itself does not provide HTTP webhooks or polling APIs. You can simulate polling by checking `thread.id` and whether it appears in `~/.codex/sessions/`, but usually you’d use the streaming iterator. For non-TS use, note that `codex exec --json` writes all events to stdout for piping; but in TS the SDK wraps this.

4. **Error Events:** An `"error"` event (type=`error`) may be emitted on fatal problems. Also, if an item (like a tool) fails, you may see an item of type `"error"` in the stream. Handle these in your event loop to detect issues. If the CLI process crashes, the SDK’s promise rejects.

```mermaid
sequenceDiagram
    participant App as Application Code
    participant SDK as Codex SDK (TypeScript)
    participant CLI as Codex CLI Process

    App->>SDK: new Thread -> codex.startThread()
    SDK->>CLI: (spawn CLI, send `--listen stdio://`)
    CLI-->>SDK: {"type":"thread.started","threadId":TID} 
    App->>SDK: thread.run("Your prompt")
    SDK->>CLI: (stdin) prompt; emits turn.started
    CLI-->>SDK: {"type":"turn.started","threadId":TID,"turnId":1}
    CLI-->>SDK: {"type":"item.started", ...} (agent or tool event begins)
    CLI-->>SDK: {"type":"item.updated", ...} (streaming text or progress)
    CLI-->>SDK: {"type":"item.completed","item":{...}} (tool finished)
    CLI-->>SDK: {"type":"turn.completed","finalResponse":"...","usage":{...}}
    SDK->>App: promise resolves with RunResult (finalResponse, items, usage)
```

*(Sequence: The application starts a thread, sends a prompt, and receives a stream of JSON events from the Codex CLI. The SDK resolves the run when `"turn.completed"` is received.)*

## Data Retrieval (Logs, Traces, Tool I/O, etc.)  

The SDK surfaces **all data** from the agent run, categorized as follows:

- **Final Output & Usage:** After each `run()`, you get a `RunResult` object. Its `finalResponse` is the agent’s last message (string). The `usage` field shows token counts. You access these in TS as `turn.finalResponse` and `turn.usage`. For example:
  ```ts
  const result = await thread.run("Generate a summary");
  console.log("Answer:", result.finalResponse);
  console.log("Tokens used:", result.usage.input_tokens, result.usage.output_tokens);
  ```

- **Items (Intermediate Content):** All intermediate “items” are captured either in `RunResult.items` (when using `run()` they are buffered) or in the event stream (when using `runStreamed()`). Each item has an `id`, `type`, and content. For example:  
  - **Agent messages:** type `"agent_message"`, with fields like `text` (latest agent output) and possibly incremental updates.  
  - **Shell commands:** type `"command_execution"`. Has `{command: string, status: "in_progress"|"completed"|"failed", output: string, exitCode: number}`.  
  - **File patches:** type `"file_change"`, with `{changes: [{path, kind}], status: "in_progress"|"completed"|"failed"}`.  
  - **Web search:** type `"web_search"`, with `{query: string, results: [...]}`.  
  - **Custom tool calls:** For any MCP tool, type `"mcp_tool_call"` with relevant `tool` name/status.  
  - **Errors:** type `"error"` (non-fatal) with `{message}`.  

  You can pull these from events. For example, in a streaming loop:  
  ```ts
  for await (const event of events) {
    if (event.type === "item.completed") {
      const item = event.item as any;
      if (item.type === "command_execution") {
        console.log("Ran command:", item.command);
        console.log("Output:", item.output);
      }
    }
  }
  ```
  (In the non-streaming `RunResult`, these appear as an array of item objects in `result.items`.)

- **Logs & Traces:** The SDK itself does not currently provide detailed logs or traces programmatically. However, it does integrate with OpenTelemetry if enabled (set `deep_tracing: true` in CLI config), which emits internal traces to your configured backend. Usage statistics (like total turns, commands run, etc.) must be collected externally. 

- **Memory & Embeddings:** The Codex agent may internally use embeddings or memory (Chronicle) but those are not exposed via the SDK. All user-visible “memory” is effectively the thread history. 

- **Sample Payload:** A typical streaming event might look like:  
  ```json
  { "type": "item.completed",
    "threadId": "thread-abc",
    "turnId": 2,
    "item": {
      "id": "item_5",
      "type": "command_execution",
      "command": "npm test",
      "status": "completed",
      "exitCode": 0,
      "output": "All tests passed"
    }
  }
  ```  
  Here, you’d see it in TS as an `event` with `event.type === "item.completed"` and `event.item.command`, etc.

## Security, Authentication & Best Practices  

- **Auth:** The SDK uses the Codex CLI’s authentication model. You must sign into Codex (ChatGPT account or API key). Set the environment variable `CODEX_API_KEY` (or use `codex login`) before instantiating the SDK. (The SDK injects this into the CLI process.) For remote-app-server connections, use `--remote-auth-token-env <ENV_VAR>` to supply a bearer token over WSS. Only use secure (`wss://`) URLs or local `ws://` to avoid token leakage.

- **Rate Limits:** As a local client, the SDK is only limited by your OpenAI subscription or ChatGPT plan. Handle any `429` rate-limit errors by catching and retrying after a delay. (Third-party tools like Promptfoo implement retry logic.) For production, use adaptive backoff as recommended by OpenAI’s best practices.

- **Sandboxing:** Always run Codex with the least privilege needed. For example, in a CI/CD pipeline use `--sandbox workspace-write` (no network) for code transforms, or even `read-only` if you only need a report. Only use `danger-full-access` in isolated containers. Approvals (`--ask-for-approval on-request`) should be disabled (`never`) for unattended automation, but ensure you audit the outputs.

- **Environment:** Don’t expose sensitive environment variables to the child process. The SDK’s `env` option lets you whitelist only needed vars. For example:  
  ```ts
  const codex = new Codex({ env: { PATH: process.env.PATH } });
  ```  
  The SDK will still add necessary keys, but you control everything else.

- **Version Pinning:** The SDK version is tied to a particular Codex CLI version. Ensure your development and production environments run the same Codex release (mismatch can cause event-schema changes).  

- **Secrets & Compliance:** If Codex is handling sensitive code, treat its output carefully. The agent may output private code. Secure logging, avoid printing secrets, and rotate any keys or tokens regularly.  

## Integration Patterns  

- **CI/CD:** Use `codex exec` (non-interactive CLI) in pipelines. The SDK can be invoked from Node scripts in CI to generate reports or code. For example, a GitHub Action can run a Node script using `@openai/codex-sdk` to summarise pull requests. Since `codex exec` supports `--json` output, you can easily parse events. Also store `thread.id` for long-lived processes.

- **Observability:** Capture all events (especially `item.completed` and `turn.completed`) to log outputs and audit changes. You can pipe SDK events to your own logging or monitoring system. Use the `deep_tracing`/`opentelemetry` features for internal metrics. Keep metrics on token usage (`usage`), error events, and tool invocation counts.  

- **Debugging & Testing:** Write unit tests that mock Codex using libraries like [Promptfoo](https://promptfoo.dev) (which provides fixtures). The SDK methods (like `run()` and `runStreamed()`) can be stubbed. Test both synchronous and streaming modes. Use `--show-errors` config to make CLI exceptions visible. For interactive debugging, run the CLI in TUI mode or `codex debug app-server`.

- **Scaling & Multi-Agent:** For high-throughput, run multiple Node processes with their own Codex instance. Or use the remote app-server to have a single process serve multiple clients via WebSockets. For orchestrating multiple Codex agents (team of agents), you would manage threads manually or use an orchestration layer (the SDK does not provide built-in agent orchestration). 

- **Workspace Agents Coordination:** The Codex CLI supports sub-agents (spawn & communicate via events), but the TS SDK currently exposes only the primary agent interface. (If you need multi-agent flows, you may write your own coordination on top of threads and parse special items/events.)

## Gaps, Limitations & Open Questions  

- **Cancellation:** As noted, there is no `abort()` method to cancel a `run()` once started. In practice, use OS-level signals or kill the process for now. This is a known limitation.  

- **API Stability:** The SDK is marked `0.0.0-dev` and may change. Check [changelogs](https://github.com/openai/codex/tree/main/sdk/typescript) for updates. Some features (like `persist_threads` or `thread_pool_size`) exist only in supporting tools, not core SDK.  

- **Event Payloads:** In rare cases, streaming events may end with partial data if an error occurs. Ensure your code handles incomplete streams. Also, event schemas can evolve; always verify `event.type` against expected values.

- **Embedding/Machine Data:** Direct access to model embeddings or internal RAG memory is not provided. If you need to store context across runs, you must implement it yourself (e.g. by saving transcripts to a database).

- **Rate-Limiting Beyond API:** The SDK doesn’t track usage against quotas except via error responses. In bulk jobs, monitor costs carefully.

- **Multi-Platform:** The SDK requires Node.js 18+. It invokes the Codex CLI binary, which is currently supported on macOS, Linux, and Windows 10 (WSL). For pure Windows or embedded use, ensure `codex` is on PATH or use the `codexPathOverride` option (not yet exposed, see issue comments).

- **Observability Hooks:** Unlike HTTP APIs, there is no webhook callback. If your system requires callbacks on completion, you must implement them yourself (e.g. run the JS code to post to a server on `"turn.completed"`).

- **Community Support:** Because the SDK is new, community examples are still emerging. Check official docs and issue trackers for the latest usage patterns.  

For further details and code examples, consult the official [Codex CLI Options](https://developers.openai.com/codex/cli/reference) and [Codex SDK README](https://github.com/openai/codex/blob/main/sdk/typescript/README.md).  

