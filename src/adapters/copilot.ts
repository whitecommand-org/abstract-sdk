import { CopilotClient, approveAll } from "@github/copilot-sdk";
import type {
  CopilotClientOptions,
  CopilotSession,
  MessageOptions,
  SessionConfig as CopilotSessionConfig,
  SessionEvent,
} from "@github/copilot-sdk";
import { BaseSession } from "../session.ts";
import { EventQueue } from "../internal/eventQueue.ts";
import { COPILOT_CLIENT_OPTION_KEYS } from "../config-support.ts";
import type {
  AgentEvent,
  Capabilities,
  Input,
  ProviderName,
  ReasoningEffort,
  RunOptions,
  SessionConfig,
  ToolCall,
  Usage,
} from "../types.ts";

const CLIENT_KEY_SET = new Set<string>(COPILOT_CLIENT_OPTION_KEYS);

const COPILOT_CAPABILITIES: Capabilities = {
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

export function toCopilotClientOptions(config: SessionConfig): CopilotClientOptions {
  const opts = {} as Record<string, unknown>;
  if (config.cwd) opts["workingDirectory"] = config.cwd;
  if (config.env) opts["env"] = config.env;
  // Route client-level providerOptions (workingDirectory, telemetry, logLevel, …); escape hatch wins.
  if (config.providerOptions) {
    for (const key of COPILOT_CLIENT_OPTION_KEYS) {
      if (config.providerOptions[key] !== undefined) opts[key] = config.providerOptions[key];
    }
  }
  if (opts["gitHubToken"]) opts["useLoggedInUser"] = false;
  return opts as CopilotClientOptions;
}

export function toCopilotSessionConfig(config: SessionConfig): CopilotSessionConfig {
  const sessionConfig = {
    // Default to auto-approving permissions for unattended use; callers can override
    // via providerOptions.onPermissionRequest.
    onPermissionRequest: approveAll,
  } as Record<string, unknown>;
  if (config.model) sessionConfig["model"] = config.model;
  // Copilot reasoning effort is low|medium|high|xhigh; validator drops minimal/max first.
  if (config.reasoningEffort && config.reasoningEffort !== "minimal" && config.reasoningEffort !== "max") {
    sessionConfig["reasoningEffort"] = config.reasoningEffort satisfies ReasoningEffort;
  }
  if (config.allowedTools) sessionConfig["availableTools"] = config.allowedTools;
  if (config.disallowedTools) sessionConfig["excludedTools"] = config.disallowedTools;
  // Spread remaining (non-client) providerOptions into the session config; escape hatch wins.
  if (config.providerOptions) {
    for (const [key, value] of Object.entries(config.providerOptions)) {
      if (!CLIENT_KEY_SET.has(key) && value !== undefined) sessionConfig[key] = value;
    }
  }
  return sessionConfig as CopilotSessionConfig;
}

function toCopilotMessage(input: Input): string | MessageOptions {
  if (typeof input === "string") return input;
  const text = input
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("\n");
  const attachments = input
    .filter((p): p is { type: "image"; path: string } => p.type === "image")
    .map((p) => ({ type: "file" as const, path: p.path }));
  return attachments.length > 0 ? { prompt: text, attachments } : text;
}

/**
 * A session backed by a `CopilotSession`. Copilot is push-based (`session.on`), so a
 * single turn is bridged into an async generator: subscribe, `send()`, then close the
 * queue when `session.idle` arrives.
 */
export class CopilotSessionAdapter extends BaseSession {
  readonly provider: ProviderName = "copilot";
  readonly capabilities = COPILOT_CAPABILITIES;
  readonly native: CopilotSession;

  private client: CopilotClient;
  private startEmitted = false;

  constructor(client: CopilotClient, session: CopilotSession) {
    super();
    this.client = client;
    this.native = session;
    this._id = session.sessionId;
  }

  protected async *streamEvents(
    input: Input,
    _options?: RunOptions,
  ): AsyncGenerator<AgentEvent, void, void> {
    const queue = new EventQueue<AgentEvent>();

    if (!this.startEmitted) {
      this.startEmitted = true;
      queue.push({
        type: "session.start",
        sessionId: this.native.sessionId,
        provider: "copilot",
      });
    }

    const unsubscribe = this.native.on((event: SessionEvent) => {
      for (const mapped of mapCopilotEvent(event)) queue.push(mapped);
      if (event.type === "session.idle") queue.close();
    });

    try {
      const message = toCopilotMessage(input);
      const sent =
        typeof message === "string" ? this.native.send(message) : this.native.send(message);
      void sent.catch((err: unknown) => {
        queue.push({ type: "session.error", message: String(err), raw: err });
        queue.close();
      });
      yield* queue;
    } finally {
      unsubscribe();
    }
  }

  async abort(): Promise<void> {
    await this.native.abort();
  }

  async dispose(): Promise<void> {
    await this.native.disconnect();
    await this.client.stop();
  }
}

function mapUsage(data: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; reasoningTokens?: number; cost?: number }): Usage {
  return {
    inputTokens: data.inputTokens ?? 0,
    outputTokens: data.outputTokens ?? 0,
    cachedInputTokens: data.cacheReadTokens,
    reasoningTokens: data.reasoningTokens,
    totalCostUsd: data.cost,
  };
}

/** Map one Copilot `SessionEvent` into zero or more normalized `AgentEvent`s. */
export function mapCopilotEvent(event: SessionEvent): AgentEvent[] {
  switch (event.type) {
    case "assistant.turn_start":
      return [{ type: "turn.start", raw: event }];
    case "assistant.message_delta":
      return [{ type: "message.delta", text: event.data.deltaContent, raw: event }];
    case "assistant.message":
      return [{ type: "message", text: event.data.content, raw: event }];
    case "assistant.reasoning_delta":
      return [{ type: "reasoning.delta", text: event.data.deltaContent, raw: event }];
    case "assistant.reasoning":
      return [{ type: "reasoning", text: event.data.content, raw: event }];
    case "assistant.usage":
      return [{ type: "turn.complete", usage: mapUsage(event.data), raw: event }];
    case "tool.execution_start": {
      const tool: ToolCall = {
        id: event.data.toolCallId,
        name: event.data.toolName,
        input: event.data.arguments,
        status: "running",
      };
      return [{ type: "tool.start", tool, raw: event }];
    }
    case "tool.execution_complete": {
      const tool: ToolCall = {
        id: event.data.toolCallId,
        name: "",
        output: event.data.result?.content,
        status: event.data.success ? "completed" : "failed",
      };
      return [{ type: "tool.complete", tool, raw: event }];
    }
    case "permission.requested":
      return [
        {
          type: "permission.request",
          request: {
            id: event.data.requestId,
            kind: event.data.permissionRequest?.kind ?? "unknown",
            description: describePermission(event.data.permissionRequest),
            toolCallId: (event.data as { toolCallId?: string }).toolCallId,
          },
          raw: event,
        },
      ];
    case "session.error":
      return [{ type: "session.error", message: event.data.message, raw: event }];
    case "session.idle":
      return [{ type: "session.idle", raw: event }];
    default:
      return [{ type: "raw", raw: event }];
  }
}

function describePermission(req: unknown): string {
  if (req && typeof req === "object") {
    const r = req as Record<string, unknown>;
    if (typeof r["fullCommandText"] === "string") return r["fullCommandText"];
    if (typeof r["fileName"] === "string") return `write ${r["fileName"]}`;
    if (typeof r["url"] === "string") return `fetch ${r["url"]}`;
    if (typeof r["intention"] === "string") return r["intention"];
  }
  return "permission requested";
}

/** Build a Copilot session (optionally resuming a persisted session). */
export async function createCopilotSession(
  config: SessionConfig,
  resumeId?: string,
): Promise<CopilotSessionAdapter> {
  const client = new CopilotClient(toCopilotClientOptions(config));
  await client.start();
  const session = resumeId
    ? await client.resumeSession(resumeId, toCopilotSessionConfig(config))
    : await client.createSession(toCopilotSessionConfig(config));
  return new CopilotSessionAdapter(client, session);
}
