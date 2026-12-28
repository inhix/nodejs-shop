import { PAGE_PLACEHOLDERS } from '@shop/contracts';
import { Fragment } from 'react';
import type { ReactNode } from 'react';

import { cn } from '../lib/utils.js';
import { parseRichText } from './markdown.js';
import type { RichBlock, RichInline } from './markdown.js';

/** How a formatted text looks; the admin's editor uses the same, so staff see what customers do. */
export const RICH_TEXT_CLASS =
  'leading-relaxed break-words [&>*+*]:mt-3 [&_:is(h2,h3,h4)]:font-semibold [&>:is(h2,h3,h4)+*]:mt-2 ' +
  '[&_h2]:text-2xl [&_h3]:text-xl [&_h4]:text-lg [&>*+:is(h2,h3,h4)]:mt-6 ' +
  '[&_:is(ul,ol)]:flex [&_:is(ul,ol)]:flex-col [&_:is(ul,ol)]:gap-1 [&_:is(ul,ol)]:pl-6 ' +
  '[&_ul]:list-disc [&_ol]:list-decimal [&_a]:underline [&_a]:underline-offset-4';

/** The page's levels of a text's headings and of its subheadings. */
type HeadingLevels = readonly [2 | 3, 2 | 3 | 4];

/** The seller's details a text names as `{{sellerName}}` (ADR 0053), and what stands for one that is not set. */
interface Details {
  readonly values: Readonly<Record<string, string | undefined>>;
  readonly missing: string;
}

interface Page {
  readonly headings: HeadingLevels;
  readonly imagesUrl: string;
  readonly details: Details | undefined;
}

interface RichTextProps {
  text: string;
  /** The level of the text's own headings, one below the heading they are under. */
  heading: 2 | 3;
  /** Where the shop's photos are served from, without a slash at the end. */
  imagesUrl: string;
  /** Fills in the seller's details; without it they stay as written. */
  details?: Details;
  className?: string;
}

/**
 * A category or product text (#636). Built from the parts `parseRichText` knows, never from HTML,
 * so nothing written in a text can run.
 */
export function RichText({ text, heading, imagesUrl, details, className }: RichTextProps) {
  const blocks = parseRichText(text);
  // A text with subheadings only: they come right below the page's heading, no level skipped.
  const top = blocks.some((block) => block.type === 'heading' && block.level === 1) ? 1 : 2;
  const headings = [heading, heading + 2 - top] as HeadingLevels;
  return (
    <div className={cn(RICH_TEXT_CLASS, className)}>
      {showBlocks(blocks, { headings, imagesUrl, details })}
    </div>
  );
}

function showBlocks(blocks: readonly RichBlock[], page: Page): ReactNode {
  return blocks.map((block, index) => {
    switch (block.type) {
      case 'heading': {
        const Heading = `h${String(page.headings[block.level - 1])}` as 'h2' | 'h3' | 'h4';
        return <Heading key={index}>{showInline(block.children, page)}</Heading>;
      }
      case 'list': {
        const items = block.items.map((item, at) => (
          <li key={at} className="list-item">
            {showItem(item, page)}
          </li>
        ));
        return block.start === undefined ? (
          <ul key={index}>{items}</ul>
        ) : (
          <ol key={index} start={block.start}>
            {items}
          </ol>
        );
      }
      case 'image':
        // Never enlarged. With its size known, the text below does not jump when it loads.
        return (
          <img
            key={index}
            src={`${page.imagesUrl}/${block.key}`}
            alt={block.alt}
            width={block.width}
            height={block.height}
            loading="lazy"
            decoding="async"
            className="block h-auto max-w-full"
          />
        );
      case 'paragraph':
        return <p key={index}>{showInline(block.children, page)}</p>;
    }
  });
}

/** An item's only paragraph, or its first one above a list inside it, needs no `p`. */
function showItem([first, ...rest]: readonly RichBlock[], page: Page): ReactNode {
  if (first === undefined) return null;
  return (
    <>
      {first.type === 'paragraph' ? showInline(first.children, page) : showBlocks([first], page)}
      {showBlocks(rest, page)}
    </>
  );
}

function showInline(children: readonly RichInline[], page: Page): ReactNode {
  return children.map((child, index) => {
    switch (child.type) {
      case 'text':
        return <Fragment key={index}>{filledIn(child.text, page.details)}</Fragment>;
      case 'break':
        return <br key={index} />;
      case 'strong':
        return <strong key={index}>{showInline(child.children, page)}</strong>;
      case 'em':
        return <em key={index}>{showInline(child.children, page)}</em>;
      case 'link':
        return (
          <a key={index} href={filledInAddress(child.href, page.details)}>
            {showInline(child.children, page)}
          </a>
        );
    }
  });
}

const DETAIL = new RegExp(`\\{\\{(${PAGE_PLACEHOLDERS.join('|')})\\}\\}`, 'g');

/** After the marks were read, so a value with stars in it formats nothing. */
function filledIn(text: string, details: Details | undefined): ReactNode {
  if (details === undefined) return text;
  // Between two pieces of text stands the name the pattern found.
  return text.split(DETAIL).map((piece, index) => {
    if (index % 2 === 0) return piece;
    const value = details.values[piece];
    return value === undefined ? (
      <mark key={index}>{details.missing}</mark>
    ) : (
      <Fragment key={index}>{value}</Fragment>
    );
  });
}

/** `mailto:{{sellerEmail}}`; the braces may be written as an address has them. */
function filledInAddress(href: string, details: Details | undefined): string {
  if (details === undefined) return href;
  return href
    .replaceAll('%7B', '{')
    .replaceAll('%7D', '}')
    .replace(DETAIL, (_whole, name: string) => details.values[name] ?? '');
}
