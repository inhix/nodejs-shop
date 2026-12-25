import { describe, expect, it } from 'vitest';

import { trackedRequest } from './request-body.js';

const REQUEST = {
  kind: 'idea',
  title: 'Сертифікати, як у @shop',
  text: 'Перший рядок\nДругий <!-- прихований --> рядок',
  english: 'Gift cards, see #12.',
  original: 'хочу сертифікати\nдля @olena',
} as const;

describe('a request as an issue (#549)', () => {
  it('has the approved text, then English, then the original words', () => {
    const { body } = trackedRequest(REQUEST);
    expect(body).toMatch(/^\*\*Ідея\*\*[^]+Перший рядок[^]+### In English[^]+Gift cards[^]+> хочу/);
    expect(body).toContain('> хочу сертифікати\n> для');
  });

  it('notifies nobody, links nothing and hides nothing', () => {
    const { title, body } = trackedRequest(REQUEST);
    expect(title).not.toContain('@shop');
    expect(body).not.toMatch(/@\w|#\d|<!--/);
    expect(body).toContain('&lt;!-- прихований --> рядок');
  });

  it('leaves out the original words and the English version when they are not sent', () => {
    const { body } = trackedRequest({ ...REQUEST, original: undefined, english: undefined });
    expect(body).not.toContain('Як про це написали');
    expect(body).not.toContain('In English');
  });
});
