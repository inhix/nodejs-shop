import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { Logger } from '@nestjs/common';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_CUSTOMER_PHOTO_BYTES } from '@shop/contracts';

import { isUploadKey, PrivatePhotos } from '../../src/platform/storage/private-photos.js';
import { UnreadableFileError } from '../../src/platform/storage/redraw-photo.js';
import { S3FileStorage, S3ObjectStorage } from '../../src/platform/storage/s3-object-storage.js';
import { startStorage } from '../support/storage.js';
import type { TestStorage } from '../support/storage.js';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('photos from customers (real SeaweedFS, ADR 0060)', () => {
  let server: TestStorage;
  let open: S3ObjectStorage;
  let closed: S3FileStorage;
  let photos: PrivatePhotos;

  beforeAll(async () => {
    server = await startStorage();
    open = new S3ObjectStorage(server.settings);
    closed = new S3FileStorage(server.settings, server.privateBucket);
    photos = new PrivatePhotos(closed, open);
  });

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    open.close();
    closed.close();
    await server.stop();
  });

  /** As a phone makes it: lying on its side, with the place and a name in it. */
  async function phonePhoto(width = 600, height = 300): Promise<Uint8Array> {
    return sharp({ create: { width, height, channels: 3, background: '#a33' } })
      .withMetadata({ orientation: 6 })
      .withExifMerge({
        IFD0: { Artist: 'Secret Person' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '50/1 27/1 0/1' },
      })
      .jpeg()
      .toBuffer();
  }

  async function filesIn(bucket: string): Promise<string[]> {
    const { Contents = [] } = await server.client.send(
      new ListObjectsV2Command({ Bucket: bucket }),
    );
    return Contents.map(({ Key = '' }) => Key);
  }

  it('keeps an upload from everybody without the keys', async () => {
    const key = await photos.receive('reviews', await phonePhoto(), 'image/jpeg');

    expect(isUploadKey('reviews', key)).toBe(true);
    expect(await photos.exists(key)).toBe(true);
    const address = `${server.settings.S3_ENDPOINT}/${server.privateBucket}/${key}`;
    const response = await fetch(address);
    expect(response.status).toBe(403);
    // And it is not in the other bucket either.
    expect((await fetch(open.publicUrl(key))).status).toBe(404);
  });

  it('draws the photo anew: turned, smaller, and without what the file said', async () => {
    const original = await phonePhoto(1900, 950);
    expect(Buffer.from(original).includes('Secret Person')).toBe(true);
    const upload = await photos.receive('reviews', original, 'image/jpeg');

    const key = await photos.redraw('reviews', upload, 'one');
    await photos.removeUpload(upload);

    expect(key).toBe('reviews/one.webp');
    expect(await photos.exists(upload)).toBe(false);
    for (const [size, height] of [
      ['large', 1600],
      ['small', 400],
    ] as const) {
      const content = (await photos.read(key, size)) ?? new Uint8Array();
      const data = await sharp(content).metadata();
      expect(data).toMatchObject({ format: 'webp', width: height / 2, height });
      expect([data.exif, data.icc, data.xmp, data.orientation]).toEqual(
        Array.from({ length: 4 }, () => undefined),
      );
      expect(Buffer.from(content).includes('Secret Person')).toBe(false);
    }
  });

  it('shows only what was published, and hides it again', async () => {
    const upload = await photos.receive('reviews', await phonePhoto(), 'image/jpeg');
    const key = await photos.redraw('reviews', upload, 'two');
    expect((await fetch(photos.publicUrl(key))).status).toBe(404);

    await photos.publish(key);
    for (const file of ['reviews/two.webp', 'reviews/two-small.webp']) {
      const response = await fetch(photos.publicUrl(file));
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/webp');
    }

    await photos.unpublish(key);
    expect((await fetch(photos.publicUrl(key))).status).toBe(404);
    expect(await photos.read(key, 'small')).toBeDefined();

    await photos.remove(key);
    expect(await photos.read(key, 'large')).toBeUndefined();
  });

  it('refuses a file that is no photo, is too large, or has too many pixels', async () => {
    const text = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    await expect(photos.receive('reviews', text, 'image/png')).rejects.toMatchObject({
      status: 400,
    });
    const jpeg = await phonePhoto();
    await expect(photos.receive('reviews', jpeg, 'image/png')).rejects.toMatchObject({
      status: 400,
    });
    const large = new Uint8Array(MAX_CUSTOMER_PHOTO_BYTES + 1);
    large.set(jpeg);
    await expect(photos.receive('reviews', large, 'image/jpeg')).rejects.toMatchObject({
      status: 400,
    });

    // One colour: many pixels in a small file.
    const huge = await sharp({
      create: { width: 2001, height: 2000, channels: 3, background: '#fff' },
    })
      .png()
      .toBuffer();
    const cut = (await phonePhoto()).slice(0, 200);
    for (const [file, type] of [
      [huge, 'image/png'],
      [cut, 'image/jpeg'],
    ] as const) {
      const upload = await photos.receive('reviews', file, type);
      await expect(photos.redraw('reviews', upload, 'bad')).rejects.toBeInstanceOf(
        UnreadableFileError,
      );
    }
    expect(await photos.read('reviews/bad.webp', 'large')).toBeUndefined();
  });

  it('sweeps old files nothing uses, in both buckets', async () => {
    const make = async (name: string) =>
      photos.redraw(
        'reviews',
        await photos.receive('reviews', await phonePhoto(), 'image/jpeg'),
        name,
      );
    const [shown, hidden, gone] = [await make('shown'), await make('hidden'), await make('gone')];
    for (const key of [shown, hidden, gone]) await photos.publish(key);
    const inUse = () =>
      Promise.resolve({ known: new Set([shown, hidden]), shown: new Set([shown]) });

    // Too young: they may belong to a review that is just being sent.
    expect(await photos.sweep('reviews', inUse)).toEqual({ deleted: 0, failed: 0 });

    const { failed } = await photos.sweep('reviews', inUse, new Date(Date.now() + 2 * DAY_MS));
    expect(failed).toBe(0);
    expect((await filesIn(server.bucket)).sort()).toEqual([
      'reviews/shown-small.webp',
      'reviews/shown.webp',
    ]);
    expect((await filesIn(server.privateBucket)).sort()).toEqual([
      'reviews/hidden-small.webp',
      'reviews/hidden.webp',
      'reviews/shown-small.webp',
      'reviews/shown.webp',
    ]);
  });

  it('takes no photos without a private bucket', async () => {
    const off = new PrivatePhotos(undefined, open);
    expect(off.enabled).toBe(false);
    await expect(off.receive('reviews', await phonePhoto(), 'image/jpeg')).rejects.toMatchObject({
      status: 404,
    });
    // What was shown before stays clean-able.
    await expect(
      off.sweep('reviews', () => Promise.resolve({ known: new Set(), shown: new Set() })),
    ).resolves.toBeDefined();
  });

  it('tells the browser to keep nothing of a private file', async () => {
    const key = await photos.receive('reviews', await phonePhoto(), 'image/jpeg');
    const file = await server.client.send(
      new GetObjectCommand({ Bucket: server.privateBucket, Key: key }),
    );
    expect(file.CacheControl).toBe('private, no-store');
  });

  it('asks to try again while storage is down', async () => {
    const broken = new S3FileStorage(
      { ...server.settings, S3_ENDPOINT: 'http://127.0.0.1:1' },
      server.privateBucket,
    );
    try {
      await expect(
        new PrivatePhotos(broken, open).receive('reviews', await phonePhoto(), 'image/jpeg'),
      ).rejects.toMatchObject({ status: 503 });
    } finally {
      broken.close();
    }
  });
});
