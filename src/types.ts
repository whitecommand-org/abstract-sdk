/**
 * Unified, provider-agnostic model for the abstract agent SDK.
 *
 * These types are hand-authored and deliberately kept to the portable subset that all
 * three underlying SDKs can express. Provider-specific richness is preserved through the
 * `raw`/`native` escape hatches and the per-session `capabilities` flags.
 */

/** The coding-agent providers this SDK can drive. */
export type ProviderName = "claude" | "codex" | "copilot";

/** A single piece of user input. */
export type InputPart =
  | { type: "text"; text: string }
  /** Local image file path. Only honored when `capabilities.multimodalInput` is true. */
  | { type: "image"; path: string };

/** Input accepted by `run()`/`runStreamed()`: a plain string or structured parts. */
export type Input = string | InputPart[];

/** Normalized sandbox levels mapped onto each provider's own model. */
export type Sandbox = "read-only" | "workspace-write" | "full-access";

/** Normalized permission posture. */
export type PermissionMode = "default" | "auto" | "accept-edits" | "bypass" | "plan";

/**
 * Normalized reasoning effort. The union is the superset across providers; each provider
 * supports a different subset (codex lacks `max`; copilot lacks `minimal`/`max`; claude lacks
 * `minimal`) — validated per-value via `CONFIG_SUPPORT`.
 */
export type ReasoningEffort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** Normalized token/cost usage for a turn. */
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
  /** Only some providers (Claude) report dollar cost. */
  totalCostUsd?: number;
}

/**
 * Normalized tool invocation surfaced by all three providers. Codex emits these as
 * `command_execution`/`file_change`/`mcp_tool_call`/`web_search` items, Copilot as
 * `tool.execution_*` events, Claude as `tool_use`/`tool_result` content blocks.
 */
export interface ToolCall {
  /** Provider tool-use / call id, used to correlate start→delta→complete. */
  id: string;
  /** Tool name, e.g. "Bash", "command_execution", "edit". */
  name: string;
  /** Best-effort normalized arguments. */
  input?: unknown;
  /** Best-effort normalized textual output (stdout, diff summary, result text). */
  output?: string;
  status?: "running" | "completed" | "failed";
}

/** A capability-gated permission request the host must answer. */
export interface PermissionRequest {
  id: string;
  kind: string;
  /** Human-readable description of what is being requested. */
  description: string;
  toolCallId?: string;
}

/**
 * The heart of the abstraction: a normalized, discriminated event stream that every
 * provider is mapped onto. `raw` always carries the untouched original event for
 * full-fidelity consumers.
 */
export type AgentEvent =
  | { type: "session.start"; sessionId: string; provider: ProviderName; raw?: unknown }
  | { type: "session.idle"; raw?: unknown }
  | { type: "session.error"; message: string; raw?: unknown }
  | { type: "turn.start"; raw?: unknown }
  | { type: "turn.complete"; usage: Usage | null; finalText?: string; raw?: unknown }
  | { type: "message.delta"; text: string; raw?: unknown }
  | { type: "message"; text: string; raw?: unknown }
  | { type: "reasoning.delta"; text: string; raw?: unknown }
  | { type: "reasoning"; text: string; raw?: unknown }
  | { type: "tool.start"; tool: ToolCall; raw?: unknown }
  | { type: "tool.delta"; tool: ToolCall; raw?: unknown }
  | { type: "tool.complete"; tool: ToolCall; raw?: unknown }
  /** A provider item we don't normalize but pass through for fidelity. */
  | { type: "item"; itemType: string; raw?: unknown }
  /** Capability-gated; only emitted when `capabilities.permissions` is true. */
  | { type: "permission.request"; request: PermissionRequest; raw?: unknown }
  /** Any provider event with no normalized mapping. */
  | { type: "raw"; raw: unknown };

/** Aggregated result of a one-shot `run()`. */
export interface RunResult {
  /** Concatenated final assistant text for the turn. */
  finalText: string;
  /** All normalized events observed during the turn, in order. */
  events: AgentEvent[];
  usage: Usage | null;
  isError: boolean;
  /** The underlying provider's own result object (Codex `Turn`, Claude result message, etc.). */
  native: unknown;
}

/** What a given provider session supports. Unsupported features throw or are gated on these. */
export interface Capabilities {
  hooks: boolean;
  customTools: boolean;
  mcp: boolean;
  persistence: boolean;
  multimodalInput: boolean;
  reasoningStream: boolean;
  permissions: boolean;
  telemetry: boolean;
  cancel: boolean;
}

/** Portable session configuration. Each adapter consumes the subset it supports. */
export interface SessionConfig {
  model?: string;
  /** Working directory for the agent. */
  cwd?: string;
  sandbox?: Sandbox;
  permissionMode?: PermissionMode;
  systemPrompt?: string;
  maxTurns?: number;
  /** Reasoning/thinking effort (provider value support varies — see `CONFIG_SUPPORT`). */
  reasoningEffort?: ReasoningEffort;
  /** Restrict the agent to these tool names (claude/copilot). */
  allowedTools?: string[];
  /** Forbid these tool names (claude/copilot). */
  disallowedTools?: string[];
  /** Extra directories the agent may access beyond `cwd` (claude/codex). */
  additionalDirectories?: string[];
  /** Toggle the built-in web-search tool (codex native; claude via tool allow/deny). */
  webSearch?: boolean;
  /** Environment variables passed to the underlying provider process. */
  env?: Record<string, string>;
  /** Reserved (capability-gated, wired in a later phase). */
  hooks?: Record<string, unknown>;
  /** Reserved (capability-gated, wired in a later phase). */
  tools?: unknown[];
  /** Reserved (capability-gated, wired in a later phase). */
  mcpServers?: Record<string, unknown>;
  /** Escape hatch: raw options merged into the underlying provider config. */
  providerOptions?: Record<string, unknown>;
}

/** A structured notice that a config field/value did not apply to the chosen provider. */
export interface ConfigWarning {
  provider: ProviderName;
  /** The `SessionConfig` field that was dropped. */
  field: keyof SessionConfig;
  /** The specific value that was unsupported, when the field itself is supported. */
  value?: string;
  /** Human-readable explanation. */
  reason: string;
}

/** Receives config warnings (default handler logs via `console.warn`). */
export type ConfigWarningHandler = (warning: ConfigWarning) => void;

/** Options for a single `run()`/`runStreamed()` call. */
export interface RunOptions {
  /** Abort the turn. Honored when `capabilities.cancel` is true. */
  signal?: AbortSignal;
  /** JSON schema requesting structured output (Codex/Claude). */
  outputSchema?: unknown;
}

/** Event-emitter style listener. */
export type AgentEventHandler = (event: AgentEvent) => void;

/** A single conversation with an agent, consumable three ways: run, stream, or events. */
export interface Session {
  readonly id: string | null;
  readonly provider: ProviderName;
  readonly capabilities: Capabilities;
  /** Underlying provider object (Codex `Thread`, Copilot `CopilotSession`, Claude driver). */
  readonly native: unknown;

  /** One-shot: send input and resolve with the aggregated result. */
  run(input: Input, options?: RunOptions): Promise<RunResult>;
  /** Streaming: send input and yield normalized events as they arrive. */
  runStreamed(input: Input, options?: RunOptions): AsyncGenerator<AgentEvent, void, void>;
  /** Subscribe to all events, or a single event type. Returns an unsubscribe fn. */
  on(handler: AgentEventHandler): () => void;
  on<K extends AgentEvent["type"]>(
    type: K,
    handler: (event: Extract<AgentEvent, { type: K }>) => void,
  ): () => void;
  /** Cancel the in-flight turn (throws if `capabilities.cancel` is false). */
  abort(): Promise<void>;
  /** Release resources. Session may be resumable later depending on provider. */
  dispose(): Promise<void>;
  /** Enables `await using session = await agent.createSession()`. */
  [Symbol.asyncDispose](): Promise<void>;
}
