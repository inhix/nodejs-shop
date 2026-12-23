import { describe, expect, it } from 'vitest';

import {
  cardDetails,
  compositionText,
  isFabricListing,
  keyFacts,
  specKeys,
  specRowCount,
  visibleOptions,
} from './fabric-text';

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

  it('offers the fabric filters only on a listing of fabric alone', () => {
    const measure = (length: number, piece: number) => [
      { value: 'piece', count: piece },
      { value: 'length', count: length },
    ];
    expect(isFabricListing(measure(11, 0))).toBe(true);
    expect(isFabricListing(measure(11, 40))).toBe(false);
    expect(isFabricListing(measure(0, 40))).toBe(false);
    expect(isFabricListing(measure(0, 0))).toBe(false);
  });

  it("writes a product's key facts and lists the spec rows it has (#383)", () => {
    const details = {
      composition: [
        { fibre: 'linen' as const, percent: 55 },
        { fibre: 'cotton' as const, percent: 45 },
      ],
      fibreGroup: 'mixed' as const,
      widthCm: 150,
      densityGsm: 170,
      pattern: null,
      care: 'Прати при 40 °C',
      extra: [{ label: 'Плетіння', value: 'Полотняне' }],
    };
    const text = { fibre, width, density: (gsm: number) => `${String(gsm)} г/м²` };
    expect(keyFacts(details, text)).toBe('55% льон, 45% бавовна · 150 см · 170 г/м²');
    expect(
      keyFacts({ ...details, composition: [], widthCm: null, densityGsm: null }, text),
    ).toBeNull();
    expect(keyFacts(null, text)).toBeNull();
    expect(specKeys(details)).toEqual(['composition', 'width', 'density', 'care']);
    expect(specKeys(null)).toEqual([]);
    expect(specRowCount(details)).toBe(5);
    expect(specRowCount(null)).toBe(0);
  });
});
