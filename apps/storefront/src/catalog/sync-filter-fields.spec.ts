import { describe, expect, it } from 'vitest';

import { syncFilterFields } from './sync-filter-fields';

function fields() {
  const input = (type: string, name: string, value: string) => ({
    type,
    name,
    value,
    checked: false,
  });
  return {
    sort: input('hidden', 'sort', 'newest'),
    linen: input('checkbox', 'fibre', 'linen'),
    cotton: input('checkbox', 'fibre', 'cotton'),
    min: input('text', 'priceMin', '100'),
    max: input('text', 'priceMax', '900'),
  };
}

describe('syncFilterFields', () => {
  it('shows what the address says, and leaves hidden fields alone', () => {
    const form = fields();
    form.cotton.checked = true;
    const state = { fibre: ['linen'], priceMax: '500' };
    expect(syncFilterFields(Object.values(form), state, { focused: null, dirty: false })).toBe(
      false,
    );
    expect([form.linen.checked, form.cotton.checked]).toEqual([true, false]);
    expect([form.min.value, form.max.value]).toEqual(['', '500']);
    expect(form.sort.value).toBe('newest');
  });

  it('keeps a price being typed while an earlier filter loads, still to be applied (#432, Q4)', () => {
    const form = fields();
    const typing = syncFilterFields(
      Object.values(form),
      { fibre: 'linen' },
      { focused: form.min, dirty: true },
    );
    expect(form.min.value).toBe('100');
    expect(form.linen.checked).toBe(true);
    expect(typing).toBe(true);
  });

  it('has nothing to apply when the field is only focused, or the focus is elsewhere', () => {
    const form = fields();
    const all = Object.values(form);
    expect(syncFilterFields(all, {}, { focused: form.min, dirty: false })).toBe(false);
    expect(syncFilterFields(all, {}, { focused: null, dirty: true })).toBe(false);
  });
});
