export interface PictureSize {
  readonly width: number;
  readonly height: number;
}

export type PictureFormat = 'svg' | 'png' | 'jpg';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The size in a picture's own header; undefined when the file is not of that format (#666). */
export function pictureSize(file: Buffer, format: PictureFormat): PictureSize | undefined {
  const size = { svg: svgSize, png: pngSize, jpg: jpgSize }[format](file);
  return size !== undefined && size.width > 0 && size.height > 0 ? size : undefined;
}

function pngSize(file: Buffer): PictureSize | undefined {
  // The IHDR chunk always comes first: its length, its name, then width and height.
  if (file.length < 24 || !file.subarray(0, 8).equals(PNG_SIGNATURE)) return undefined;
  return { width: file.readUInt32BE(16), height: file.readUInt32BE(20) };
}

function jpgSize(file: Buffer): PictureSize | undefined {
  if (file.length < 4 || file.readUInt16BE(0) !== 0xffd8) return undefined;
  let at = 2;
  while (at + 9 <= file.length && file[at] === 0xff) {
    const marker = file.readUInt8(at + 1);
    // Start of frame, whichever kind; C4, C8 and CC in that range are other things.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: file.readUInt16BE(at + 5), width: file.readUInt16BE(at + 7) };
    }
    at += 2 + file.readUInt16BE(at + 2);
  }
  return undefined;
}

/** What may stand before the drawing, and how each ends: a declaration, comments, a DOCTYPE. */
const BEFORE_SVG = [
  { start: /^<\?/, end: '?>' },
  { start: /^<!--/, end: '-->' },
  // Illustrator lists entities in brackets.
  { start: /^<!DOCTYPE[^>[]*\[/i, end: ']>' },
  { start: /^<!DOCTYPE/i, end: '>' },
];

/** The opening `<svg …>`; undefined when the file starts with anything else. */
function svgRoot(file: Buffer): string | undefined {
  let rest = file
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart();
  for (;;) {
    const skipped = BEFORE_SVG.find(({ start }) => start.test(rest));
    if (skipped === undefined) return /^<svg\b[^>]*>/i.exec(rest)?.[0];
    const end = rest.indexOf(skipped.end);
    if (end === -1) return undefined;
    rest = rest.slice(end + skipped.end.length).trimStart();
  }
}

/** From `viewBox`, else from `width` and `height` in pixels: browsers need one to draw to scale. */
function svgSize(file: Buffer): PictureSize | undefined {
  const root = svgRoot(file);
  if (root === undefined) return undefined;
  const attribute = (name: string) =>
    new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(root)?.[1]?.trim();
  const box = attribute('viewBox')
    ?.split(/[\s,]+/)
    .map(Number);
  const [width, height] =
    box?.length === 4
      ? box.slice(2)
      : ['width', 'height'].map((name) =>
          Number(/^([\d.]+)(?:px)?$/.exec(attribute(name) ?? '')?.[1]),
        );
  if (width === undefined || height === undefined) return undefined;
  return Number.isFinite(width) && Number.isFinite(height) ? { width, height } : undefined;
}
