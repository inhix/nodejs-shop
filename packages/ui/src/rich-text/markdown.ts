import { startsWithTextImage, textImageSize } from '@shop/contracts';
import { Marked } from 'marked';
import type { Token, Tokens } from 'marked';

/** Not read as formatting: these marks stay in the text as they were typed. */
const AS_TYPED = [
  'blockquote',
  'code',
  'codespan',
  'def',
  'del',
  'fences',
  'hr',
  'html',
  'lheading',
  'reflink',
  'table',
  'tag',
] as const;

/**
 * The Markdown of category and product texts (#636): headings, bold, italic, lists, links and
 * images uploaded here, and every line break counts. The shop and the admin's editor both read texts with it, so neither
 * shows less than the other, and the plain texts written before it stay whole.
 */
export function richTextMarkdown(): Marked {
  return new Marked({
    gfm: true,
    breaks: true,
    async: false,
    tokenizer: {
      ...Object.fromEntries(AS_TYPED.map((name) => [name, () => undefined])),
      // A size keeps its stars: 100*150*2 is not italic.
      emStrong: (source, _masked, before) =>
        /^\*\d/.test(source) && /\d/.test(before ?? '') ? undefined : false,
      // An image from anywhere else is a link after a `!`. `false`: as marked does.
      link: (source) =>
        source.startsWith('!') && !startsWithTextImage(source) ? undefined : false,
    },
  });
}

const markdown = richTextMarkdown();

/** What the editor writes for characters that mean something in HTML. */
const ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&nbsp;': ' ',
};

function decoded(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|nbsp);/g, (entity) => ENTITIES[entity] ?? entity);
}

/** A piece of a line. */
export type RichInline =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'break' }
  | { readonly type: 'strong' | 'em'; readonly children: readonly RichInline[] }
  | { readonly type: 'link'; readonly href: string; readonly children: readonly RichInline[] };

export type RichBlock =
  | { readonly type: 'heading'; readonly level: 1 | 2; readonly children: readonly RichInline[] }
  | { readonly type: 'paragraph'; readonly children: readonly RichInline[] }
  | {
      readonly type: 'image';
      /** Its file, under the address the shop's photos are served from. */
      readonly key: string;
      readonly alt: string;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly type: 'list';
      /** The first number; absent for a bulleted list. */
      readonly start?: number;
      readonly items: readonly (readonly RichBlock[])[];
    };

/** `{{shopUrl}}/catalog`: the shop's own address is filled in (ADR 0053). */
const SHOP_URL = /^(?:\{\{|%7B%7B)shopUrl(?:\}\}|%7D%7D)(?:[/?#]|$)/;

/** A page of the shop, a website, a mail or a phone link: never `javascript:` or `data:`. */
export function isSafeHref(href: string): boolean {
  return /^(?:https?:\/\/|mailto:|tel:|\/(?![/\\])|#)/i.test(href) || SHOP_URL.test(href);
}

function inline(tokens: readonly Token[]): RichInline[] {
  return tokens.flatMap((token): RichInline[] => {
    switch (token.type) {
      case 'br':
        return [{ type: 'break' }];
      case 'strong':
      case 'em':
        return [{ type: token.type, children: inline(token.tokens ?? []) }];
      case 'link': {
        const { href, tokens: children } = token as Tokens.Link;
        const inside = inline(children);
        return isSafeHref(href) ? [{ type: 'link', href, children: inside }] : inside;
      }
      default: {
        if (token.type === 'text' && token.tokens !== undefined) return inline(token.tokens);
        const text = 'text' in token && typeof token.text === 'string' ? token.text : token.raw;
        return [{ type: 'text', text: decoded(text) }];
      }
    }
  });
}

function blocks(tokens: readonly Token[]): RichBlock[] {
  return tokens.flatMap((token): RichBlock[] => {
    switch (token.type) {
      case 'space':
        return [];
      case 'heading': {
        const { depth, tokens: children } = token as Tokens.Heading;
        return [{ type: 'heading', level: depth <= 2 ? 1 : 2, children: inline(children) }];
      }
      case 'list': {
        const { ordered, start, items } = token as Tokens.List;
        return [
          {
            type: 'list',
            ...(ordered && { start: typeof start === 'number' ? start : 1 }),
            items: items.map((item) => blocks(item.tokens)),
          },
        ];
      }
      default:
        return paragraphs('tokens' in token ? (token.tokens ?? []) : [token]);
    }
  });
}

/** A paragraph, or the paragraphs around the images in it: an image has the width to itself. */
function paragraphs(tokens: readonly Token[]): RichBlock[] {
  const at = tokens.findIndex(({ type }) => type === 'image');
  const image = tokens[at];
  if (image === undefined) return paragraph(inline(tokens));
  const { href: key, text } = image as Tokens.Image;
  const size = textImageSize(key);
  return [
    ...paragraph(inline(tokens.slice(0, at))),
    ...(size === undefined ? [] : [{ type: 'image' as const, key, alt: decoded(text), ...size }]),
    ...paragraphs(tokens.slice(at + 1)),
  ];
}

function paragraph(children: readonly RichInline[]): RichBlock[] {
  const isWords = ({ type }: RichInline) => type !== 'break';
  const words = children.slice(children.findIndex(isWords), children.findLastIndex(isWords) + 1);
  // An empty line in the editor is a paragraph of one space.
  return plain(words).trim() === '' ? [] : [{ type: 'paragraph', children: words }];
}

export function parseRichText(text: string): RichBlock[] {
  return blocks(markdown.lexer(text));
}

function plain(children: readonly RichInline[]): string {
  return children
    .map((child) => {
      if (child.type === 'text') return child.text;
      return child.type === 'break' ? '\n' : plain(child.children);
    })
    .join('');
}

function plainBlocks(all: readonly RichBlock[]): string[] {
  return all.flatMap((block) => {
    if (block.type === 'image') return [];
    return block.type === 'list' ? block.items.flatMap(plainBlocks) : [plain(block.children)];
  });
}

/** The words without the marks, a line per paragraph or list item: for search engines. */
export function plainRichText(text: string): string {
  return plainBlocks(parseRichText(text)).join('\n');
}
