/** A piece of a line: plain text, or a link to a page of the admin. */
export interface Inline {
  readonly text: string;
  readonly href?: string;
}

export type Block =
  | { readonly type: 'paragraph'; readonly content: readonly Inline[] }
  | { readonly type: 'steps' | 'list'; readonly items: readonly (readonly Inline[])[] };

/**
 * The helper's answer as paragraphs, numbered steps, lists and links. Everything else stays
 * text: the answer is never HTML, and a link can lead only to a page of the admin.
 */
export function answerBlocks(answer: string, pages: readonly string[]): Block[] {
  const blocks: Block[] = [];
  let open = false;
  for (const raw of answer.split('\n')) {
    const line = raw.trim();
    if (line === '') {
      open = false;
      continue;
    }
    const step = /^\d+[.)]\s+(.+)$/.exec(line)?.[1];
    const item = step ?? /^[-•*]\s+(.+)$/.exec(line)?.[1];
    if (item === undefined) {
      open = false;
      blocks.push({ type: 'paragraph', content: inline(line, pages) });
      continue;
    }
    const type = step === undefined ? 'list' : 'steps';
    const last = blocks.at(-1);
    // Steps with empty lines between them are still one list, or each would be number 1.
    if (last?.type === type && (open || type === 'steps')) {
      blocks[blocks.length - 1] = { type, items: [...last.items, inline(item, pages)] };
    } else blocks.push({ type, items: [inline(item, pages)] });
    open = true;
  }
  return blocks;
}

function inline(line: string, pages: readonly string[]): Inline[] {
  // Told not to, a model still writes **bold** at times.
  const text = line.replaceAll('**', '');
  const pieces: Inline[] = [];
  let from = 0;
  for (const match of text.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)) {
    const [whole, label = '', href = ''] = match;
    if (match.index > from) pieces.push({ text: text.slice(from, match.index) });
    pieces.push(isOurPage(href, pages) ? { text: label, href } : { text: label });
    from = match.index + whole.length;
  }
  if (from < text.length) pieces.push({ text: text.slice(from) });
  return pieces;
}

/** An order or a product the helper looked up (`shop-lookups.ts` in the API gives these). */
const FOUND = /^\/(?:orders\?q=\d{1,10}|products\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/;

function isOurPage(href: string, pages: readonly string[]): boolean {
  return FOUND.test(href) || pages.includes(href.split('#')[0] ?? '');
}
