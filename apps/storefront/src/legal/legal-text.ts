import { PAGE_PLACEHOLDERS } from '@shop/contracts';
import type { PagePlaceholder, TextPage } from '@shop/contracts';
import { Marked } from 'marked';

/** The legal and info pages (#340): their paths and the Markdown file each one reads. */
export const LEGAL_PAGES = [
  'offer',
  'privacy',
  'delivery-payment',
  'returns',
  'contacts',
] as const satisfies readonly TextPage[];
export type LegalPage = TextPage;

/** The seller's details a text may name with `{{sellerName}}` and the like. */
export interface SellerDetails {
  readonly sellerName?: string;
  readonly sellerTaxId?: string;
  readonly sellerAddress?: string;
  readonly sellerPhone?: string;
  readonly sellerEmail?: string;
  readonly sellerHours?: string;
  /** The shop's public address, `STOREFRONT_URL`. */
  readonly shopUrl: string;
}

/** A text that starts with its title, `# …`, in the two parts the admin edits (#734). */
export function titleAndText(source: string): { title: string; text: string } {
  const [first = '', ...rest] = source.trim().split('\n');
  return { title: first.replace(/^# +/, ''), text: rest.join('\n').trim() };
}

/** A part of a text that is only true while visits are counted (#676): between two lines of their own. */
const ANALYTICS_PART = /^\{\{#analytics\}\}\n([\s\S]*?)^\{\{\/analytics\}\}(?:\n|$)/gm;

/** The text as this shop shows it: with that part, or without it when nothing is counted. */
export function forAnalytics(source: string, counted: boolean): string {
  return source
    .replaceAll('\r\n', '\n')
    .replace(ANALYTICS_PART, (_whole, part: string) => (counted ? part : ''));
}

const PLACEHOLDER = /\{\{(\w+)\}\}/g;

// Our own texts from the repository: no raw HTML in them is expected, but none is needed
// either, so marked's output is used as it is and only the seller's details are escaped.
const markdown = new Marked({ gfm: true, async: false });

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const FIELDS: ReadonlySet<string> = new Set<PagePlaceholder>(PAGE_PLACEHOLDERS);

/** The `{{name}}` placeholders a text uses that are not seller details (a typo in a text). */
export function unknownPlaceholders(source: string): string[] {
  return [...source.matchAll(PLACEHOLDER)]
    .map((match) => match[1] ?? '')
    .filter((name) => !FIELDS.has(name));
}

/**
 * What is wrong with a legal text from the shop's own folder (#666), if anything. Stricter than the
 * test of this repository's texts, because nobody reviews those: `{{ sellerName }}` with spaces is
 * no placeholder and would show as written.
 */
export function legalTextProblem(written: string): string | undefined {
  const source = forAnalytics(written, true);
  if (!source.startsWith('# ')) return 'must start with a heading, "# …"';
  const [unknown] = unknownPlaceholders(source);
  if (unknown !== undefined) {
    return `unknown {{${unknown}}}, expected one of ${[...FIELDS].join(', ')}`;
  }
  const left = /.{0,20}(?:\{\{|\}\}).{0,20}/.exec(source.replace(PLACEHOLDER, ''))?.[0];
  if (left !== undefined && /\{\{[#/]/.test(left)) {
    return `{{#analytics}} and {{/analytics}} each need a line of their own, near "${left}"`;
  }
  if (left !== undefined) return `a placeholder is written as {{sellerName}}, not "${left}"`;
  const html: string[] = [];
  void markdown.walkTokens(markdown.lexer(source), (token) => {
    if (token.type === 'html') html.push(token.raw.trim());
  });
  return html[0] === undefined ? undefined : `contains HTML, "${html[0].slice(0, 40)}"`;
}

/**
 * A legal text as HTML (#340). The Markdown is rendered first and the seller's details are put
 * in afterwards, escaped, so a value can neither change the formatting nor add markup. A detail
 * that is not set shows `missing` (e.g. "[буде додано]"), marked so it stands out; an unknown
 * placeholder stays as written (the texts' test refuses those).
 */
export function renderLegalText(source: string, seller: SellerDetails, missing: string): string {
  const html = markdown.parse(source) as string;
  return html.replace(PLACEHOLDER, (whole, name: string) => {
    if (!FIELDS.has(name)) return whole;
    const value = seller[name as keyof SellerDetails];
    return value === undefined ? `<mark>${escapeHtml(missing)}</mark>` : escapeHtml(value);
  });
}
