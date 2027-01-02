import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import {
  emailPhotoKey,
  makeEmailPhoto,
  makePhotoSizes,
  originalKeysOf,
  photoSizeKey,
  UnreadablePhotoError,
} from './photo-sizes.js';

const ORIGINAL =
  'products/01890a5d-ac96-774b-bcce-b302099a8057/01890a5d-ac96-774b-bcce-b302099a8058.jpg';

function photo(width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: { r: 230, g: 20, b: 60 } } });
}

async function shapes(original: Uint8Array, large = false) {
  const sizes = await makePhotoSizes(original, large);
  return Promise.all(
    sizes.map(async ({ width, content }) => {
      const made = await sharp(content).metadata();
      return { width, format: made.format, made: [made.width, made.height] };
    }),
  );
}

describe('photo size keys', () => {
  it('stand beside the original and lead back to it', () => {
    const key = photoSizeKey(ORIGINAL, 400);
    expect(key).toBe(ORIGINAL.replace('.jpg', '-400.webp'));
    expect(originalKeysOf(key)).toContain(ORIGINAL);
  });

  it('the one for emails does too', () => {
    const key = emailPhotoKey(ORIGINAL);
    expect(key).toBe(ORIGINAL.replace('.jpg', '-email.jpg'));
    expect(originalKeysOf(key)).toContain(ORIGINAL);
  });

  it('no original has a key like that, though its ID may end in digits only', () => {
    const digits = ORIGINAL.replace('b302099a8058.jpg', '030209908058.webp');
    expect(originalKeysOf(digits)).toEqual([]);
    expect(originalKeysOf(ORIGINAL)).toEqual([]);
  });
});

describe('makePhotoSizes', () => {
  it('makes four WebP copies in proportion, each filling a square of its size (#686 B5)', async () => {
    expect(await shapes(await photo(3000, 2000).jpeg().toBuffer())).toEqual([
      { width: 160, format: 'webp', made: [240, 160] },
      { width: 400, format: 'webp', made: [600, 400] },
      { width: 800, format: 'webp', made: [1200, 800] },
      { width: 1200, format: 'webp', made: [1800, 1200] },
    ]);
    const upright = await shapes(await photo(2000, 3000).jpeg().toBuffer());
    expect(upright.map(({ made }) => made[0])).toEqual([160, 400, 800, 1200]);
  });

  it('never enlarges: the last copy of a small photo has its own size', async () => {
    const widths = async (width: number) =>
      (await shapes(await photo(width, 2000).png().toBuffer())).map((size) => size.made[0]);
    expect(await widths(500)).toEqual([160, 400, 500]);
    expect(await widths(400)).toEqual([160, 400]);
    expect(await widths(90)).toEqual([90]);
    const lying = await shapes(await photo(2000, 500).png().toBuffer());
    expect(lying.map((size) => size.made[1])).toEqual([160, 400, 500]);
  });

  it('adds a large copy when asked, as big as the photo allows (#715)', async () => {
    const last = async (width: number, height: number) =>
      (await shapes(await photo(width, height).jpeg().toBuffer(), true)).slice(3);
    expect(await last(3000, 4000)).toEqual([
      { width: 1200, format: 'webp', made: [1200, 1600] },
      { width: 2400, format: 'webp', made: [2400, 3200] },
    ]);
    expect((await last(1800, 2400)).map(({ width }) => width)).toEqual([1200, 1800]);
    expect((await last(1200, 1600)).map(({ width }) => width)).toEqual([1200]);
  });

  it('makes the last copy of a very long photo narrower: WebP ends at 16383 px', async () => {
    const sizes = await shapes(await photo(2500, 18_000).jpeg().toBuffer(), true);
    expect(sizes.map(({ width }) => width)).toEqual([160, 400, 800, 1200, 2275]);
    expect(sizes.at(-1)?.made).toEqual([2275, 16_380]);
  });

  it('opens the photo of a 50 MP phone', async () => {
    const original = await photo(8160, 6144).jpeg().toBuffer();
    expect((await shapes(original, true)).map(({ width }) => width)).toEqual([
      160, 400, 800, 1200, 2400,
    ]);
  });

  it('turns a photo the way it is shown', async () => {
    const lying = await photo(900, 600).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    expect((await shapes(lying)).at(-1)?.made).toEqual([600, 900]);
  });

  it('keeps the colour profile and drops what else is hidden in the file (#601)', async () => {
    const original = await photo(900, 600)
      .withIccProfile('p3')
      .withExif({ IFD0: { Make: 'Phone' }, IFD3: { GPSLatitudeRef: 'N' } })
      .jpeg()
      .toBuffer();
    const before = await sharp(original).metadata();
    expect(before.exif).toBeDefined();
    for (const { content } of await makePhotoSizes(original)) {
      const after = await sharp(content).metadata();
      expect(after.icc?.equals(before.icc ?? Buffer.alloc(0))).toBe(true);
      expect(after.exif).toBeUndefined();
      expect(after.xmp).toBeUndefined();
    }
  });

  it('refuses a damaged file, one that is no photo, and one too big to open', async () => {
    const whole = await photo(900, 600).jpeg().toBuffer();
    const huge = await photo(7200, 7200).png().toBuffer();
    for (const file of [whole.subarray(0, 1000), Buffer.from('not a photo'), huge]) {
      await expect(makePhotoSizes(file)).rejects.toThrow(UnreadablePhotoError);
    }
  });
});

describe('makeEmailPhoto (ADR 0062)', () => {
  it('makes a small square JPEG, also of a photo smaller than that', async () => {
    for (const [width, height] of [
      [3000, 2000],
      [90, 300],
    ] as const) {
      const sizes = await makePhotoSizes(await photo(width, height).jpeg().toBuffer());
      const made = await makeEmailPhoto(sizes);
      const { format, width: w, height: h } = await sharp(made).metadata();
      expect([format, w, h]).toEqual(['jpeg', 160, 160]);
      expect(made.byteLength).toBeLessThan(20_000);
    }
  });

  it('puts a transparent photo on white', async () => {
    const clear = { r: 0, g: 0, b: 0, alpha: 0 };
    const original = await sharp({
      create: { width: 500, height: 500, channels: 4, background: clear },
    })
      .png()
      .toBuffer();
    const made = await makeEmailPhoto(await makePhotoSizes(original));
    const { channels } = await sharp(made).stats();
    expect(channels.map(({ min }) => min)).toEqual([255, 255, 255]);
  });
});
