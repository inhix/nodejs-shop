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

/** Finds what a text would not show: more than `RichText` reads. */
const markdown = new Marked({ gfm: true, async: false });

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
  return unshown(source);
}

/** Kinds of Markdown the shop shows as the signs they are written with (ADR 0044). */
const NOT_SHOWN: Readonly<Record<string, string>> = {
  html: 'HTML',
  table: 'a table',
  blockquote: 'a quote',
  hr: 'a dividing line',
  code: 'a line with four spaces or more before it, or code',
  codespan: 'code',
  del: 'struck out text',
  def: 'a link written in two places',
  image: 'an image',
};

function unshown(source: string): string | undefined {
  const problems: string[] = [];
  void markdown.walkTokens(markdown.lexer(source), ({ type, raw }) => {
    const underlined = type === 'heading' && !/^ {0,3}#/.test(raw);
    const kind = underlined ? 'a heading with a line under it' : NOT_SHOWN[type];
    if (kind !== undefined) problems.push(`contains ${kind}, "${raw.trim().slice(0, 40)}"`);
  });
  return problems[0];
}

/** A page's title with the seller's details in it. */
export function filledInTitle(title: string, seller: SellerDetails, missing: string): string {
  return title.replace(PLACEHOLDER, (whole, name: string) =>
    FIELDS.has(name) ? (seller[name as keyof SellerDetails] ?? missing) : whole,
  );
}
