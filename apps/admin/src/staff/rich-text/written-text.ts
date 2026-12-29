import type { JSONContent } from '@tiptap/core';

/**
 * What the editor would write in a way that Markdown reads differently, changed before it writes
 * it. Tiptap puts a backslash before `_` and the like, and Markdown makes links of addresses with
 * the backslashes still in them: "my_shop@…" became a link to "shop@…".
 */

/** The addresses Markdown makes links of by itself. */
const ADDRESS =
  /(?<![\w@/.+-])(?:(?:https?:\/\/|www\.)[^\s<>]+|[\w.+-]+@[a-z\d-]+(?:\.[a-z\d-]+)+)/gi;

/** What Tiptap writes differently inside an address. */
const CHANGED = /[\\`*_[\]~&]/;

const LETTER = /^[\p{L}\p{N}]/u;

/** Without what ends the sentence rather than the address. */
function withoutEnd(address: string): string {
  const end = address.includes('(') ? /[.,;:!?'"»”*]+$/ : /[.,;:!?'"»”*)\]]+$/;
  return address.replace(end, '');
}

function hrefOf(address: string): string {
  if (/^https?:/i.test(address)) return address;
  return /^www\./i.test(address) ? `http://${address}` : `mailto:${address}`;
}

const hasMark = (node: JSONContent | undefined, type: string) =>
  node?.marks?.some((mark) => mark.type === type) === true;

/** Such an address as a link, which keeps every character. */
function withLinks(node: JSONContent): JSONContent[] {
  const { text = '' } = node;
  if (node.type !== 'text' || hasMark(node, 'link')) return [node];
  const pieces: JSONContent[] = [];
  let done = 0;
  for (const { 0: match, index } of text.matchAll(ADDRESS)) {
    const address = withoutEnd(match);
    if (!CHANGED.test(address)) continue;
    if (index > done) pieces.push({ ...node, text: text.slice(done, index) });
    const link = { type: 'link', attrs: { href: hrefOf(address) } };
    pieces.push({ ...node, text: address, marks: [...(node.marks ?? []), link] });
    done = index + address.length;
  }
  return done === 0 ? [node] : [...pieces, { ...node, text: text.slice(done) }];
}

const without = (node: JSONContent, type: string): JSONContent => ({
  ...node,
  marks: node.marks?.filter((mark) => mark.type !== type),
});

/**
 * Bold or italic that has a letter right outside its last or first sign ("**Склад:**льон") is read
 * as stars: the signs go outside it.
 */
function withoutEdgeSigns(nodes: readonly JSONContent[], type: string): JSONContent[] {
  return nodes.flatMap((node, index) => {
    if (node.type !== 'text' || !hasMark(node, type)) return [node];
    const { text = '' } = node;
    const [before, after] = [nodes[index - 1], nodes[index + 1]];
    // Digits right after a digit are a size to Markdown: 5*10*.
    if (type === 'italic' && !hasMark(before, type) && /^\d/.test(text)) {
      if (/\d$/.test(before?.text ?? '')) return [without(node, type)];
    }
    /** Whether the mark ends here and something other than a space or a sign follows. */
    const touches = (next: JSONContent | undefined, letter: boolean) =>
      next?.type === 'text' && !hasMark(next, type) && (letter || (next.marks ?? []).length > 0);
    const start = touches(before, /[\p{L}\p{N}]$/u.test(before?.text ?? ''))
      ? (/^[\p{P}\p{S}]+/u.exec(text)?.[0] ?? '')
      : '';
    const rest = text.slice(start.length);
    const end = touches(after, LETTER.test(after?.text ?? ''))
      ? (/[\p{P}\p{S}]+$/u.exec(rest)?.[0] ?? '')
      : '';
    return [
      { ...without(node, type), text: start },
      { ...node, text: rest.slice(0, rest.length - end.length) },
      { ...without(node, type), text: end },
    ];
  });
}

/** The nodes of a document as the editor is to write them. */
export function asWritten(nodes: readonly JSONContent[]): JSONContent[] {
  const inside = nodes.flatMap((node) =>
    withLinks(node.content === undefined ? node : { ...node, content: asWritten(node.content) }),
  );
  return ['bold', 'italic']
    .reduce(withoutEdgeSigns, inside)
    .filter(({ type, text }) => type !== 'text' || text !== '');
}
