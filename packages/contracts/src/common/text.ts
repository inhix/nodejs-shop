import { z } from 'zod';

/**
 * Control characters (NUL, escapes) and invisible formatting characters (zero-width space,
 * right-to-left override). They have no place in a name or a title, and shown to staff in the
 * admin, in emails or on receipts they can hide or reorder text (#128).
 */
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;

/**
 * The same for multi-line text, which keeps line breaks and tabs, and the zero-width joiner and
 * non-joiner that emoji and some scripts need.
 */
const CONTROL_OR_FORMAT_IN_LONG_TEXT = /(?![\t\n\r‌‍])[\p{Cc}\p{Cf}]/u;

/** Typed or pasted text without the invisible characters `longTextSchema` refuses. */
export function withoutInvisible(text: string): string {
  return text.replace(new RegExp(CONTROL_OR_FORMAT_IN_LONG_TEXT, 'gu'), '');
}

const MESSAGE = 'Must not contain control characters or invisible formatting characters.';

/** One line of visible text: a name, a title. */
export function lineTextSchema(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((text) => !CONTROL_OR_FORMAT.test(text), MESSAGE);
}

/** Text that may run over several lines: a description. */
export function longTextSchema(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((text) => !CONTROL_OR_FORMAT_IN_LONG_TEXT.test(text), MESSAGE);
}

/**
 * A link the API builds (an image, an upload form): http or https only, so a response can never
 * carry `javascript:` or `data:` to a page that renders it (#128).
 */
export const httpUrlSchema = z.url({ protocol: /^https?$/ });
