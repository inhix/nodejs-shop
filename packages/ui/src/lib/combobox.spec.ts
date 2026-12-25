import { describe, expect, it } from 'vitest';

import { comboboxKey } from './combobox.js';

const closed = { open: false, active: -1 };

describe('comboboxKey', () => {
  it('opens on the first suggestion with ArrowDown and wraps at the end', () => {
    expect(comboboxKey('ArrowDown', closed, 3)).toEqual({
      kind: 'move',
      state: { open: true, active: 0 },
    });
    expect(comboboxKey('ArrowDown', { open: true, active: 2 }, 3)).toEqual({
      kind: 'move',
      state: { open: true, active: 0 },
    });
  });

  it('goes up to the last suggestion with ArrowUp from the top', () => {
    expect(comboboxKey('ArrowUp', { open: true, active: 0 }, 3)).toEqual({
      kind: 'move',
      state: { open: true, active: 2 },
    });
    expect(comboboxKey('ArrowUp', closed, 3)).toEqual({
      kind: 'move',
      state: { open: true, active: 2 },
    });
  });

  it('picks the highlighted suggestion with Enter, and nothing without one', () => {
    expect(comboboxKey('Enter', { open: true, active: 1 }, 3)).toEqual({ kind: 'pick', index: 1 });
    expect(comboboxKey('Enter', { open: true, active: -1 }, 3)).toEqual({ kind: 'none' });
    expect(comboboxKey('Enter', closed, 3)).toEqual({ kind: 'none' });
  });

  it('closes with Escape', () => {
    expect(comboboxKey('Escape', { open: true, active: 1 }, 3)).toEqual({
      kind: 'move',
      state: { open: false, active: -1 },
    });
  });

  it('does nothing without suggestions or for other keys', () => {
    expect(comboboxKey('ArrowDown', closed, 0)).toEqual({ kind: 'none' });
    expect(comboboxKey('a', { open: true, active: 0 }, 3)).toEqual({ kind: 'none' });
  });
});
