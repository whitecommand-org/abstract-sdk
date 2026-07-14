/**
 * Bridges a push-based event source (e.g. Copilot's `session.on` emitter) into a
 * pull-based async generator, with backpressure via an internal buffer.
 *
 * Usage:
 *   const q = new EventQueue<AgentEvent>();
 *   const unsub = session.on(ev => q.push(map(ev)));
 *   // signal completion from a terminal event:
 *   q.close();
 *   for await (const ev of q) { ... }
 */
export class EventQueue<T> {
  private buffer: T[] = [];
  private resolvers: Array<(result: IteratorResult<T>) => void> = [];
  private closed = false;
  private error: unknown = undefined;

  /** Push a value to consumers (or buffer it until one arrives). */
  push(value: T): void {
    if (this.closed) return;
    const resolve = this.resolvers.shift();
    if (resolve) {
      resolve({ value, done: false });
    } else {
      this.buffer.push(value);
    }
  }

  /** Signal that no more values will be pushed. Pending consumers complete. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    let resolve: ((result: IteratorResult<T>) => void) | undefined;
    while ((resolve = this.resolvers.shift())) {
      resolve({ value: undefined as never, done: true });
    }
  }

  /** Fail the stream: the next `next()` rejects with `err`, then the stream ends. */
  fail(err: unknown): void {
    this.error = err;
    this.close();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T, void, void> {
    while (true) {
      if (this.error !== undefined) {
        const err = this.error;
        this.error = undefined;
        throw err;
      }
      if (this.buffer.length > 0) {
        yield this.buffer.shift() as T;
        continue;
      }
      if (this.closed) return;
      const result = await new Promise<IteratorResult<T>>((resolve) => {
        this.resolvers.push(resolve);
      });
      if (result.done) {
        if (this.error !== undefined) {
          const err = this.error;
          this.error = undefined;
          throw err;
        }
        return;
      }
      yield result.value;
    }
  }
}
