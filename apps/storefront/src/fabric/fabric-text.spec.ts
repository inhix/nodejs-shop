import { describe, expect, it } from 'vitest';

import { cardDetails, compositionText, visibleOptions } from './fabric-text';

const fibre = (name: string) => ({ cotton: 'бавовна', linen: 'льон' })[name] ?? name;
const width = (cm: number) => `${String(cm)} см`;

describe('fabric text (#381)', () => {
  it('writes a composition as the API sorted it', () => {
    expect(compositionText([{ fibre: 'cotton', percent: 100 }], fibre)).toBe('100% бавовна');
    expect(
      compositionText(
        [
          { fibre: 'linen', percent: 55 },
          { fibre: 'cotton', percent: 45 },
        ],
        fibre,
      ),
    ).toBe('55% льон, 45% бавовна');
  });

  it("writes a card's details line from what it has", () => {
    const text = { fibre, width };
    expect(
      cardDetails({ composition: [{ fibre: 'cotton', percent: 100 }], widthCm: 220 }, text),
    ).toBe('100% бавовна · 220 см');
    expect(cardDetails({ composition: [], widthCm: 150 }, text)).toBe('150 см');
    expect(
      cardDetails({ composition: [{ fibre: 'linen', percent: 100 }], widthCm: null }, text),
    ).toBe('100% льон');
    expect(cardDetails({ composition: [], widthCm: null }, text)).toBeNull();
  });

  it('shows options with products, and ticked ones even at 0', () => {
    const options = [
      { value: 'cotton', count: 3 },
      { value: 'linen', count: 0 },
      { value: 'wool', count: 0 },
    ];
    expect(visibleOptions(options, []).map((o) => o.value)).toEqual(['cotton']);
    expect(visibleOptions(options, ['wool']).map((o) => o.value)).toEqual(['cotton', 'wool']);
  });
});
