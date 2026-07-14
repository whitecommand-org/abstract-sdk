/**
 * Compile-time conformance: asserts that the objects our adapters build are assignable to
 * the *real* installed SDK types. If a provider SDK changes its shape on upgrade, `tsc`
 * fails here instead of at runtime. This file is type-only — it is never executed.
 */
import type {
  CodexOptions,
  Input as CodexInput,
  ThreadOptions,
} from "@openai/codex-sdk";
import type {
  Options as ClaudeOptions,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  CopilotClientOptions,
  SessionConfig as CopilotSessionConfig,
} from "@github/copilot-sdk";

import { toCodexInput, toCodexOptions, toCodexThreadOptions } from "../../adapters/codex.ts";
import { toClaudeOptions } from "../../adapters/claude.ts";
import { toCopilotClientOptions, toCopilotSessionConfig } from "../../adapters/copilot.ts";
import type { SessionConfig } from "../../types.ts";

declare const config: SessionConfig;

// Each mapper's output must be assignable to the corresponding real SDK option type.
const _codexOpts: CodexOptions = toCodexOptions(config);
const _codexThread: ThreadOptions = toCodexThreadOptions(config);
const _codexInput: CodexInput = toCodexInput("hello");
const _claudeOpts: ClaudeOptions = toClaudeOptions(config);
const _copilotClient: CopilotClientOptions = toCopilotClientOptions(config);
const _copilotSession: CopilotSessionConfig = toCopilotSessionConfig(config);

// Reference the bindings so noUnusedLocals (if enabled) stays happy.
void [_codexOpts, _codexThread, _codexInput, _claudeOpts, _copilotClient, _copilotSession];
