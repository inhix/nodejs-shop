/**
 * Images inside category and product texts (#636). A text names an uploaded file, as
 * `![Опис](texts/{id}-1200x800.jpg)`: only files staff uploaded here can be shown, and the name
 * tells a page the image's size before it loads.
 */

/** Wider than the text on any page (ADR 0044); the admin makes larger images smaller. */
export const MAX_TEXT_IMAGE_WIDTH = 1200;
/** An image taller than several screens is not part of a text. */
export const MAX_TEXT_IMAGE_HEIGHT = 5000;
/** 1 MiB. A photo of that width is usually a few hundred kilobytes. */
export const MAX_TEXT_IMAGE_BYTES = 1024 * 1024;
export const MAX_TEXT_IMAGES = 10;

/** For JavaScript and for Postgres. No group: Postgres would return it instead of the key. */
export const TEXT_IMAGE_KEY_PATTERN =
  'texts/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-[0-9]{1,4}x[0-9]{1,4}[.](?:jpg|png|webp)';

/** Its description, in which `\]` is a bracket, and its key. */
const TEXT_IMAGE_PATTERN = `!\\[((?:\\\\.|[^\\]\\\\])*)\\]\\((${TEXT_IMAGE_KEY_PATTERN})\\)`;

const WHOLE_KEY = new RegExp(`^${TEXT_IMAGE_KEY_PATTERN}$`);
const AT_START = new RegExp(`^${TEXT_IMAGE_PATTERN}`);

/** The size in an image's key; undefined when this is not the key of an image in a text. */
export function textImageSize(key: string): { width: number; height: number } | undefined {
  if (!WHOLE_KEY.test(key)) return undefined;
  const [, width, height] = /-(\d+)x(\d+)\.[a-z]+$/.exec(key) ?? [];
  return { width: Number(width), height: Number(height) };
}

/** Whether this Markdown starts with one of our images. */
export function startsWithTextImage(markdown: string): boolean {
  return AT_START.test(markdown);
}

/** The images of a text, in order, each as often as it is shown. */
export function textImages(text: string): { markdown: string; alt: string; key: string }[] {
  return [...text.matchAll(new RegExp(TEXT_IMAGE_PATTERN, 'g'))].map(
    ([markdown, alt = '', key = '']) => ({ markdown, alt, key }),
  );
}
