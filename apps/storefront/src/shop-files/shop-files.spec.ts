import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pictureSize } from './picture-size';
import { readShopFiles } from './shop-files';

const readShopPictures = (folder: string) => readShopFiles(folder).pictures;

/** The browser tests' made-up pictures. */
const EXAMPLES = join(import.meta.dirname, '../../../e2e/shop-files');
const example = (file: string) => readFileSync(join(EXAMPLES, file));

/** Enough of a PNG for its size to be read. */
function png(width: number, height: number): Buffer {
  const file = Buffer.from(example('icon.png'));
  file.writeUInt32BE(width, 16);
  file.writeUInt32BE(height, 20);
  return file;
}

/** A JPEG's start: an APP0 segment, then a frame of the given kind (0xc0 baseline, 0xc2 progressive). */
function jpg(width: number, height: number, frame = 0xc0): Buffer {
  const app0 = [0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46];
  const size = [height >> 8, height & 255, width >> 8, width & 255];
  return Buffer.from([0xff, 0xd8, ...app0, 0xff, frame, 0x00, 0x11, 0x08, ...size, 0x03]);
}

const svg = (attributes: string) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${attributes}/>`);

describe('pictureSize', () => {
  it('reads the size of each format', () => {
    expect(pictureSize(png(300, 200), 'png')).toEqual({ width: 300, height: 200 });
    expect(pictureSize(jpg(1200, 630), 'jpg')).toEqual({ width: 1200, height: 630 });
    expect(pictureSize(jpg(1200, 630, 0xc2), 'jpg')).toEqual({ width: 1200, height: 630 });
    expect(pictureSize(example('logo.svg'), 'svg')).toEqual({ width: 160, height: 40 });
    expect(pictureSize(svg('viewBox="0,0,12.5,5" width="99"'), 'svg')).toEqual({
      width: 12.5,
      height: 5,
    });
    expect(pictureSize(svg(`width='120px' height='30'`), 'svg')).toEqual({
      width: 120,
      height: 30,
    });
  });

  it('finds the drawing behind a declaration, comments and a DOCTYPE with entities', () => {
    const drawing = '<svg viewBox="0 0 8 4">';
    for (const before of [
      '\uFEFF<?xml version="1.0"?>\n',
      '<!-- one <svg viewBox="0 0 1 1"> --><!---->\n<!-- two -->',
      '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/svg11.dtd">\n',
      '<?xml version="1.0"?><!DOCTYPE svg [\n<!ENTITY ns "http://www.w3.org/2000/svg">\n]>\n',
    ]) {
      expect(pictureSize(Buffer.from(before + drawing), 'svg'), before).toEqual({
        width: 8,
        height: 4,
      });
    }
    expect(pictureSize(Buffer.from(`<!-- never closed ${drawing}`), 'svg')).toBeUndefined();
  });

  it.each([
    ['another format', png(1, 1), 'jpg'],
    ['a JPEG called PNG', jpg(1, 1), 'png'],
    ['a cut-off PNG', png(1, 1).subarray(0, 20), 'png'],
    ['a cut-off JPEG', jpg(1, 1).subarray(0, 12), 'jpg'],
    ['an empty file', Buffer.alloc(0), 'jpg'],
    ['a web page', Buffer.from('<html><svg viewBox="0 0 1 1"/></html>'), 'svg'],
    ['an SVG without a size', svg(''), 'svg'],
    ['an SVG sized in per cent', svg('width="100%" height="100%"'), 'svg'],
    ['an SVG of no height', svg('viewBox="0 0 10 0"'), 'svg'],
  ] as const)('refuses %s', (_, file, format) => {
    expect(pictureSize(file, format)).toBeUndefined();
  });
});

describe('readShopPictures (#666)', () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'shop-files-'));
  });
  afterEach(() => {
    rmSync(folder, { recursive: true });
  });
  const put = (file: string, content: Buffer) => {
    writeFileSync(join(folder, file), content);
  };

  it('reads the pictures there are, each at an address that changes with it', () => {
    put('README.md', Buffer.from('notes'));
    put('.DS_Store', Buffer.from('x'));
    expect(readShopPictures(folder)).toEqual({});

    put('logo.svg', example('logo.svg'));
    put('icon.png', png(192, 192));
    put('share.jpg', jpg(1200, 630));
    const first = readShopPictures(folder);
    expect(first).toMatchObject({
      logo: { width: 160, height: 40, format: 'svg' },
      icon: { width: 192, format: 'png' },
      share: { width: 1200, height: 630, format: 'jpg' },
    });
    expect(first.logo?.path).toMatch(/^\/shop-files\/logo\.svg\?v=[0-9a-f]{12}$/);

    put('logo.svg', svg('viewBox="0 0 1 1"'));
    const second = readShopPictures(folder);
    expect(second.logo?.path).not.toBe(first.logo?.path);
    expect(second.icon?.path).toBe(first.icon?.path);
  });

  it('names every problem at once', () => {
    put('Logo.png', png(10, 10));
    put('logo.jpg', jpg(10, 10));
    put('icon.png', png(200, 100));
    put('share.png', png(300, 200));
    const read = () => readShopPictures(folder);
    expect(read).toThrow(/Logo\.png: expected logo\.svg, logo\.png, icon/);
    expect(read).toThrow(/logo\.jpg: expected/);
    expect(read).toThrow('icon.png: must be square');
    expect(read).toThrow('share.png: must be at least 600 × 315 pixels');
  });

  it('refuses two of a kind, a small PNG icon, a large file and a wrong format', () => {
    put('logo.png', png(10, 10));
    put('logo.svg', svg('viewBox="0 0 1 1"'));
    put('icon.png', png(64, 64));
    put('share.jpg', Buffer.concat([jpg(1200, 630), Buffer.alloc(600 * 1024)]));
    const read = () => readShopPictures(folder);
    expect(read).toThrow('logo.svg: there is another logo, keep one');
    expect(read).toThrow('icon.png: must be at least 180 pixels wide');
    expect(read).toThrow('share.jpg: must be at most 600 KB');
    put('share.jpg', png(1200, 630));
    expect(read).toThrow('share.jpg: is not a JPG picture');
  });

  it('refuses a folder that is not there', () => {
    expect(() => readShopPictures(join(folder, 'none'))).toThrow('a folder cannot be read');
  });
});

describe('the legal texts of the shop’s folder (#666)', () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'shop-legal-'));
    cpSync(join(EXAMPLES, 'legal'), join(folder, 'legal'), { recursive: true });
  });
  afterEach(() => {
    rmSync(folder, { recursive: true });
  });
  const put = (file: string, content: string | Buffer) => {
    writeFileSync(join(folder, 'legal', file), content);
  };
  const read = () => readShopFiles(folder);

  it('are read for every page and language; without the folder there are none', () => {
    put('uk/offer.md', '\uFEFF\n# Договір\r\n\r\n{{sellerName}}, <https://shop.example>, 2 < 3\n');
    put('uk/.DS_Store', 'x');
    const texts = read().legalTexts;
    expect(texts?.size).toBe(10);
    expect(texts?.get('uk/offer')).toMatch(/^# Договір/);
    rmSync(join(folder, 'legal'), { recursive: true });
    expect(read().legalTexts).toBeUndefined();
  });

  it('are refused when a page or the Ukrainian ones are missing', () => {
    rmSync(join(folder, 'legal/en/returns.md'));
    expect(read).toThrow('legal/en/returns.md: is missing');
    rmSync(join(folder, 'legal/uk'), { recursive: true });
    expect(read).toThrow('legal/uk/offer.md: is missing');
  });

  it('may do without a translation: its pages then show the Ukrainian ones (#729)', async () => {
    rmSync(join(folder, 'legal/en'), { recursive: true });
    expect(read().legalTexts?.size).toBe(5);
    vi.stubEnv('API_URL', 'http://api.test');
    vi.stubEnv('STOREFRONT_URL', 'https://shop.example.com');
    vi.stubEnv('ASSETS_BASE_URL', 'https://media.example.com/shop-media');
    vi.stubEnv('SHOP_FILES_DIR', folder);
    vi.resetModules();
    const { loadLegalText } = await import('../legal/load-legal');
    const ukrainian = await loadLegalText('offer', 'uk');
    expect(ukrainian).toMatchObject({ language: 'uk', languages: ['uk'] });
    expect(ukrainian.text.title).toBe('Договір прикладу');
    expect(await loadLegalText('offer', 'ru')).toEqual(ukrainian);
    vi.unstubAllEnvs();
  });

  it('are refused under a mistyped name, instead of showing the general ones', () => {
    put('uk/oferta.md', '# x');
    put('offer.md', '# x');
    mkdirSync(join(folder, 'legal/ua'));
    mkdirSync(join(folder, 'docs'));
    expect(read).toThrow('legal/uk/oferta.md: expected offer.md');
    expect(read).toThrow('legal/offer.md: expected only the folders uk, en, ru');
    expect(read).toThrow('legal/ua: expected only the folders uk, en, ru');
    expect(read).toThrow('docs/: the only folder expected here is legal/');
  });

  it.each([
    [
      'a mistyped placeholder',
      '# Т\n{{selerName}}',
      'unknown {{selerName}}, expected one of sellerN',
    ],
    ['a placeholder with spaces', '# Т\n{{ sellerName }}', 'not "{{ sellerName }}"'],
    ['a placeholder left open', '# Т\n{{sellerName}', 'a placeholder is written as'],
    ['a placeholder of other letters', '# Т\n{{продавець}}', 'a placeholder is written as'],
    ['HTML', '# Т\n\nТекст <b>жирний</b>', 'contains HTML, "<b>"'],
    ['a table', '# Т\n\n| а | б |\n|---|---|\n| 1 | 2 |', 'contains a table, "| а | б |'],
    ['a quote', '# Т\n\n> Цитата', 'contains a quote'],
    ['a line across', '# Т\n\nа\n\n---\n\nб', 'contains a dividing line'],
    ['another kind of heading', '# Т\n\nРозділ\n---', 'contains a heading with a line under it'],
    ['an image', '# Т\n\n![а](https://shop.example/a.png)', 'contains an image'],
    ['struck out text in a list', '# Т\n\n- ~~а~~', 'contains struck out text'],
    ['no heading', 'Договір', 'must start with a heading'],
    ['an empty file', '', 'must start with a heading'],
  ])('are refused with %s', (_, text, problem) => {
    put('uk/offer.md', text);
    expect(read).toThrow('legal/uk/offer.md: ');
    expect(read).toThrow(problem);
  });

  it('are refused in a Windows encoding', () => {
    // "# Дог" in windows-1251.
    put('uk/offer.md', Buffer.from([0x23, 0x20, 0xc4, 0xee, 0xe3]));
    expect(read).toThrow('legal/uk/offer.md: cannot be read as UTF-8 text');
  });
});

describe('GET /shop-files/{file}', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('API_URL', 'http://127.0.0.1:3000');
    vi.stubEnv('ASSETS_BASE_URL', 'http://127.0.0.1:8333/shop-media');
    vi.stubEnv('STOREFRONT_URL', 'https://shop.example.com');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const get = async (path: string) => {
    const { GET } = await import('../app/shop-files/[file]/route');
    const file = path.split('?')[0]?.split('/').at(-1) ?? '';
    return GET(new Request(`https://shop.example.com${path}`), {
      params: Promise.resolve({ file }),
    });
  };

  it('answers with the picture, kept for good only under its present address', async () => {
    vi.stubEnv('SHOP_FILES_DIR', EXAMPLES);
    const { shopPictures } = await import('./shop-files');
    const path = shopPictures().logo?.path ?? '';
    const current = await get(path);
    expect(current.headers.get('content-type')).toBe('image/svg+xml');
    expect(current.headers.get('cache-control')).toContain('immutable');
    expect(Buffer.from(await current.arrayBuffer())).toEqual(example('logo.svg'));

    const earlier = await get('/shop-files/logo.svg?v=0');
    expect(earlier.status).toBe(200);
    expect(earlier.headers.get('cache-control')).toBe('public, max-age=300');
  });

  it('has nothing else, and nothing at all without a folder', async () => {
    vi.stubEnv('SHOP_FILES_DIR', EXAMPLES);
    for (const path of ['logo.png', 'README.md', '..%2Fpackage.json', '']) {
      expect((await get(`/shop-files/${path}`)).status).toBe(404);
    }
    vi.resetModules();
    vi.stubEnv('SHOP_FILES_DIR', '');
    expect((await get('/shop-files/logo.svg')).status).toBe(404);
  });
});
