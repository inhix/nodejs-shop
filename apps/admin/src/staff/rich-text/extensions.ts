import { isSafeHref, richTextMarkdown } from '@shop/ui/rich-text';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Markdown } from '@tiptap/markdown';
import type { MarkdownExtensionOptions } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';

import { TextDocument, textImage } from './text-image';

/** A line that Markdown would read as a heading, a list item or its number: "1989. Рік". */
const LINE_MARK = /^(\s*)(?:([-+#])|(\d+)([.)]))(?=\s|#|$)/gm;

/** Tiptap leaves such a line as it is, and the text would come back as a list. */
const TextParagraph = Paragraph.extend({
  renderMarkdown(node, helpers, context) {
    const text = this.parent?.(node, helpers, context) ?? '';
    return text.replace(
      LINE_MARK,
      (_line, space: string, mark?: string, number?: string, dot?: string) =>
        mark === undefined ? `${space}${number ?? ''}\\${dot ?? ''}` : `${space}\\${mark}`,
    );
  },
});

/**
 * What a category or product text may have (#636); the shop shows exactly this. New ones for each
 * editor: Tiptap adds to the parser it is given.
 */
export const richTextExtensions = (imagesUrl = '') => [
  StarterKit.configure({
    document: false,
    heading: { levels: [2, 3] },
    link: {
      openOnClick: false,
      isAllowedUri: isSafeHref,
      // "1.5" and "shop.ua" in a sentence are not links; an address in full is.
      shouldAutoLink: (url) => /^https?:\/\//i.test(url),
      HTMLAttributes: { target: null, rel: null },
    },
    paragraph: false,
    blockquote: false,
    code: false,
    codeBlock: false,
    horizontalRule: false,
    strike: false,
    trailingNode: false,
    underline: false,
  }),
  TextDocument,
  TextParagraph,
  textImage(imagesUrl),
  // Tiptap's type names the module's default instance; any instance has what it uses.
  Markdown.configure({
    marked: richTextMarkdown() as unknown as NonNullable<MarkdownExtensionOptions['marked']>,
  }),
];
