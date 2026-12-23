import { describe, expect, it } from 'vitest';

import { sampleCode, sampleName } from './sample-line.js';

describe('sample lines (ADR 0034)', () => {
  it('name the fabric and its colour, in the order’s language', () => {
    expect(sampleName('Льон', { color: 'синій', size: 'L' }, 'uk')).toBe('Зразок: Льон, синій');
    expect(sampleName('Linen', { color: 'синій' }, 'en')).toBe('Sample: Linen, синій');
  });

  it('leave the colour out when the variant has none', () => {
    expect(sampleName('Льон', {}, 'uk')).toBe('Зразок: Льон');
  });

  it('have their own item code', () => {
    expect(sampleCode('FAB-1')).toBe('FAB-1-SAMPLE');
  });
});
