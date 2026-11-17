/**
 * A small in-process cache: entries expire after `ttlMs`, at most `maxEntries` are kept
 * (the least recently used goes first), and concurrent loads of one key share one promise,
 * so several requests arriving together run the work once.
 *
 * Nothing is stored when the load throws, or when it finished INCOMPLETE: a read that
 * swallows its own error (and answers with empty rows so the page still renders) calls
 * `noteIncomplete()`, and that answer is served to the callers waiting for it but never
 * kept. The mark reaches every enclosing `getOrLoad`, so a response built from an
 * incomplete part is not stored either.
 *
 * Per process, not shared: each backend instance keeps its own entries.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

interface LoadScope { incomplete: boolean }
const loadScope = new AsyncLocalStorage<LoadScope>();

/**
 * Marks the cached load in progress (if any) as incomplete, so its result is not stored.
 * Call it where a read fails and carries on with a fallback value. No-op outside a load.
 */
export function noteIncomplete(): void {
  const scope = loadScope.getStore();
  if (scope) scope.incomplete = true;
}

interface Loaded<V> { value: V; complete: boolean }

export class TtlCache<V> {
  private readonly entries = new Map<string, { at: number; value: V }>();
  private readonly inflight = new Map<string, Promise<Loaded<V>>>();

  constructor(private readonly opts: { ttlMs: number; maxEntries: number }) {}

  get(key: string): V | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.at >= this.opts.ttlMs) {
      this.entries.delete(key);
      return undefined;
    }
    // Re-insert: Map keeps insertion order, so the oldest-used key is always first.
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.value;
  }

  set(key: string, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, { at: Date.now(), value });
    while (this.entries.size > this.opts.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  /** The cached value, or `load()`'s (shared with any load of the same key in flight). */
  async getOrLoad(key: string, load: () => Promise<V>): Promise<V> {
    const hit = this.get(key);
    if (hit !== undefined) return hit;

    let pending = this.inflight.get(key);
    if (!pending) {
      pending = (async () => {
        try {
          const scope: LoadScope = { incomplete: false };
          const value = await loadScope.run(scope, load);
          if (!scope.incomplete) this.set(key, value);
          return { value, complete: !scope.incomplete };
        } finally {
          this.inflight.delete(key);
        }
      })();
      this.inflight.set(key, pending);
    }
    const loaded = await pending;
    // A caller that joined someone else's load is told too, so its own enclosing load is not kept.
    if (!loaded.complete) noteIncomplete();
    return loaded.value;
  }
}
