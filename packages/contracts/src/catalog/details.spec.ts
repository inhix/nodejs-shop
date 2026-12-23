import { describe, expect, it } from 'vitest';

import {
  colorFamiliesSchema,
  compositionInputSchema,
  fibreGroup,
  productDetailsInputSchema,
  sortComposition,
  swatchHexSchema,
} from './details.js';

describe('composition (ADR 0033)', () => {
  it('takes fibres listed once with shares adding up to 100%', () => {
    expect(compositionInputSchema.safeParse([{ fibre: 'cotton', percent: 100 }]).success).toBe(
      true,
    );
    expect(
      compositionInputSchema.safeParse([
        { fibre: 'cotton', percent: 95 },
        { fibre: 'elastane', percent: 5 },
      ]).success,
    ).toBe(true);
  });

  it.each([
    ['shares under 100%', [{ fibre: 'cotton', percent: 90 }]],
    [
      'a fibre twice',
      [
        { fibre: 'cotton', percent: 50 },
        { fibre: 'cotton', percent: 50 },
      ],
    ],
    ['no fibre', []],
    ['an unknown fibre', [{ fibre: 'hemp', percent: 100 }]],
    [
      'a share of 0',
      [
        { fibre: 'cotton', percent: 0 },
        { fibre: 'linen', percent: 100 },
      ],
    ],
  ])('refuses %s', (_case, parts) => {
    expect(compositionInputSchema.safeParse(parts).success).toBe(false);
  });

  it('writes the largest share first, equal shares in the fibre list order', () => {
    expect(
      sortComposition([
        { fibre: 'viscose', percent: 35 },
        { fibre: 'polyester', percent: 65 },
      ]),
    ).toEqual([
      { fibre: 'polyester', percent: 65 },
      { fibre: 'viscose', percent: 35 },
    ]);
    expect(
      sortComposition([
        { fibre: 'linen', percent: 50 },
        { fibre: 'cotton', percent: 50 },
      ]).map((part) => part.fibre),
    ).toEqual(['cotton', 'linen']);
  });

  it('groups by the main fibre from 80%, otherwise mixed (decision 3)', () => {
    expect(fibreGroup([{ fibre: 'linen', percent: 100 }])).toBe('linen');
    expect(
      fibreGroup([
        { fibre: 'elastane', percent: 5 },
        { fibre: 'cotton', percent: 95 },
      ]),
    ).toBe('cotton');
    expect(
      fibreGroup([
        { fibre: 'cotton', percent: 80 },
        { fibre: 'polyester', percent: 20 },
      ]),
    ).toBe('cotton');
    expect(
      fibreGroup([
        { fibre: 'cotton', percent: 79 },
        { fibre: 'polyester', percent: 21 },
      ]),
    ).toBe('mixed');
  });
});

describe('details input', () => {
  it('fills what is left out with null', () => {
    expect(productDetailsInputSchema.parse({ widthCm: 150 })).toEqual({
      composition: null,
      widthCm: 150,
      densityGsm: null,
      pattern: null,
      care: null,
      extra: [],
    });
  });

  it('takes extra spec rows with a label and a value, up to 20 (#385)', () => {
    const row = { label: { uk: 'Плетіння', en: 'Weave' }, value: { uk: 'Полотняне' } };
    expect(productDetailsInputSchema.parse({ extra: [row] }).extra).toEqual([row]);
    expect(productDetailsInputSchema.safeParse({ extra: Array(21).fill(row) }).success).toBe(false);
    expect(
      productDetailsInputSchema.safeParse({ extra: [{ label: { uk: '' }, value: { uk: 'x' } }] })
        .success,
    ).toBe(false);
  });

  it.each([
    ['a width under 30 cm', { widthCm: 29 }],
    ['a width over 4 m', { widthCm: 401 }],
    ['a density over 1000 g/m²', { densityGsm: 1001 }],
    ['an unknown pattern', { pattern: 'paisley' }],
    ['an unknown field', { colour: 'red' }],
  ])('refuses %s', (_case, input) => {
    expect(productDetailsInputSchema.safeParse(input).success).toBe(false);
  });
});

describe('variant colour', () => {
  it('takes one or two families, each once, and a shade in lower case', () => {
    expect(colorFamiliesSchema.safeParse(['blue', 'white']).success).toBe(true);
    expect(colorFamiliesSchema.safeParse(['blue', 'white', 'red']).success).toBe(false);
    expect(colorFamiliesSchema.safeParse(['blue', 'blue']).success).toBe(false);
    expect(colorFamiliesSchema.safeParse(['navy']).success).toBe(false);
    expect(swatchHexSchema.parse('#26324A')).toBe('#26324a');
    expect(swatchHexSchema.safeParse('26324a').success).toBe(false);
  });
});
