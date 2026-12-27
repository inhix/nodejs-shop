import 'server-only';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ConfigValidationError, getConfig } from '../config';
import { pictureSize } from './picture-size';
import type { PictureFormat, PictureSize } from './picture-size';

export type ShopPictureName = 'logo' | 'icon' | 'share';

export interface ShopPicture extends PictureSize {
  /** Its address without the origin; changes with the file, so browsers may keep it for good. */
  readonly path: string;
  readonly format: PictureFormat;
  readonly version: string;
  readonly content: Buffer;
}

export type ShopPictures = Partial<Record<ShopPictureName, ShopPicture>>;

interface Rule {
  readonly formats: readonly PictureFormat[];
  readonly maxBytes: number;
  /** What is wrong with the size, if anything. */
  readonly wrongSize: (size: PictureSize) => string | undefined;
}

const KILOBYTE = 1024;

const RULES: Record<ShopPictureName, Rule> = {
  logo: { formats: ['svg', 'png'], maxBytes: 200 * KILOBYTE, wrongSize: () => undefined },
  // 180 px is what a phone's home screen asks for; Google asks for a square.
  icon: {
    formats: ['png', 'svg'],
    maxBytes: 200 * KILOBYTE,
    wrongSize: ({ width, height }) => (width === height ? undefined : 'must be square'),
  },
  // Facebook shows a small thumbnail below 600 × 315; some messengers skip large files.
  share: {
    formats: ['jpg', 'png'],
    maxBytes: 600 * KILOBYTE,
    wrongSize: ({ width, height }) =>
      width >= 600 && height >= 315 ? undefined : 'must be at least 600 × 315 pixels',
  },
};

const MIN_PNG_ICON = 180;

/**
 * The shop's own pictures from a folder on its server (#666, ADR 0045). Every problem is found when
 * the shop starts, a mistyped file name too: a logo that silently does not show is found by a
 * customer. Folders, hidden files and `README.md` are left alone.
 */
export function readShopPictures(directory: string): ShopPictures {
  const issues: string[] = [];
  const pictures: ShopPictures = {};
  for (const file of filesIn(directory)) {
    const [, name, format] = /^(logo|icon|share)\.(svg|png|jpg)$/.exec(file) ?? [];
    const rule = RULES[name as ShopPictureName] as Rule | undefined;
    if (!rule?.formats.includes(format as PictureFormat)) {
      issues.push(`${file}: expected ${expectedNames()}`);
    } else if (pictures[name as ShopPictureName] !== undefined) {
      issues.push(`${file}: there is another ${String(name)}, keep one`);
    } else {
      const picture = readPicture(directory, file, format as PictureFormat, rule);
      if (typeof picture === 'string') issues.push(`${file}: ${picture}`);
      else pictures[name as ShopPictureName] = picture;
    }
  }
  if (issues.length > 0) {
    throw new ConfigValidationError(issues.map((issue) => `SHOP_FILES_DIR: ${issue}`));
  }
  return pictures;
}

function expectedNames(): string {
  return Object.entries(RULES)
    .flatMap(([name, { formats }]) => formats.map((format) => `${name}.${format}`))
    .join(', ');
}

function filesIn(directory: string): string[] {
  try {
    return readdirSync(/* turbopackIgnore: true */ directory, { withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map(({ name }) => name)
      .filter((name) => !name.startsWith('.') && name !== 'README.md')
      .toSorted();
  } catch {
    throw new ConfigValidationError(['SHOP_FILES_DIR: the folder cannot be read']);
  }
}

/** The picture, or what is wrong with it. */
function readPicture(
  directory: string,
  file: string,
  format: PictureFormat,
  { maxBytes, wrongSize }: Rule,
): ShopPicture | string {
  let content: Buffer;
  try {
    content = readFileSync(/* turbopackIgnore: true */ join(directory, file));
  } catch {
    return 'cannot be read';
  }
  if (content.length > maxBytes) return `must be at most ${String(maxBytes / KILOBYTE)} KB`;
  const size = pictureSize(content, format);
  if (size === undefined) {
    return format === 'svg'
      ? 'is not an SVG with a viewBox, or a width and height in pixels'
      : `is not a ${format.toUpperCase()} picture`;
  }
  const problem =
    file === 'icon.png' && size.width < MIN_PNG_ICON
      ? `must be at least ${String(MIN_PNG_ICON)} pixels wide`
      : wrongSize(size);
  if (problem !== undefined) return problem;
  const version = createHash('sha256').update(content).digest('hex').slice(0, 12);
  return { ...size, path: `/shop-files/${file}?v=${version}`, format, version, content };
}

let kept: ShopPictures | undefined;

/** The pictures, read once per server process; none without `SHOP_FILES_DIR`. */
export function shopPictures(): ShopPictures {
  const directory = getConfig().SHOP_FILES_DIR;
  kept ??= directory === undefined ? {} : readShopPictures(directory);
  return kept;
}
