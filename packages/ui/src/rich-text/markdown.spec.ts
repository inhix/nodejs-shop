import { describe, expect, it } from 'vitest';

import { isSafeHref, parseRichText, plainRichText } from './markdown.js';

const text = (value: string) => ({ type: 'text', text: value });
const paragraph = (value: string) => ({ type: 'paragraph', children: [text(value)] });

describe('parseRichText (#636)', () => {
  it('reads headings, bold, italic, links and lists', () => {
    expect(
      parseRichText(
        '## Як вибрати\n\n**Льон** і *бавовна*: [усі](/catalog/lon)\n\n### Далі\n\n- один\n- два\n  - у ньому\n\n3. три',
      ),
    ).toEqual([
      { type: 'heading', level: 1, children: [text('Як вибрати')] },
      {
        type: 'paragraph',
        children: [
          { type: 'strong', children: [text('Льон')] },
          text(' і '),
          { type: 'em', children: [text('бавовна')] },
          text(': '),
          { type: 'link', href: '/catalog/lon', children: [text('усі')] },
        ],
      },
      { type: 'heading', level: 2, children: [text('Далі')] },
      {
        type: 'list',
        items: [
          [paragraph('один')],
          [paragraph('два'), { type: 'list', items: [[paragraph('у ньому')]] }],
        ],
      },
      { type: 'list', start: 3, items: [[paragraph('три')]] },
    ]);
  });

  it('keeps the paragraphs and line breaks of a plain text', () => {
    expect(parseRichText('Тонке.\nНе колеться.\n\nДля суконь.')).toEqual([
      {
        type: 'paragraph',
        children: [text('Тонке.'), { type: 'break' }, text('Не колеться.')],
      },
      paragraph('Для суконь.'),
    ]);
  });

  it.each([
    '> цитата',
    '`код`',
    '~~старе~~ ~20~',
    '---',
    '<b>тег</b>',
    '<script>alert(1)</script>',
    '| a | b |',
    '```',
    '[a]: https://shop.example',
    'R&D &copy;',
    'Відріз 100*150*2 см',
  ])('leaves %s as it was typed', (typed) => {
    expect(plainRichText(typed)).toBe(typed);
    expect(parseRichText(typed)[0]?.type).toBe('paragraph');
  });

  describe('images uploaded here', () => {
    const key = 'texts/019b5e6a-1111-7222-8333-444455556666-1200x800.jpg';
    const image = { type: 'image', key, alt: 'Льон', width: 1200, height: 800 };
    const paragraph = (words: string) => ({ type: 'paragraph', children: [text(words)] });

    it('stand on their own between the paragraphs, with their size', () => {
      expect(parseRichText(`До\n\n![Льон](${key})\n\nПісля`)).toEqual([
        paragraph('До'),
        image,
        paragraph('Після'),
      ]);
      expect(parseRichText(`До\n![Льон](${key})\nПісля`)).toEqual([
        paragraph('До'),
        image,
        paragraph('Після'),
      ]);
    });

    it('may be in a list, and have brackets and quotes in the description', () => {
      expect(parseRichText(`- ![Льон](${key})`)).toEqual([{ type: 'list', items: [[image]] }]);
      expect(parseRichText(`![Льон \\[2\\] &quot;Літо&quot;](${key})`)).toEqual([
        { ...image, alt: 'Льон [2] "Літо"' },
      ]);
    });

    it.each([
      `https://shop.example/${key}`,
      `/${key}`,
      key.replace('texts/', 'texts/../products/'),
      key.replace('.jpg', '.svg'),
      key.replace('-1200x800', ''),
      `${key}?x`,
    ])('are never read from %s', (address) => {
      expect(JSON.stringify(parseRichText(`![Льон](${address})`))).not.toContain('"image"');
    });

    it('add nothing to the words for search engines', () => {
      expect(plainRichText(`До\n\n![Льон](${key})\n\nПісля`)).toBe('До\nПісля');
    });
  });

  it('makes a picture from elsewhere a link with its words', () => {
    expect(parseRichText('![фото](https://shop.example/a.png)')).toEqual([
      {
        type: 'paragraph',
        children: [
          text('!'),
          { type: 'link', href: 'https://shop.example/a.png', children: [text('фото')] },
        ],
      },
    ]);
  });

  it('loses nothing of an indented line or a table', () => {
    expect(plainRichText('    відступ\n\nдалі')).toMatch(/^\s*відступ\nдалі$/);
    const table = plainRichText('| a | b |\n|---|---|\n| 1 | 2 |');
    for (const cell of ['a', 'b', '1', '2']) expect(table).toContain(cell);
  });

  it('shows what the editor escaped as it was typed', () => {
    expect(plainRichText('5 \\* 3 &lt;b&gt; &amp; \\[x\\] 1989\\. Рік')).toBe(
      '5 * 3 <b> & [x] 1989. Рік',
    );
  });

  it('leaves out the editor’s empty lines', () => {
    expect(parseRichText('а\n\n&nbsp;\n\nб')).toEqual([paragraph('а'), paragraph('б')]);
  });

  it('keeps the words of an unsafe link without the link', () => {
    expect(parseRichText('[натисни](javascript:alert(1))')).toEqual([paragraph('натисни')]);
  });
});

it('allows links to pages, mail and phones only', () => {
  for (const href of [
    '{{shopUrl}}/catalog',
    '%7B%7BshopUrl%7D%7D/catalog',
    '/catalog/lon',
    'https://shop.example',
    'mailto:a@shop.example',
    'tel:+380501234567',
    '#a',
  ]) {
    expect(isSafeHref(href), href).toBe(true);
  }
  for (const href of [
    '{{shopUrl}}.elsewhere.example',
    '{{sellerEmail}}',
    'javascript:alert(1)',
    'data:text/html,x',
    '//other.example',
    '/\\other.example',
    'JaVaScRiPt:1',
    ' javascript:1',
    '',
  ]) {
    expect(isSafeHref(href), href).toBe(false);
  }
});

it('gives the words without the marks, a line each', () => {
  expect(plainRichText('## Льон\n\nДля **суконь**.\n\n- білий\n- сірий')).toBe(
    'Льон\nДля суконь.\nбілий\nсірий',
  );
});
