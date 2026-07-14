import { query } from "@anthropic-ai/claude-agent-sdk";
import type {
  EffortLevel,
  Options as ClaudeOptions,
  PermissionMode as ClaudePermissionMode,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { BaseSession } from "../session.ts";
import type {
  AgentEvent,
  Capabilities,
  Input,
  PermissionMode,
  ProviderName,
  RunOptions,
  SessionConfig,
  ToolCall,
  Usage,
} from "../types.ts";

const CLAUDE_CAPABILITIES: Capabilities = {
  hooks: true,
  customTools: true,
  mcp: true,
  persistence: true,
  multimodalInput: true,
  reasoningStream: true,
  permissions: true,
  telemetry: true,
  cancel: true,
};

function toClaudePermissionMode(mode: PermissionMode | undefined): ClaudePermissionMode | undefined {
  switch (mode) {
    case "default":
      return "default";
    case "auto":
      return "auto";
    case "accept-edits":
      return "acceptEdits";
    case "bypass":
      return "bypassPermissions";
    case "plan":
      return "plan";
    default:
      return undefined;
  }
}

export function toClaudeOptions(config: SessionConfig, resumeId?: string): ClaudeOptions {
  const options: ClaudeOptions = {
    includePartialMessages: true,
  };
  if (config.model) options.model = config.model;
  if (config.cwd) options.cwd = config.cwd;
  if (config.systemPrompt) options.systemPrompt = config.systemPrompt;
  if (config.maxTurns !== undefined) options.maxTurns = config.maxTurns;
  if (config.env) options.env = config.env;
  const permissionMode = toClaudePermissionMode(config.permissionMode);
  if (permissionMode) options.permissionMode = permissionMode;
  if (config.mcpServers) options.mcpServers = config.mcpServers as ClaudeOptions["mcpServers"];
  if (config.hooks) options.hooks = config.hooks as ClaudeOptions["hooks"];
  // Claude has no `minimal` effort; the validator drops it before we get here.
  if (config.reasoningEffort && config.reasoningEffort !== "minimal") {
    options.effort = config.reasoningEffort as EffortLevel;
  }
  if (config.additionalDirectories) options.additionalDirectories = config.additionalDirectories;
  // Tool allow/deny — fold the webSearch toggle into the same lists (WebSearch is a tool).
  const allowed = [...(config.allowedTools ?? [])];
  const disallowed = [...(config.disallowedTools ?? [])];
  if (config.webSearch === true && !allowed.includes("WebSearch")) allowed.push("WebSearch");
  if (config.webSearch === false && !disallowed.includes("WebSearch")) disallowed.push("WebSearch");
  if (allowed.length) options.allowedTools = allowed;
  if (disallowed.length) options.disallowedTools = disallowed;
  if (resumeId) options.resume = resumeId;
  if (config.providerOptions) Object.assign(options, config.providerOptions);
  return options;
}

const MEDIA_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

async function toClaudePrompt(input: Input): Promise<string | AsyncIterable<SDKUserMessage>> {
  if (typeof input === "string") return input;
  const hasImage = input.some((p) => p.type === "image");
  if (!hasImage) {
    return input
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join("\n");
  }

  const content: Array<Record<string, unknown>> = [];
  for (const part of input) {
    if (part.type === "text") {
      content.push({ type: "text", text: part.text });
    } else {
      const bytes = await Bun.file(part.path).arrayBuffer();
      const ext = part.path.split(".").pop()?.toLowerCase() ?? "";
      content.push({
        type: "image",
        source: {
          type: "base64",
          media_type: MEDIA_TYPES[ext] ?? "image/png",
          data: Buffer.from(bytes).toString("base64"),
        },
      });
    }
  }

  const message: SDKUserMessage = {
    type: "user",
    message: { role: "user", content } as unknown as SDKUserMessage["message"],
    parent_tool_use_id: null,
  };
  return (async function* () {
    yield message;
  })();
}

function toUsage(message: Extract<SDKMessage, { type: "result" }>): Usage | null {
  const usage = message.usage;
  if (!usage) return null;
  return {
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    cachedInputTokens: usage.cache_read_input_tokens ?? undefined,
    totalCostUsd: message.total_cost_usd,
  };
}

/** Pull text/tool/thinking blocks out of an assistant message's content array. */
function* mapAssistantContent(content: unknown): Generator<AgentEvent, void, void> {
  if (!Array.isArray(content)) return;
  for (const block of content as Array<Record<string, unknown>>) {
    switch (block["type"]) {
      case "text":
        if (typeof block["text"] === "string" && block["text"])
          yield { type: "message", text: block["text"], raw: block };
        break;
      case "thinking":
        if (typeof block["thinking"] === "string" && block["thinking"])
          yield { type: "reasoning", text: block["thinking"], raw: block };
        break;
      case "tool_use": {
        const tool: ToolCall = {
          id: String(block["id"] ?? ""),
          name: String(block["name"] ?? ""),
          input: block["input"],
          status: "running",
        };
        yield { type: "tool.start", tool, raw: block };
        break;
      }
    }
  }
}

/**
 * A session backed by Claude's `query()` generator. Each turn is a fresh `query`; the
 * session is threaded across turns via the `resume` option using the captured session id.
 */
export class ClaudeSession extends BaseSession {
  readonly provider: ProviderName = "claude";
  readonly capabilities = CLAUDE_CAPABILITIES;
  readonly native: { config: SessionConfig } = { config: {} };

  private config: SessionConfig;
  private activeQuery: Query | null = null;
  private controller: AbortController | null = null;

  constructor(config: SessionConfig, resumeId?: string) {
    super();
    this.config = config;
    this.native.config = config;
    if (resumeId) this._id = resumeId;
  }

  protected async *streamEvents(
    input: Input,
    options?: RunOptions,
  ): AsyncGenerator<AgentEvent, void, void> {
    const controller = new AbortController();
    this.controller = controller;
    if (options?.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener("abort", () => controller.abort(), { once: true });
    }

    const claudeOptions = toClaudeOptions(this.config, this._id ?? undefined);
    claudeOptions.abortController = controller;

    const prompt = await toClaudePrompt(input);
    const q = query({ prompt, options: claudeOptions });
    this.activeQuery = q;

    try {
      for await (const message of q) {
        yield* this.mapMessage(message);
      }
    } finally {
      this.activeQuery = null;
      this.controller = null;
    }
  }

  private *mapMessage(message: SDKMessage): Generator<AgentEvent, void, void> {
    switch (message.type) {
      case "system":
        if (message.subtype === "init") {
          this._id = message.session_id;
          yield {
            type: "session.start",
            sessionId: message.session_id,
            provider: "claude",
            raw: message,
          };
        } else {
          yield { type: "raw", raw: message };
        }
        return;
      case "assistant":
        yield* mapAssistantContent((message.message as { content?: unknown }).content);
        return;
      case "stream_event":
        yield* mapStreamEvent(message);
        return;
      case "result":
        yield {
          type: "turn.complete",
          usage: toUsage(message),
          finalText: message.subtype === "success" ? message.result : "",
          raw: message,
        };
        yield { type: "session.idle", raw: message };
        return;
      default:
        yield { type: "raw", raw: message };
    }
  }

  async abort(): Promise<void> {
    this.controller?.abort();
    try {
      await this.activeQuery?.interrupt();
    } catch {
      // interrupt is only valid for streaming input; ignore if unsupported.
    }
  }

  async dispose(): Promise<void> {
    await this.abort();
  }
}

/** Map a Claude partial `stream_event` into incremental deltas. */
function* mapStreamEvent(
  message: Extract<SDKMessage, { type: "stream_event" }>,
): Generator<AgentEvent, void, void> {
  const event = message.event as { type?: string; delta?: Record<string, unknown> };
  if (event.type === "content_block_delta" && event.delta) {
    const delta = event.delta;
    if (delta["type"] === "text_delta" && typeof delta["text"] === "string") {
      yield { type: "message.delta", text: delta["text"], raw: message };
    } else if (delta["type"] === "thinking_delta" && typeof delta["thinking"] === "string") {
      yield { type: "reasoning.delta", text: delta["thinking"], raw: message };
    }
  }
}

/** Build a Claude session (optionally resuming via session id). */
export function createClaudeSession(config: SessionConfig, resumeId?: string): ClaudeSession {
  return new ClaudeSession(config, resumeId);
}
