import { Codex } from "@openai/codex-sdk";
import type {
  ApprovalMode,
  CodexOptions,
  Input as CodexInput,
  ModelReasoningEffort,
  SandboxMode,
  Thread,
  ThreadEvent,
  ThreadItem,
  ThreadOptions,
  Usage as CodexUsage,
} from "@openai/codex-sdk";
import { BaseSession } from "../session.ts";
import { CODEX_CLIENT_OPTION_KEYS, CODEX_THREAD_OPTION_KEYS } from "../config-support.ts";
import type {
  AgentEvent,
  Capabilities,
  Input,
  PermissionMode,
  ProviderName,
  ReasoningEffort,
  RunOptions,
  Sandbox,
  SessionConfig,
  ToolCall,
  Usage,
} from "../types.ts";

/** Copy recognized `providerOptions` keys into a target option bag (escape hatch wins). */
function applyProviderOptions(
  target: Record<string, unknown>,
  providerOptions: Record<string, unknown> | undefined,
  keys: readonly string[],
): void {
  if (!providerOptions) return;
  for (const key of keys) {
    if (providerOptions[key] !== undefined) target[key] = providerOptions[key];
  }
}

const CODEX_CAPABILITIES: Capabilities = {
  hooks: false,
  customTools: false,
  mcp: false,
  persistence: true,
  multimodalInput: true,
  reasoningStream: true,
  permissions: false,
  telemetry: false,
  cancel: true,
};

function toSandboxMode(sandbox: Sandbox | undefined): SandboxMode | undefined {
  switch (sandbox) {
    case "read-only":
      return "read-only";
    case "workspace-write":
      return "workspace-write";
    case "full-access":
      return "danger-full-access";
    default:
      return undefined;
  }
}

function toApprovalPolicy(mode: PermissionMode | undefined): ApprovalMode | undefined {
  // Only `bypass` has a faithful Codex equivalent. `auto`/`accept-edits`/`plan` have NO
  // Codex counterpart (Codex has no plan mode) — never fake them; the validator drops them
  // upstream and this keeps direct callers safe too. See CONFIG_SUPPORT.codex.permissionMode.
  return mode === "bypass" ? "never" : undefined;
}

function toReasoningEffort(effort: ReasoningEffort | undefined): ModelReasoningEffort | undefined {
  // Codex supports minimal|low|medium|high|xhigh (not `max`); the validator drops `max` first.
  return effort === undefined || effort === "max" ? undefined : effort;
}

/** Map unified config onto the two Codex option bags. */
export function toCodexOptions(config: SessionConfig): CodexOptions {
  const opts: CodexOptions = {};
  applyProviderOptions(opts as Record<string, unknown>, config.providerOptions, CODEX_CLIENT_OPTION_KEYS);
  if (config.env) {
    // Codex stops inheriting process.env once `env` is set, so merge a string-only view in.
    const base: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (typeof v === "string") base[k] = v;
    opts.env = { ...base, ...config.env };
  }
  return opts;
}

export function toCodexThreadOptions(config: SessionConfig): ThreadOptions {
  const opts: ThreadOptions = {};
  if (config.model) opts.model = config.model;
  if (config.cwd) opts.workingDirectory = config.cwd;
  const sandboxMode = toSandboxMode(config.sandbox);
  if (sandboxMode) opts.sandboxMode = sandboxMode;
  const approvalPolicy = toApprovalPolicy(config.permissionMode);
  if (approvalPolicy) opts.approvalPolicy = approvalPolicy;
  const reasoningEffort = toReasoningEffort(config.reasoningEffort);
  if (reasoningEffort) opts.modelReasoningEffort = reasoningEffort;
  if (config.additionalDirectories) opts.additionalDirectories = config.additionalDirectories;
  if (config.webSearch !== undefined) opts.webSearchEnabled = config.webSearch;
  // Escape hatch wins: thread-level providerOptions override the mapped fields above.
  applyProviderOptions(opts as Record<string, unknown>, config.providerOptions, CODEX_THREAD_OPTION_KEYS);
  return opts;
}

export function toCodexInput(input: Input): CodexInput {
  if (typeof input === "string") return input;
  return input.map((part) =>
    part.type === "text"
      ? { type: "text", text: part.text }
      : { type: "local_image", path: part.path },
  );
}

function toUsage(usage: CodexUsage | null | undefined): Usage | null {
  if (!usage) return null;
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cachedInputTokens: usage.cached_input_tokens,
    reasoningTokens: usage.reasoning_output_tokens,
  };
}

function commandStatusToToolStatus(
  status: string,
): ToolCall["status"] {
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  return "running";
}

/** Translate a single Codex item into a ToolCall, if it is tool-shaped. */
function itemToToolCall(item: ThreadItem): ToolCall | null {
  switch (item.type) {
    case "command_execution":
      return {
        id: item.id,
        name: "command_execution",
        input: { command: item.command },
        output: item.aggregated_output,
        status: commandStatusToToolStatus(item.status),
      };
    case "file_change":
      return {
        id: item.id,
        name: "file_change",
        input: { changes: item.changes },
        status: item.status === "failed" ? "failed" : "completed",
      };
    case "mcp_tool_call":
      return {
        id: item.id,
        name: `${item.server}.${item.tool}`,
        input: item.arguments,
        output: item.error?.message,
        status: commandStatusToToolStatus(item.status),
      };
    case "web_search":
      return {
        id: item.id,
        name: "web_search",
        input: { query: item.query },
        status: "completed",
      };
    default:
      return null;
  }
}

/**
 * A session backed by a Codex `Thread`. Codex is the closest structural match to our
 * model: it already exposes `runStreamed()` with a snake_case event stream.
 */
export class CodexSession extends BaseSession {
  readonly provider: ProviderName = "codex";
  readonly capabilities = CODEX_CAPABILITIES;
  readonly native: Thread;

  private activeController: AbortController | null = null;

  constructor(thread: Thread) {
    super();
    this.native = thread;
    this._id = thread.id;
  }

  protected async *streamEvents(
    input: Input,
    options?: RunOptions,
  ): AsyncGenerator<AgentEvent, void, void> {
    const controller = new AbortController();
    this.activeController = controller;
    if (options?.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener("abort", () => controller.abort(), { once: true });
    }

    // Track cumulative text per item so we can emit true incremental deltas.
    const lastText = new Map<string, string>();

    try {
      const { events } = await this.native.runStreamed(toCodexInput(input), {
        signal: controller.signal,
        outputSchema: options?.outputSchema,
      });

      for await (const event of events) {
        yield* this.mapEvent(event, lastText);
      }
    } finally {
      this.activeController = null;
    }
  }

  private *mapEvent(
    event: ThreadEvent,
    lastText: Map<string, string>,
  ): Generator<AgentEvent, void, void> {
    switch (event.type) {
      case "thread.started":
        this._id = event.thread_id;
        yield { type: "session.start", sessionId: event.thread_id, provider: "codex", raw: event };
        return;
      case "turn.started":
        yield { type: "turn.start", raw: event };
        return;
      case "turn.completed":
        yield { type: "turn.complete", usage: toUsage(event.usage), raw: event };
        yield { type: "session.idle", raw: event };
        return;
      case "turn.failed":
        yield { type: "session.error", message: event.error.message, raw: event };
        return;
      case "error":
        yield { type: "session.error", message: event.message, raw: event };
        return;
      case "item.started":
      case "item.updated":
      case "item.completed":
        yield* this.mapItem(event.type, event.item, lastText);
        return;
      default:
        yield { type: "raw", raw: event };
    }
  }

  private *mapItem(
    phase: "item.started" | "item.updated" | "item.completed",
    item: ThreadItem,
    lastText: Map<string, string>,
  ): Generator<AgentEvent, void, void> {
    if (item.type === "agent_message" || item.type === "reasoning") {
      const prev = lastText.get(item.id) ?? "";
      const full = item.text ?? "";
      if (phase === "item.completed") {
        lastText.delete(item.id);
        yield item.type === "agent_message"
          ? { type: "message", text: full, raw: item }
          : { type: "reasoning", text: full, raw: item };
      } else {
        const delta = full.startsWith(prev) ? full.slice(prev.length) : full;
        lastText.set(item.id, full);
        if (delta) {
          yield item.type === "agent_message"
            ? { type: "message.delta", text: delta, raw: item }
            : { type: "reasoning.delta", text: delta, raw: item };
        }
      }
      return;
    }

    if (item.type === "error") {
      yield { type: "session.error", message: item.message, raw: item };
      return;
    }

    const tool = itemToToolCall(item);
    if (tool) {
      if (phase === "item.started") yield { type: "tool.start", tool, raw: item };
      else if (phase === "item.updated") yield { type: "tool.delta", tool, raw: item };
      else yield { type: "tool.complete", tool, raw: item };
      return;
    }

    // todo_list and anything else: pass through for fidelity.
    if (phase === "item.completed") yield { type: "item", itemType: item.type, raw: item };
  }

  async abort(): Promise<void> {
    this.activeController?.abort();
  }

  async dispose(): Promise<void> {
    this.activeController?.abort();
    // Codex threads have no explicit teardown; state is persisted to ~/.codex/sessions.
  }
}

/** Build a Codex session (optionally resuming a persisted thread). */
export function createCodexSession(config: SessionConfig, resumeId?: string): CodexSession {
  const codex = new Codex(toCodexOptions(config));
  const threadOptions = toCodexThreadOptions(config);
  const thread = resumeId
    ? codex.resumeThread(resumeId, threadOptions)
    : codex.startThread(threadOptions);
  return new CodexSession(thread);
}
