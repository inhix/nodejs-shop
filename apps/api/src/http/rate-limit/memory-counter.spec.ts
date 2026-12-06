import { describe, expect, it } from 'vitest';

import { MemoryWindowCounter } from './memory-counter.js';

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

describe('MemoryWindowCounter', () => {
  it('counts hits within a window and reports the time left', () => {
    const time = clock();
    const counter = new MemoryWindowCounter(100, time.now);
    expect(counter.increment('a', 60_000)).toEqual({ count: 1, remainingMs: 60_000 });
    time.advance(10_000);
    expect(counter.increment('a', 60_000)).toEqual({ count: 2, remainingMs: 50_000 });
    expect(counter.read('a')).toEqual({ count: 2, remainingMs: 50_000 });
  });

  it('starts a new window once the old one has ended', () => {
    const time = clock();
    const counter = new MemoryWindowCounter(100, time.now);
    counter.increment('a', 60_000);
    time.advance(60_000);
    expect(counter.read('a')).toBeUndefined();
    expect(counter.increment('a', 60_000)?.count).toBe(1);
  });

  it('forgets a key on delete', () => {
    const counter = new MemoryWindowCounter();
    counter.increment('a', 60_000);
    counter.delete('a');
    expect(counter.read('a')).toBeUndefined();
  });

  it('never holds more than its maximum: drops expired windows, then refuses new ones', () => {
    const time = clock();
    const counter = new MemoryWindowCounter(3, time.now);
    counter.increment('old', 1_000);
    counter.increment('b', 60_000);
    counter.increment('c', 60_000);
    time.advance(1_000);
    // Full, but 'old' has expired: it makes room.
    expect(counter.increment('d', 60_000)?.count).toBe(1);
    expect(counter.read('old')).toBeUndefined();
    expect(counter.size).toBe(3);
    // Full of live windows: a new key is refused, and no live window is dropped (#98).
    expect(counter.increment('e', 60_000)).toBeUndefined();
    expect(counter.size).toBe(3);
    expect(counter.read('b')?.count).toBe(1);
    // Existing windows still count.
    expect(counter.increment('b', 60_000)?.count).toBe(2);
  });

  it('takes hits back without going below zero or moving the window end', () => {
    let now = 1_000;
    const counter = new MemoryWindowCounter(10, () => now);
    counter.increment('a', 60_000);
    counter.increment('a', 60_000);
    now += 10_000;
    counter.decrement('a');
    expect(counter.read('a')).toEqual({ count: 1, remainingMs: 50_000 });
    counter.decrement('a');
    counter.decrement('a');
    expect(counter.read('a')).toEqual({ count: 0, remainingMs: 50_000 });
    counter.decrement('unknown');
    expect(counter.read('unknown')).toBeUndefined();
  });
});

describe('MemoryWindowCounter.observe (#120, E2)', () => {
  it('continues from a count it was told, in a window it was told', () => {
    let now = 0;
    const counter = new MemoryWindowCounter(10, () => now);
    counter.observe('key', 7, 1_000);
    expect(counter.increment('key', 60_000)).toEqual({ count: 8, remainingMs: 1_000 });
    now = 1_000;
    expect(counter.increment('key', 60_000)).toEqual({ count: 1, remainingMs: 60_000 });
  });

  it('keeps the higher count when it already counted more', () => {
    const counter = new MemoryWindowCounter(10, () => 0);
    counter.increment('key', 60_000);
    counter.increment('key', 60_000);
    counter.observe('key', 1, 60_000);
    expect(counter.read('key')).toEqual({ count: 2, remainingMs: 60_000 });
  });

  it('records nothing when full', () => {
    const counter = new MemoryWindowCounter(1, () => 0);
    counter.observe('first', 1, 60_000);
    counter.observe('second', 5, 60_000);
    expect(counter.read('second')).toBeUndefined();
  });
});
