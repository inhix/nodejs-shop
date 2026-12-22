import { Marked } from 'marked';

/** The legal and info pages (#340): their paths and the Markdown file each one reads. */
export const LEGAL_PAGES = ['offer', 'privacy', 'delivery-payment', 'returns', 'contacts'] as const;
export type LegalPage = (typeof LEGAL_PAGES)[number];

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

const FIELDS: ReadonlySet<string> = new Set<keyof SellerDetails>([
  'sellerName',
  'sellerTaxId',
  'sellerAddress',
  'sellerPhone',
  'sellerEmail',
  'sellerHours',
  'shopUrl',
]);

/** The `{{name}}` placeholders a text uses that are not seller details (a typo in a text). */
export function unknownPlaceholders(source: string): string[] {
  return [...source.matchAll(PLACEHOLDER)]
    .map((match) => match[1] ?? '')
    .filter((name) => !FIELDS.has(name));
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
