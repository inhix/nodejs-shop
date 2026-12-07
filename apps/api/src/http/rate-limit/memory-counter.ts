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
 * without end. When full, it refuses new windows instead of dropping live ones: dropping
 * them would let an attacker flood the map to wipe the window they are being counted in
 * (#98). About 100 bytes a window, so the default bound is around 10 MB. Since #120 the
 * sign-in windows Redis counts are mirrored here on healthy traffic too (`observe`), so the
 * bound covers every sign-in window live in this instance, not only those counted during an
 * outage (#143).
 */
export class MemoryWindowCounter {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly maxEntries = 100_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts a hit; `undefined` when a new window is needed and there is no room for it. */
  increment(key: string, windowMs: number): WindowCount | undefined {
    const now = this.now();
    let entry = this.entries.get(key);
    if (entry === undefined || entry.endsAt <= now) {
      if (!this.makeRoom(now)) return undefined;
      entry = { count: 0, endsAt: now + windowMs };
      this.entries.set(key, entry);
    }
    entry.count += 1;
    return { count: entry.count, remainingMs: entry.endsAt - now };
  }

  /**
   * Records a count Redis gave, so a fallback continues from it instead of from zero (#120,
   * E2). Keeps the higher count when this instance already counted more (hits it counted
   * while Redis was down). Skipped when full: the fallback then refuses new windows anyway.
   */
  observe(key: string, count: number, remainingMs: number): void {
    const now = this.now();
    const entry = this.entries.get(key);
    if (entry !== undefined && entry.endsAt > now) {
      entry.count = Math.max(entry.count, count);
      return;
    }
    if (!this.makeRoom(now)) return;
    this.entries.set(key, { count, endsAt: now + remainingMs });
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

  /** Drops expired windows if full; false when it is still full afterwards. */
  private makeRoom(now: number): boolean {
    if (this.entries.size < this.maxEntries) return true;
    for (const [key, entry] of this.entries) {
      if (entry.endsAt <= now) this.entries.delete(key);
    }
    return this.entries.size < this.maxEntries;
  }
}
