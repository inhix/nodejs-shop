import type { Locale } from '@shop/contracts';

import { escapeHtml } from './format.js';
import type { RenderedEmail } from './format.js';

/** What surrounds every email to a customer (ADR 0062). Everything in it is plain text. */
export interface EmailFrame {
  readonly shopName: string;
  readonly shopUrl: string;
  /** `null`: the shop's name is shown as text. */
  readonly logo: { readonly url: string; readonly width: number; readonly height: number } | null;
  readonly contacts: {
    /** E.164, or as the storefront's settings write it. */
    readonly phone: string | null;
    readonly email: string;
    readonly hours: string | null;
  };
}

/** The shop's theme (`packages/ui/src/styles.css`, ADR 0030), and its dark counterpart. */
const LIGHT = {
  page: '#f7f3ec',
  card: '#ffffff',
  text: '#1f1b16',
  muted: '#5e564c',
  line: '#e4e2de',
  link: '#a8352a',
};
const DARK: typeof LIGHT = {
  page: '#171411',
  card: '#221e1a',
  text: '#f3efe8',
  muted: '#b8afa3',
  line: '#4a433b',
  link: '#eda79d',
};
/** White text on brick red is readable in both. */
const BUTTON = '#a8352a';

const SANS = 'Arial, Helvetica, sans-serif';
const SERIF = "Georgia, 'Times New Roman', serif";

const WIDTH = 600;
const LOGO_MAX = { width: 240, height: 48 };

const TEXT_STYLE = `margin: 0 0 16px; font-family: ${SANS}; font-size: 16px; line-height: 24px;`;

/** The dark colours, `start` before each selector: Outlook on the web marks the page itself. */
function darkRules(start: string): string {
  return [
    `${start}.e-page { background-color: ${DARK.page} !important; }`,
    `${start}.e-card { background-color: ${DARK.card} !important; }`,
    `${start}.e-text { color: ${DARK.text} !important; }`,
    `${start}.e-muted { color: ${DARK.muted} !important; }`,
    `${start}.e-link { color: ${DARK.link} !important; }`,
    `${start}.e-line { border-color: ${DARK.line} !important; }`,
  ].join('\n');
}

/**
 * Only what a style attribute cannot say. Mail programs that drop it show the light design, one
 * column wide, which is complete without it.
 */
const STYLES = `:root { color-scheme: light dark; supported-color-schemes: light dark; }
@media (max-width: 480px) { .e-pad { padding-left: 20px !important; padding-right: 20px !important; } }
@media (prefers-color-scheme: dark) {
${darkRules('')}
}
${darkRules('[data-ogsc] ')}`;

/** A paragraph; its line breaks stay, e.g. in a customer's note. */
export function paragraph(text: string): string {
  return `<p class="e-text" style="${TEXT_STYLE} color: ${LIGHT.text};">${lines(text)}</p>`;
}

/** The one line to see first, e.g. a product's name. */
export function strongParagraph(text: string): string {
  return `<p class="e-text" style="${TEXT_STYLE} font-weight: bold; color: ${LIGHT.text};">${lines(text)}</p>`;
}

/** What matters less: how long a link works, what to do when it was not you. */
export function smallPrint(text: string, link?: { url: string; label: string }): string {
  const more = link === undefined ? '' : ` ${textLink(link.url, link.label)}`;
  return `<p class="e-muted" style="margin: 0 0 12px; font-family: ${SANS}; font-size: 14px; line-height: 21px; color: ${LIGHT.muted};">${lines(text)}${more}</p>`;
}

export function textLink(url: string, label: string): string {
  return `<a class="e-link" href="${escapeHtml(url)}" style="color: ${LIGHT.link}; text-decoration: underline;">${escapeHtml(label)}</a>`;
}

/**
 * The one thing to do. A table cell carries the colour: Outlook on Windows ignores a link's own
 * padding and would show a bare link, so the cell has Outlook's own.
 */
export function button(url: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin: 8px 0 24px;"><tr><td bgcolor="${BUTTON}" style="background-color: ${BUTTON}; mso-padding-alt: 14px 28px;"><a href="${escapeHtml(url)}" style="display: inline-block; padding: 14px 28px; font-family: ${SANS}; font-size: 16px; line-height: 20px; font-weight: bold; color: #ffffff; text-decoration: none;">${escapeHtml(label)}</a></td></tr></table>`;
}

export interface EmailRow {
  readonly label: string;
  /** On the right, e.g. an amount. */
  readonly value?: string;
  /** The sum at the end. */
  readonly strong?: boolean;
  /** A square photo on the left. The label beside it names it, so it has no text of its own. */
  readonly photo?: string | undefined;
}

/** Shown size of a photo in a row; its file is larger, for sharp screens. */
const PHOTO = 64;

/** Labels on the left, amounts on the right, a line under each; `last`: a gap follows. */
export function rows(items: readonly EmailRow[], last = true): string {
  // The names stay in line when only some have a photo.
  const withPhotos = items.some(({ photo }) => photo !== undefined);
  const cells = items.map(({ label, value, strong = false, photo }) => {
    const weight = strong ? 'bold' : 'normal';
    const picture =
      photo === undefined
        ? '&nbsp;'
        : `<img src="${escapeHtml(photo)}" alt="" width="${String(PHOTO)}" height="${String(PHOTO)}" style="display: block; border: 0;">`;
    const cell = [
      ...(withPhotos
        ? [
            `<td class="e-line" width="${String(PHOTO + 16)}" style="${cellStyle('normal')}">${picture}</td>`,
          ]
        : []),
      `<td class="e-text e-line" style="${cellStyle(weight)}">${escapeHtml(label)}</td>`,
      ...(value === undefined
        ? []
        : [
            `<td class="e-text e-line" align="right" style="${cellStyle(weight)} padding-left: 12px; white-space: nowrap;">${escapeHtml(value)}</td>`,
          ]),
    ];
    return `<tr>\n${cell.join('\n')}\n</tr>`;
  });
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 0 0 ${last ? '24px' : '0'}; border-collapse: collapse;">
${cells.join('\n')}
</table>`;
}

function cellStyle(weight: 'bold' | 'normal'): string {
  return `padding: 10px 0; border-bottom: 1px solid ${LIGHT.line}; font-family: ${SANS}; font-size: 15px; line-height: 21px; font-weight: ${weight}; color: ${LIGHT.text}; vertical-align: top;`;
}

/** Escaped, with its line breaks. */
function lines(text: string): string {
  return escapeHtml(text).replaceAll(/\r?\n/g, '<br>');
}

export interface CustomerEmail {
  readonly subject: string;
  /** The whole email as plain text, line by line, without the footer. */
  readonly text: readonly string[];
  /** The same as HTML, from the functions above. */
  readonly html: readonly string[];
}

/**
 * An email to a customer in the shop's design (ADR 0062): tables and inline styles, because
 * Outlook on Windows lays emails out like Word and Gmail drops most of a style sheet.
 */
export function customerEmail(
  frame: EmailFrame,
  locale: Locale,
  { subject, text, html }: CustomerEmail,
): RenderedEmail {
  return {
    subject,
    text: [...text, '', ...footerText(frame)].join('\n'),
    html: `<!DOCTYPE html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(subject)}</title>
<style>
${STYLES}
</style>
</head>
<body class="e-page" style="margin: 0; padding: 0; background-color: ${LIGHT.page};">
<table role="presentation" class="e-page" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${LIGHT.page}" style="background-color: ${LIGHT.page};">
<tr><td align="center" style="padding: 24px 8px;">
<!--[if mso]><table role="presentation" width="${String(WIDTH)}" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" class="e-card" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${LIGHT.card}" style="max-width: ${String(WIDTH)}px; background-color: ${LIGHT.card};">
${header(frame)}
<tr><td class="e-pad" align="left" style="padding: 32px 40px 16px;">
<h1 class="e-text" style="margin: 0 0 20px; font-family: ${SERIF}; font-size: 24px; line-height: 32px; font-weight: bold; color: ${LIGHT.text};">${escapeHtml(subject)}</h1>
${html.join('\n')}
</td></tr>
${footer(frame)}
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>`,
  };
}

/**
 * The logo, or the name. The logo keeps its white ground in dark mode: most are drawn for one, and
 * dark letters on a dark ground would be gone.
 */
function header({ logo, shopName, shopUrl }: EmailFrame): string {
  const url = escapeHtml(shopUrl);
  const name = escapeHtml(shopName);
  if (logo === null) {
    return `<tr><td class="e-pad e-line" align="left" style="padding: 24px 40px; border-bottom: 1px solid ${LIGHT.line};"><a class="e-text" href="${url}" style="font-family: ${SERIF}; font-size: 22px; line-height: 28px; font-weight: bold; color: ${LIGHT.text}; text-decoration: none;">${name}</a></td></tr>`;
  }
  const scale = Math.min(1, LOGO_MAX.width / logo.width, LOGO_MAX.height / logo.height);
  const width = Math.max(1, Math.round(logo.width * scale));
  const height = Math.max(1, Math.round(logo.height * scale));
  return `<tr><td class="e-pad e-line" align="left" bgcolor="#ffffff" style="padding: 24px 40px; background-color: #ffffff; border-bottom: 1px solid ${LIGHT.line};"><a href="${url}" style="text-decoration: none;"><img src="${escapeHtml(logo.url)}" alt="${name}" width="${String(width)}" height="${String(height)}" style="display: block; border: 0; width: ${String(width)}px; height: ${String(height)}px; font-family: ${SERIF}; font-size: 22px; font-weight: bold; color: ${LIGHT.text};"></a></td></tr>`;
}

function footer({ shopName, shopUrl, contacts }: EmailFrame): string {
  const phone =
    contacts.phone === null
      ? []
      : [textLink(`tel:${contacts.phone.replaceAll(/[^+\d]/g, '')}`, shownPhone(contacts.phone))];
  const entries = [
    textLink(shopUrl, shopName),
    ...phone,
    textLink(`mailto:${contacts.email}`, contacts.email),
    ...(contacts.hours === null ? [] : [lines(contacts.hours)]),
  ];
  return `<tr><td class="e-pad e-muted e-line" align="left" style="padding: 20px 40px 28px; border-top: 1px solid ${LIGHT.line}; font-family: ${SANS}; font-size: 14px; line-height: 24px; color: ${LIGHT.muted};">${entries.join('<br>\n')}</td></tr>`;
}

function footerText({ shopName, shopUrl, contacts }: EmailFrame): string[] {
  return [
    shopName,
    shopUrl,
    ...(contacts.phone === null ? [] : [shownPhone(contacts.phone)]),
    contacts.email,
    ...(contacts.hours === null ? [] : [contacts.hours]),
  ];
}

/** `+380441234567` as it is read: "+380 44 123 45 67"; any other number as it is. */
export function shownPhone(phone: string): string {
  const [, ...parts] = /^(\+380)(\d{2})(\d{3})(\d{2})(\d{2})$/.exec(phone) ?? [phone];
  return parts.length === 0 ? phone : parts.join(' ');
}
