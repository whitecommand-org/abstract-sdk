import { createClaudeSession } from "./adapters/claude.ts";
import { createCodexSession } from "./adapters/codex.ts";
import { createCopilotSession } from "./adapters/copilot.ts";
import { CONFIG_SUPPORT, validateConfig, type ProviderConfigSupport } from "./config-support.ts";
import { AbstractSdkError } from "./errors.ts";
import type {
  ConfigWarningHandler,
  Input,
  ProviderName,
  RunOptions,
  RunResult,
  Session,
  SessionConfig,
} from "./types.ts";

export interface AgentConfig {
  provider: ProviderName;
  /** Default session config applied to every session created by this agent. */
  defaults?: SessionConfig;
  /**
   * When true, config fields/values that don't apply to the provider throw
   * `UnsupportedConfigError` instead of being dropped with a warning. Default: false.
   */
  strictConfig?: boolean;
  /** Receives config warnings. Default: logs each via `console.warn`. */
  onConfigWarning?: ConfigWarningHandler;
}

/**
 * Provider-agnostic facade. Pick a provider once, then create sessions that expose the
 * same `run()` / `runStreamed()` / `on()` surface regardless of the backing SDK.
 *
 * @example
 * const agent = new AbstractAgent({ provider: "codex" });
 * const session = await agent.createSession({ cwd: process.cwd() });
 * const result = await session.run("list files");
 */
export class AbstractAgent {
  readonly provider: ProviderName;
  private defaults: SessionConfig;
  private strictConfig: boolean;
  private onConfigWarning: ConfigWarningHandler;

  constructor(config: AgentConfig) {
    this.provider = config.provider;
    this.defaults = config.defaults ?? {};
    this.strictConfig = config.strictConfig ?? false;
    this.onConfigWarning =
      config.onConfigWarning ??
      ((w) => console.warn(`[abstract-sdk] ${w.reason} (field: ${String(w.field)})`));
  }

  /** What this agent's provider supports, field by field. Useful for introspection. */
  static configSupport(provider: ProviderName): ProviderConfigSupport {
    return CONFIG_SUPPORT[provider];
  }

  /** What this agent's provider supports, field by field. */
  configSupport(): ProviderConfigSupport {
    return CONFIG_SUPPORT[this.provider];
  }

  /** Create a fresh session for this provider. */
  createSession(config: SessionConfig = {}): Promise<Session> {
    return this.buildSession({ ...this.defaults, ...config });
  }

  /** Resume a previously persisted session by id (where the provider supports it). */
  resumeSession(sessionId: string, config: SessionConfig = {}): Promise<Session> {
    return this.buildSession({ ...this.defaults, ...config }, sessionId);
  }

  private async buildSession(merged: SessionConfig, resumeId?: string): Promise<Session> {
    const { cleaned, warnings } = validateConfig(this.provider, merged, {
      strict: this.strictConfig,
    });
    for (const warning of warnings) this.onConfigWarning(warning);
    const config = cleaned;
    switch (this.provider) {
      case "claude":
        return createClaudeSession(config, resumeId);
      case "codex":
        return createCodexSession(config, resumeId);
      case "copilot":
        return await createCopilotSession(config, resumeId);
      default:
        throw new AbstractSdkError(`Unknown provider: ${this.provider as string}`);
    }
  }
}

/**
 * Convenience one-shot helper built on top of the session API. Creates a session, runs a
 * single input, disposes, and returns the result.
 */
export async function query(params: {
  provider: ProviderName;
  prompt: Input;
  config?: SessionConfig;
  options?: RunOptions;
}): Promise<RunResult> {
  const agent = new AbstractAgent({ provider: params.provider });
  const session = await agent.createSession(params.config);
  try {
    return await session.run(params.prompt, params.options);
  } finally {
    await session.dispose();
  }
}
