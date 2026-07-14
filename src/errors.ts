import type { Capabilities, ProviderName, SessionConfig } from "./types.ts";

/** Base error for everything thrown by the abstract SDK. */
export class AbstractSdkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AbstractSdkError";
  }
}

/**
 * Thrown when a feature is requested on a provider that does not support it
 * (e.g. registering a custom tool or hook on a Codex session).
 */
export class UnsupportedCapabilityError extends AbstractSdkError {
  constructor(
    public readonly provider: ProviderName,
    public readonly capability: keyof Capabilities,
  ) {
    super(`Provider "${provider}" does not support capability "${capability}".`);
    this.name = "UnsupportedCapabilityError";
  }
}

/**
 * Thrown in strict mode when a `SessionConfig` field (or enum value) does not apply to the
 * chosen provider — e.g. `permissionMode: "plan"` on Codex.
 */
export class UnsupportedConfigError extends AbstractSdkError {
  constructor(
    public readonly provider: ProviderName,
    public readonly field: keyof SessionConfig,
    public readonly value?: string,
  ) {
    super(
      value !== undefined
        ? `Config ${String(field)} "${value}" is not supported by provider "${provider}".`
        : `Config field "${String(field)}" is not supported by provider "${provider}".`,
    );
    this.name = "UnsupportedConfigError";
  }
}

/** Wraps an error originating from an underlying provider SDK. */
export class ProviderError extends AbstractSdkError {
  constructor(
    public readonly provider: ProviderName,
    message: string,
    public override readonly cause?: unknown,
  ) {
    super(`[${provider}] ${message}`);
    this.name = "ProviderError";
  }
}

/** Assert a capability is present, otherwise throw `UnsupportedCapabilityError`. */
export function requireCapability(
  provider: ProviderName,
  capabilities: Capabilities,
  capability: keyof Capabilities,
): void {
  if (!capabilities[capability]) {
    throw new UnsupportedCapabilityError(provider, capability);
  }
}
