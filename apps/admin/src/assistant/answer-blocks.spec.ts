import { describe, expect, it } from 'vitest';

import { answerBlocks } from './answer-blocks';

const PAGES = ['/orders', '/help/orders'];

describe("the helper's answer (#549)", () => {
  it('has paragraphs, steps and lists', () => {
    expect(answerBlocks('Ось як:\n1. Відкрийте.\n2. Натисніть.\n\n- Увага', PAGES)).toEqual([
      { type: 'paragraph', content: [{ text: 'Ось як:' }] },
      { type: 'steps', items: [[{ text: 'Відкрийте.' }], [{ text: 'Натисніть.' }]] },
      { type: 'list', items: [[{ text: 'Увага' }]] },
    ]);
  });

  it('keeps steps with empty lines between them as one list', () => {
    expect(answerBlocks('1. Раз\n\n2. Два', PAGES)).toEqual([
      { type: 'steps', items: [[{ text: 'Раз' }], [{ text: 'Два' }]] },
    ]);
  });

  it('links only to pages of the admin', () => {
    const answer =
      'Див. [Замовлення](/orders) і [Як](/help/orders#cancel), не [це](https://example.com) чи [те](javascript:alert) або [інше](//example.com).';
    expect(answerBlocks(answer, PAGES)).toEqual([
      {
        type: 'paragraph',
        content: [
          { text: 'Див. ' },
          { text: 'Замовлення', href: '/orders' },
          { text: ' і ' },
          { text: 'Як', href: '/help/orders#cancel' },
          { text: ', не ' },
          { text: 'це' },
          { text: ' чи ' },
          { text: 'те' },
          { text: ' або ' },
          { text: 'інше' },
          { text: '.' },
        ],
      },
    ]);
  });

  it('shows a link that is still being written as text, and drops bold marks', () => {
    expect(answerBlocks('**Так**, [Замов', PAGES)).toEqual([
      { type: 'paragraph', content: [{ text: 'Так, [Замов' }] },
    ]);
    expect(answerBlocks('', PAGES)).toEqual([]);
  });

  it('links an order and a product that were looked up, and nothing like them', () => {
    const product = '/products/01a2a75f-61d6-7e85-9624-d03d4c290f38';
    const hrefOf = (href: string) => {
      const [block] = answerBlocks(`[Відкрити](${href})`, []);
      return block?.type === 'paragraph' ? block.content[0]?.href : undefined;
    };
    expect(hrefOf('/orders?q=100018')).toBe('/orders?q=100018');
    expect(hrefOf(product)).toBe(product);
    for (const other of [
      '/orders?q=olena@example.com',
      '/orders?q=1&view=all',
      `${product}/../../logout`,
      `https://evil.test${product}`,
    ]) {
      expect(hrefOf(other)).toBeUndefined();
    }
  });
});
