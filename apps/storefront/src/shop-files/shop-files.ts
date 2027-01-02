import 'server-only';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ConfigValidationError, getConfig } from '../config';
import { readLegalTexts } from '../legal/own-legal-texts';
import type { LegalTexts } from '../legal/own-legal-texts';
import { entriesIn } from './folder';
import { pictureSize } from './picture-size';
import type { PictureFormat, PictureSize } from './picture-size';

export type ShopPictureName = 'logo' | 'icon' | 'share' | 'email-logo';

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
  // Gmail and Outlook show no SVG (ADR 0062).
  'email-logo': { formats: ['png'], maxBytes: 200 * KILOBYTE, wrongSize: () => undefined },
};

const MIN_PNG_ICON = 180;

const LEGAL_FOLDER = 'legal';

export interface ShopFiles {
  readonly pictures: ShopPictures;
  /** Undefined without a `legal` folder: the general texts of this repository are shown. */
  readonly legalTexts: LegalTexts | undefined;
}

/**
 * The shop's own pictures and legal texts from a folder on its server (#666, ADR 0045). Every
 * problem is found when the shop starts, a mistyped name too: a logo or a contract that silently
 * does not show is found by a customer. Hidden files and `README.md` are left alone.
 */
export function readShopFiles(directory: string): ShopFiles {
  const issues: string[] = [];
  const { files, folders } = entriesIn(directory);
  const pictures = readPictures(directory, files, issues);
  const legalTexts = folders.includes(LEGAL_FOLDER)
    ? readLegalTexts(join(directory, LEGAL_FOLDER), issues)
    : undefined;
  for (const folder of folders.filter((name) => name !== LEGAL_FOLDER)) {
    issues.push(`${folder}/: the only folder expected here is ${LEGAL_FOLDER}/`);
  }
  if (issues.length > 0) {
    throw new ConfigValidationError(issues.map((issue) => `SHOP_FILES_DIR: ${issue}`));
  }
  return { pictures, legalTexts };
}

function readPictures(directory: string, files: readonly string[], issues: string[]): ShopPictures {
  const pictures: ShopPictures = {};
  for (const file of files) {
    const [, name, format] = /^(logo|icon|share|email-logo)\.(svg|png|jpg)$/.exec(file) ?? [];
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
  return pictures;
}

function expectedNames(): string {
  return Object.entries(RULES)
    .flatMap(([name, { formats }]) => formats.map((format) => `${name}.${format}`))
    .join(', ');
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

let kept: ShopFiles | undefined;

/** The shop's own files, read once per server process; none without `SHOP_FILES_DIR`. */
export function shopFiles(): ShopFiles {
  const directory = getConfig().SHOP_FILES_DIR;
  kept ??=
    directory === undefined ? { pictures: {}, legalTexts: undefined } : readShopFiles(directory);
  return kept;
}

export function shopPictures(): ShopPictures {
  return shopFiles().pictures;
}
