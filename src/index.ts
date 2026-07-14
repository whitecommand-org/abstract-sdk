/**
 * Abstract Agent SDK — one portable interface over the Claude Code, OpenAI Codex, and
 * GitHub Copilot TypeScript SDKs.
 */
export { AbstractAgent, query, type AgentConfig } from "./agent.ts";
export {
  AbstractSdkError,
  ProviderError,
  UnsupportedCapabilityError,
  UnsupportedConfigError,
  requireCapability,
} from "./errors.ts";
export {
  CONFIG_SUPPORT,
  KNOWN_PROVIDER_OPTION_KEYS,
  isConfigSupported,
  validateConfig,
  type FieldSupport,
  type ProviderConfigSupport,
  type ValueSupport,
} from "./config-support.ts";
export type {
  AgentEvent,
  AgentEventHandler,
  Capabilities,
  ConfigWarning,
  ConfigWarningHandler,
  Input,
  InputPart,
  PermissionMode,
  PermissionRequest,
  ProviderName,
  ReasoningEffort,
  RunOptions,
  RunResult,
  Sandbox,
  Session,
  SessionConfig,
  ToolCall,
  Usage,
} from "./types.ts";

// Adapter factories + session classes for advanced/direct use.
export { createClaudeSession, ClaudeSession } from "./adapters/claude.ts";
export { createCodexSession, CodexSession } from "./adapters/codex.ts";
export { createCopilotSession, CopilotSessionAdapter } from "./adapters/copilot.ts";
