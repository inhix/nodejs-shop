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
});
