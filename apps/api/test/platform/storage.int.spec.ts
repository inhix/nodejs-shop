import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseConfig } from '../../src/config/config.js';
import { S3ObjectStorage } from '../../src/platform/storage/s3-object-storage.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { postUpload, startStorage } from '../support/storage.js';
import type { TestStorage } from '../support/storage.js';

const REQUIRED = {
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  REDIS_URL: 'redis://127.0.0.1:1',
};
const POLICY = { contentType: 'image/png', maxBytes: 1_000, expiresInSeconds: 60 };

describe('S3ObjectStorage (real SeaweedFS)', () => {
  let server: TestStorage;
  let storage: S3ObjectStorage;
  let counter = 0;

  beforeAll(async () => {
    server = await startStorage();
    storage = new S3ObjectStorage(parseConfig({ ...REQUIRED, ...server.settings }));
  });

  afterAll(async () => {
    storage.close();
    await server.stop();
  });

  function key(): string {
    counter += 1;
    return `tests/${String(counter)}.png`;
  }

  function bytes(size: number): Uint8Array {
    return Uint8Array.from({ length: size }, (_, index) => index % 256);
  }

  it('uploads with a presigned form, then reads the size, type and first bytes', async () => {
    const target = key();
    const form = await storage.presignUpload(target, POLICY);
    expect(await postUpload(form, bytes(500))).toEqual({ status: 204, code: undefined });

    const head = await storage.head(target);
    expect(head).toMatchObject({ size: 500, contentType: 'image/png' });
    expect(head?.lastModified).toBeInstanceOf(Date);
    // Just written: what `add()` checks against the hour (#183 I7).
    expect(Math.abs(Date.now() - (head?.lastModified.getTime() ?? 0))).toBeLessThan(5 * 60_000);
    expect(await storage.readStart(target, 12)).toEqual(bytes(12));
    // Asking for more than the file has returns the whole file.
    expect(await storage.readStart(target, 4_000)).toEqual(bytes(500));
  });

  it('serves objects publicly at publicUrl, as CloudFront will', async () => {
    const target = key();
    await postUpload(await storage.presignUpload(target, POLICY), bytes(20));
    const url = storage.publicUrl(target);
    expect(url).toBe(`${server.settings.ASSETS_BASE_URL}/${target}`);
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes(20));
  });

  it("refuses uploads outside the form's policy and stores nothing", async () => {
    const cases: { file: Uint8Array; overrides: Record<string, string>; code: string }[] = [
      { file: bytes(1_001), overrides: {}, code: 'EntityTooLarge' },
      { file: bytes(0), overrides: {}, code: 'EntityTooSmall' },
      { file: bytes(10), overrides: { 'Content-Type': 'text/html' }, code: 'AccessDenied' },
      { file: bytes(10), overrides: { key: 'tests/elsewhere.png' }, code: 'AccessDenied' },
    ];
    for (const { file, overrides, code } of cases) {
      const target = key();
      const result = await postUpload(await storage.presignUpload(target, POLICY), file, overrides);
      expect(result.code).toBe(code);
      expect(await storage.head(target)).toBeUndefined();
    }
    expect(await storage.head('tests/elsewhere.png')).toBeUndefined();
  });

  it('refuses an expired form', async () => {
    const target = key();
    const form = await storage.presignUpload(target, { ...POLICY, expiresInSeconds: 1 });
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    expect((await postUpload(form, bytes(10))).code).toBe('AccessDenied');
    expect(await storage.head(target)).toBeUndefined();
  });

  it('copies an object with its type; a later upload to the source leaves the copy as it was', async () => {
    const source = key();
    const target = key();
    const form = await storage.presignUpload(source, POLICY);
    await postUpload(form, bytes(30));
    await storage.copy(source, target);
    expect(await storage.head(target)).toMatchObject({ size: 30, contentType: 'image/png' });
    expect(await storage.readStart(target, 100)).toEqual(bytes(30));

    // The same form, still valid, replaces the source only.
    expect((await postUpload(form, bytes(40))).status).toBe(204);
    expect(await storage.readStart(target, 100)).toEqual(bytes(30));
    await expect(storage.copy('tests/missing.png', key())).rejects.toThrow();
  });

  it('deletes objects, and deleting a missing one succeeds', async () => {
    const target = key();
    await postUpload(await storage.presignUpload(target, POLICY), bytes(10));
    await storage.delete(target);
    expect(await storage.head(target)).toBeUndefined();
    await expect(storage.delete(target)).resolves.toBeUndefined();
  });

  it('refuses requests signed with the wrong secret', async () => {
    const wrong = new S3ObjectStorage(
      parseConfig({ ...REQUIRED, ...server.settings, S3_SECRET_ACCESS_KEY: 'wrong' }),
    );
    await expect(wrong.head('tests/1.png')).rejects.toThrow();
    wrong.close();
  });

  it('fails fast when storage cannot be reached', async () => {
    const offline = new S3ObjectStorage(parseConfig({ ...REQUIRED, ...UNUSED_STORAGE }));
    const started = Date.now();
    await expect(offline.head('tests/1.png')).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(10_000);
    offline.close();
  });
});
