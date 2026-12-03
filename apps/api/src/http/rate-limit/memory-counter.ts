export interface WindowCount {
  readonly count: number;
  /** Milliseconds until the window ends. */
  readonly remainingMs: number;
}

interface Entry {
  count: number;
  endsAt: number;
}

/**
 * Fixed-window counters in this process's memory: the fallback for login limits while Redis
 * is down (ADR 0012). Each API instance counts on its own, so the effective limit is the
 * limit times the number of instances. Bounded, so an attack during an outage cannot grow it
 * without end.
 */
export class MemoryWindowCounter {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly maxEntries = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  increment(key: string, windowMs: number): WindowCount {
    const now = this.now();
    let entry = this.entries.get(key);
    if (entry === undefined || entry.endsAt <= now) {
      this.makeRoom(now);
      entry = { count: 0, endsAt: now + windowMs };
      this.entries.set(key, entry);
    }
    entry.count += 1;
    return { count: entry.count, remainingMs: entry.endsAt - now };
  }

  /** Takes one hit back, never below zero; the window keeps its end. */
  decrement(key: string): void {
    const entry = this.entries.get(key);
    if (entry !== undefined && entry.count > 0) entry.count -= 1;
  }

  read(key: string): WindowCount | undefined {
    const entry = this.entries.get(key);
    const now = this.now();
    if (entry === undefined || entry.endsAt <= now) return undefined;
    return { count: entry.count, remainingMs: entry.endsAt - now };
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  get size(): number {
    return this.entries.size;
  }

  /** Drops expired windows; if still full, the oldest (Maps keep insertion order). */
  private makeRoom(now: number): void {
    if (this.entries.size < this.maxEntries) return;
    for (const [key, entry] of this.entries) {
      if (entry.endsAt <= now) this.entries.delete(key);
    }
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) break;
      this.entries.delete(oldest.value);
    }
  }
}
