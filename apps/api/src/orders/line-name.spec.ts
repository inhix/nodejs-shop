import { describe, expect, it } from 'vitest';

import { lineName } from './line-name.js';

describe('order lines in emails and on receipts (#433 R7)', () => {
  const line = { kind: 'product', name: 'Льон' } as const;

  it('tell two variants of one product apart, the colour first', () => {
    expect(lineName({ ...line, attributes: { color: 'синій' } }, 'uk')).toBe('Льон, синій');
    expect(lineName({ ...line, attributes: { size: 'M', color: 'білий' } }, 'en')).toBe(
      'Льон, білий, M',
    );
  });

  it('are just the name when there was nothing to choose', () => {
    expect(lineName({ ...line, attributes: {} }, 'uk')).toBe('Льон');
  });

  it('say that a sample is one', () => {
    const attributes = { size: 'M', color: 'синій' };
    expect(lineName({ ...line, kind: 'sample', attributes }, 'uk')).toBe('Зразок: Льон, синій');
  });
});
