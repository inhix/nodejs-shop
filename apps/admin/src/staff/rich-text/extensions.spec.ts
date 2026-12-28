import { textImages } from '@shop/contracts';
import { parseRichText, plainRichText, richTextMarkdown } from '@shop/ui/rich-text';
import { getSchema } from '@tiptap/core';
import { MarkdownManager } from '@tiptap/markdown';
import type { MarkdownExtensionOptions } from '@tiptap/markdown';
import type { JSONContent } from '@tiptap/react';
import { describe, expect, it } from 'vitest';

import { richTextExtensions } from './extensions';
import { photosToReuse, withImagesApart } from './text-image';

/** The editor's reading and writing, without a browser. */
const manager = new MarkdownManager({
  marked: richTextMarkdown() as unknown as NonNullable<MarkdownExtensionOptions['marked']>,
  extensions: richTextExtensions(),
});
const reopened = (markdown: string) => manager.serialize(manager.parse(markdown));
const paragraph = (text: string): JSONContent => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
});

describe('the editor of category and product texts (#636)', () => {
  it('writes every kind of formatting the way it reads it', () => {
    const text =
      '## Льон\n\nДля **суконь** і *сорочок*, [усі](/catalog/lon)\n\n### Догляд\n\n- прати\n- прасувати\n  - вологим\n\n1. раз\n2. два';
    expect(reopened(text)).toBe(text);
  });

  it.each([
    'Тонке.\n\nНе колеться.',
    'Рядок\nдругий',
    'Склад:\n- льон\n- віскоза',
    '    відступ\n\nдалі',
    '> цитата',
    '| a | b |\n|---|---|\n| 1 | 2 |',
    '<b>тег</b> R&D &copy;',
    'Відріз 100*150*2 см, `код`, ~~старе~~',
    '---',
    'Пишіть на {{sellerEmail}}, **{{sellerName}}**\n\n- {{sellerPhone}}',
  ])('loses nothing of an older plain text: %j', (text) => {
    expect(plainRichText(reopened(text))).toBe(plainRichText(text));
  });

  it.each([
    '1989. Рік',
    '1) перший',
    '- не список',
    '+ плюс',
    '# не заголовок',
    '--- лінія',
    '5 * 3 *зірки* _під_ [дужки](x) \\ <b>',
  ])('keeps a typed %j as it is', (text) => {
    const document = { type: 'doc', content: [paragraph(text)] };
    const markdown = manager.serialize(document);
    expect(manager.parse(markdown)).toEqual(document);
    expect(plainRichText(markdown)).toBe(text);
  });

  it('keeps such a line after a line break too', () => {
    const lines = [
      { type: 'text', text: 'Засновано' },
      { type: 'hardBreak' },
      { type: 'text', text: '1989. Рік' },
    ];
    const document = { type: 'doc', content: [{ type: 'paragraph', content: lines }] };
    expect(manager.parse(manager.serialize(document))).toEqual(document);
  });

  describe('images', () => {
    const key = 'texts/019b5e6a-1111-7222-8333-444455556666-1200x800.jpg';
    const other = key.replace('6666-', '7777-');
    const schema = getSchema(richTextExtensions());
    const opened = (markdown: string) => {
      const document = manager.parse(withImagesApart(markdown));
      // What the editor could not hold it would drop without a word.
      schema.nodeFromJSON(document).check();
      return document;
    };

    it('are written the way they are read, whatever the description says', () => {
      const text = `До\n\n![Сукня \\[льон\\] "R&D" 5*3*2](${key})\n\n![Б](${other})\n\n- після`;
      const document = opened(text);
      expect(document.content?.[1]).toEqual({
        type: 'image',
        attrs: { src: key, alt: 'Сукня [льон] "R&D" 5*3*2' },
      });
      expect(manager.serialize(document)).toBe(text);
      expect(parseRichText(text)[1]).toMatchObject({ key, alt: 'Сукня [льон] "R&D" 5*3*2' });
    });

    it.each([
      [`До ![а](${key}) після`, ['paragraph', 'image', 'paragraph']],
      [`До\n![а](${key})\n![б](${other})`, ['paragraph', 'image', 'image']],
      [
        `- один ![а](${key})\n- ![б](${other})\n- два\n\nдалі`,
        ['bulletList', 'image', 'image', 'paragraph'],
      ],
      [`## Льон ![а](${key})\n\nдалі`, ['heading', 'image', 'paragraph']],
    ])('stand between paragraphs, wherever they were: %j', (text, types) => {
      const document = opened(text);
      expect(document.content?.map(({ type }) => type)).toEqual(types);
      const words = (markdown: string) =>
        plainRichText(markdown.replace(/!\[.\]\([^)]+\)/g, ''))
          .replace(/\s+/g, ' ')
          .trim();
      expect(words(manager.serialize(document))).toBe(words(text));
      expect(textImages(manager.serialize(document))).toEqual(textImages(text));
    });

    it('of the other languages are offered once, but for those this text has', () => {
      const third = key.replace('6666-', '8888-');
      const others = [
        `![Сукня \\[льон\\]](${key})\n\n![Нитки](${other})\n\n![Знову](${key})`,
        `- ![Buttons](${third})\n- ![Dress](${key})`,
      ];
      expect(photosToReuse('Text', others)).toEqual([
        { key, alt: 'Сукня [льон]' },
        { key: other, alt: 'Нитки' },
        { key: third, alt: 'Buttons' },
      ]);
      expect(photosToReuse(`![Threads](${other})`, others).map((photo) => photo.key)).toEqual([
        key,
        third,
      ]);
      expect(photosToReuse('Text', ['', 'Без фото'])).toEqual([]);
    });

    it('from another address stay out', () => {
      const text = '![а](https://shop.example/a.png)';
      expect(JSON.stringify(opened(text))).not.toContain('"image"');
      expect(withImagesApart(text)).toBe(text);
    });
  });
});
