import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/*
 * The theme's colours must stay readable (WCAG 2.1 AA): 4.5:1 for text (1.4.3) and 3:1 for the
 * outlines that show a form field or the keyboard focus (1.4.11). axe checks real pages in e2e;
 * this test catches a token change before any page is built.
 */

const css = readFileSync(new URL('styles.css', import.meta.url), 'utf8');

/** The `--name: #rrggbb` values in the `:root` block of styles.css. */
function rootColours(source: string): Map<string, string> {
  const root = /:root\s*\{([^}]*)\}/.exec(source)?.[1];
  if (root === undefined) {
    throw new Error('styles.css has no :root block');
  }
  const colours = new Map<string, string>();
  for (const { groups } of root.matchAll(/--(?<name>[\w-]+):\s*(?<value>#[0-9a-f]{6})\s*;/gi)) {
    if (groups?.name !== undefined && groups.value !== undefined) {
      colours.set(groups.name, groups.value.toLowerCase());
    }
  }
  return colours;
}

/** WCAG 2.1 relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const linear = (start: number) => {
    const channel = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.039_28 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
}

function contrast(first: string, second: string): number {
  const [a, b] = [luminance(first), luminance(second)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const colours = rootColours(css);

function colour(name: string): string {
  const value = colours.get(name);
  if (value === undefined) {
    throw new Error(`--${name} is not a #rrggbb colour in :root`);
  }
  return value;
}

/** [text, background] pairs the components and pages use. */
const TEXT_PAIRS: readonly (readonly [string, string])[] = [
  ['foreground', 'background'],
  ['card-foreground', 'card'],
  ['popover-foreground', 'popover'],
  ['primary-foreground', 'primary'],
  ['secondary-foreground', 'secondary'],
  ['accent-foreground', 'accent'],
  ['muted-foreground', 'muted'],
  ['muted-foreground', 'background'],
  ['foreground', 'muted'],
  ['primary', 'background'],
  ['primary', 'secondary'],
  ['label', 'background'],
  ['destructive', 'background'],
];

/** [outline, background] pairs: field borders and the focus ring. */
const OUTLINE_PAIRS: readonly (readonly [string, string])[] = [
  ['input', 'background'],
  ['ring', 'background'],
];

describe('theme colour contrast', () => {
  it.each(TEXT_PAIRS)('--%s on --%s is at least 4.5:1', (text, background) => {
    expect(contrast(colour(text), colour(background))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(OUTLINE_PAIRS)('--%s on --%s is at least 3:1', (outline, background) => {
    expect(contrast(colour(outline), colour(background))).toBeGreaterThanOrEqual(3);
  });

  it('computes the WCAG ratio (black on white is 21:1)', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#ffffff', '#ffffff')).toBe(1);
  });

  it('keeps errors apart from the brand red', () => {
    expect(colour('destructive')).not.toBe(colour('primary'));
  });
});
