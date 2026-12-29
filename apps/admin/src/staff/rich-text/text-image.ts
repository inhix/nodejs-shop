import { textImages, textImageSize } from '@shop/contracts';
import { parseRichText, richTextMarkdown } from '@shop/ui/rich-text';
import { mergeAttributes, Node } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import { Image } from '@tiptap/extension-image';
import { NodeSelection, Selection } from '@tiptap/pm/state';

import { asWritten } from './written-text';

/**
 * An image of a text in the editor (#636). `src` is the file's key, as the text stores it. It
 * stands between paragraphs, never in a list, and only a file uploaded here is taken: a copied one
 * keeps its key, and one from Word or another site is left out.
 */
export const textImage = (imagesUrl: string) =>
  Image.extend({
    group: '',
    addAttributes: () => ({
      src: { default: '', parseHTML: (element: HTMLElement) => element.dataset.key },
      alt: { default: '' },
    }),
    parseHTML: () => [
      {
        tag: 'img[data-key]',
        getAttrs: ({ dataset }: HTMLElement) =>
          textImageSize(dataset.key ?? '') === undefined ? false : null,
      },
    ],
    renderHTML({ HTMLAttributes: { src, alt } }) {
      const key = String(src);
      return [
        'img',
        mergeAttributes(this.options.HTMLAttributes, {
          src: `${imagesUrl}/${key}`,
          alt: String(alt),
          'data-key': key,
          ...textImageSize(key),
          class: 'block h-auto max-w-full [&.ProseMirror-selectednode]:outline-3',
        }),
      ];
    },
    parseMarkdown: ({ href, text }) => ({ type: 'image', attrs: { src: String(href), alt: text } }),
    renderMarkdown: ({ attrs }) => {
      const alt = String(attrs?.alt)
        .replace(/\s+/g, ' ')
        .replace(/[\\[\]]/g, '\\$&');
      return `![${alt}](${String(attrs?.src)})`;
    },
    addInputRules: () => [],
  });

/** A text's top level, which may have images. */
export const TextDocument = Node.create({
  name: 'doc',
  topNode: true,
  content: '(block | image)+',
  renderMarkdown: ({ content }, helpers) =>
    content === undefined ? '' : helpers.renderChildren(asWritten(content), '\n\n'),
});

const markdown = richTextMarkdown();

/**
 * The text with every image in a paragraph of its own, as the editor needs it: the helper or an
 * import may write one inside a sentence, a heading or a list. Those of a heading or a list go
 * right after it.
 */
export function withImagesApart(text: string): string {
  if (textImages(text).length === 0) return text;
  const parts = markdown.lexer(text).flatMap(({ type, raw }) => {
    const images = textImages(raw).map((image) => image.markdown);
    if (images.length === 0) return raw;
    if (type === 'paragraph') {
      return images.reduce((all, image) => all.replace(image, () => `\n\n${image}\n\n`), raw);
    }
    const words = images
      .reduce((all, image) => all.replace(image, ''), raw)
      // An item or a heading that was only an image.
      .replace(/^[ \t]*(?:[-*+]|\d+[.)]|#+)[ \t]*$/gm, '');
    return `${words}\n\n${images.join('\n\n')}\n\n`;
  });
  // More than one empty line would be an empty paragraph.
  return parts
    .join('')
    .replace(/\s*\n\n(?=!\[)/g, '\n\n')
    .replace(/(!\[.*\]\(texts\/[^\s)]+\))\n\s*\n/g, '$1\n\n')
    .trim();
}

/**
 * The photos of a text in its other languages, saved or not, that this one does not show yet (owner,
 * #636): the same file can be used in each, with a description of its own.
 */
export function photosToReuse(
  text: string,
  others: readonly string[],
): { key: string; alt: string }[] {
  const seen = new Set(textImages(text).map(({ key }) => key));
  return others.flatMap((other) =>
    parseRichText(withImagesApart(other)).flatMap((block) => {
      if (block.type !== 'image' || seen.has(block.key)) return [];
      seen.add(block.key);
      return [{ key: block.key, alt: block.alt }];
    }),
  );
}

/** The same for an open editor: every language of a text is a field of the same form. */
export function photosNearby(editor: Editor): { key: string; alt: string }[] {
  const own = editor.view.dom.closest('[data-rich-text-field]');
  const fields = own?.closest('form')?.querySelectorAll('[data-rich-text-field]') ?? [];
  const textOf = (field: Element) =>
    field.querySelector<HTMLInputElement>('input[type="hidden"]')?.value ?? '';
  return photosToReuse(
    own === null ? '' : textOf(own),
    [...fields].filter((field) => field !== own).map(textOf),
  );
}

/** How many images the text has now. */
export function imageCount({ state }: Editor): number {
  return state.doc.children.filter(({ type }) => type.name === 'image').length;
}

/** The image that is selected; `undefined` when none is. */
export function selectedImage({ state: { selection } }: Editor): { alt: string } | undefined {
  if (!(selection instanceof NodeSelection) || selection.node.type.name !== 'image')
    return undefined;
  return { alt: String(selection.node.attrs.alt) };
}

/** Puts an image after the paragraph or list the cursor is in, and the cursor after the image. */
export function insertImage(editor: Editor, attrs: { src: string; alt: string }): void {
  const { doc, selection } = editor.state;
  const { $to } = selection;
  const top = $to.depth === 0 ? null : $to.node(1);
  const to = top === null ? selection.to : $to.after(1);
  // An empty line gives its place to the image.
  const from = top?.type.name === 'paragraph' && top.content.size === 0 ? $to.before(1) : to;
  const last = to === doc.content.size;
  editor
    .chain()
    .insertContentAt({ from, to }, [
      { type: 'image', attrs },
      // Somewhere to go on writing.
      ...(last ? [{ type: 'paragraph' }] : []),
    ])
    .command(({ tr }) => {
      tr.setSelection(Selection.near(tr.doc.resolve(from + 1)));
      return true;
    })
    .run();
}
