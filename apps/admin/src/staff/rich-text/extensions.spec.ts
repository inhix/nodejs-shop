import { plainRichText, richTextMarkdown } from '@shop/ui/rich-text';
import { MarkdownManager } from '@tiptap/markdown';
import type { MarkdownExtensionOptions } from '@tiptap/markdown';
import type { JSONContent } from '@tiptap/react';
import { describe, expect, it } from 'vitest';

import { richTextExtensions } from './extensions';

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
});
