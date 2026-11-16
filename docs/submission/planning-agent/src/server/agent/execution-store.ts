/**
 * Inject a durable implementation at the product-system boundary before using
 * this port for production event delivery. Operations must retain their domain
 * idempotency keys even when an execution-store implementation is present.
 */
export interface AgentExecutionStore {
  readonly kind: string;
  runEvent<T>(key: string, fingerprint: string, operation: () => Promise<T>): Promise<T>;
  runTool<T>(key: string, operation: () => Promise<T>): Promise<T>;
}

/**
 * B1 development/test fake only: all entries, including failures, disappear on
 * process restart. Sharing this instance deduplicates concurrent coordinators;
 * separate instances do not provide distributed or durable guarantees.
 */
export class MemoryAgentExecutionStore implements AgentExecutionStore {
  readonly kind = "memory-fake";
  private readonly events = new Map<string, { fingerprint: string; result: Promise<unknown> }>();
  private readonly tools = new Map<string, Promise<unknown>>();

  runEvent<T>(key: string, fingerprint: string, operation: () => Promise<T>): Promise<T> {
    const existing = this.events.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) return Promise.reject(new Error("AGENT_EVENT_CONFLICT"));
      return existing.result as Promise<T>;
    }

    // Defer execution until after the promise is registered. Reentrant and
    // concurrent deliveries then observe the same in-flight result.
    const result = Promise.resolve().then(operation);
    this.events.set(key, { fingerprint, result });
    return result;
  }

  runTool<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const existing = this.tools.get(key);
    if (existing) return existing as Promise<T>;

    const result = Promise.resolve().then(operation);
    this.tools.set(key, result);
    return result;
  }
}
