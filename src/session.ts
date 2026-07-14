import type {
  AgentEvent,
  AgentEventHandler,
  Capabilities,
  Input,
  ProviderName,
  RunOptions,
  RunResult,
  Session,
  Usage,
} from "./types.ts";

/**
 * Shared session machinery. Adapters extend this and implement the single abstract
 * method `streamEvents()`; `run()`, `on()`, and event fan-out are provided here so each
 * provider only has to translate its own native stream into normalized `AgentEvent`s.
 */
export abstract class BaseSession implements Session {
  abstract readonly provider: ProviderName;
  abstract readonly capabilities: Capabilities;
  abstract readonly native: unknown;

  protected _id: string | null = null;
  get id(): string | null {
    return this._id;
  }

  /** Per-type handler sets; the empty-string key holds "all events" handlers. */
  private handlers = new Map<string, Set<AgentEventHandler>>();

  /**
   * The one method adapters must implement: drive the underlying provider and yield
   * normalized events for a single turn.
   */
  protected abstract streamEvents(
    input: Input,
    options?: RunOptions,
  ): AsyncGenerator<AgentEvent, void, void>;

  async *runStreamed(
    input: Input,
    options?: RunOptions,
  ): AsyncGenerator<AgentEvent, void, void> {
    for await (const event of this.streamEvents(input, options)) {
      if (event.type === "session.start" && event.sessionId) {
        this._id = event.sessionId;
      }
      this.dispatch(event);
      yield event;
    }
  }

  async run(input: Input, options?: RunOptions): Promise<RunResult> {
    const events: AgentEvent[] = [];
    const messageParts: string[] = [];
    let usage: Usage | null = null;
    let isError = false;
    let native: unknown = undefined;
    let turnFinalText: string | undefined;

    for await (const event of this.runStreamed(input, options)) {
      events.push(event);
      switch (event.type) {
        case "message":
          messageParts.push(event.text);
          break;
        case "turn.complete":
          if (event.usage) usage = event.usage;
          if (event.finalText !== undefined) turnFinalText = event.finalText;
          native = event.raw ?? native;
          break;
        case "session.error":
          isError = true;
          break;
      }
    }

    const finalText =
      turnFinalText !== undefined && turnFinalText !== ""
        ? turnFinalText
        : messageParts.join("");

    return { finalText, events, usage, isError, native };
  }

  on(handler: AgentEventHandler): () => void;
  on<K extends AgentEvent["type"]>(
    type: K,
    handler: (event: Extract<AgentEvent, { type: K }>) => void,
  ): () => void;
  on(
    typeOrHandler: AgentEvent["type"] | AgentEventHandler,
    maybeHandler?: (event: AgentEvent) => void,
  ): () => void {
    const key = typeof typeOrHandler === "string" ? typeOrHandler : "";
    const handler = (
      typeof typeOrHandler === "string" ? maybeHandler : typeOrHandler
    ) as AgentEventHandler;
    let set = this.handlers.get(key);
    if (!set) {
      set = new Set();
      this.handlers.set(key, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  }

  private dispatch(event: AgentEvent): void {
    this.handlers.get(event.type)?.forEach((h) => h(event));
    this.handlers.get("")?.forEach((h) => h(event));
  }

  abstract abort(): Promise<void>;
  abstract dispose(): Promise<void>;

  /** Enables `await using session = await agent.createSession()` for automatic cleanup. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.dispose();
  }
}
