import { randomUUID } from 'node:crypto';

import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { MAX_CUSTOMER_PHOTO_BYTES } from '@shop/contracts';
import type { ImageContentType } from '@shop/contracts';

import { ProblemException } from '../../http/problem-details.filter.js';
import { hasImageSignature, IMAGE_EXTENSIONS } from './image-files.js';
import { OBJECT_STORAGE, PRIVATE_STORAGE } from './object-storage.js';
import type { FileStorage, ObjectStorage } from './object-storage.js';
import { REDRAWN_PHOTO_TYPE, redrawPhoto, UnreadableFileError } from './redraw-photo.js';

/** The first part of the keys of one kind of photo. Each module has its own and cleans it up. */
export type PrivateFolder = 'reviews';

/** Files this young may belong to something that is just being saved. */
const SWEEP_AFTER_MS = 24 * 60 * 60 * 1000;

const UUID = '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}';

export interface SweepResult {
  readonly deleted: number;
  readonly failed: number;
}

/** The key of the small copy beside a redrawn photo. */
export function smallPhotoKey(key: string): string {
  return key.replace(/\.webp$/, '-small.webp');
}

/** Whether the text is a key `receive` may have given out. Only whoever sent the photo knows it. */
export function isUploadKey(folder: PrivateFolder, key: string): boolean {
  return new RegExp(`^${folder}/uploads/${UUID}\\.(jpg|png|webp)$`).test(key);
}

/**
 * Photos sent by customers (ADR 0060). They wait in a bucket nobody outside can read, and nobody, staff
 * included, gets a file as it was sent:
 *
 * 1. `receive`: the API stores the upload under a name only its sender learns;
 * 2. `redraw`: the worker makes clean copies of it and deletes the upload;
 * 3. `read`: staff look at a clean copy, through a route that checks who they are;
 * 4. `publish`: once allowed, the clean copies go to the public bucket under the same key;
 * 5. `remove` and `sweep`: whatever no longer belongs to anything.
 *
 * The module that owns the photos keeps the keys and decides who may do what.
 */
@Injectable()
export class PrivatePhotos {
  private readonly logger = new Logger(PrivatePhotos.name);

  constructor(
    @Inject(PRIVATE_STORAGE) private readonly storage: FileStorage | undefined,
    @Inject(OBJECT_STORAGE) private readonly publicStorage: ObjectStorage,
  ) {}

  /** Whether customers can send photos in this installation. */
  get enabled(): boolean {
    return this.storage !== undefined;
  }

  /** Stores an upload and returns its key. */
  async receive(
    folder: PrivateFolder,
    content: Uint8Array,
    contentType: ImageContentType,
  ): Promise<string> {
    if (content.length > MAX_CUSTOMER_PHOTO_BYTES || !hasImageSignature(content, contentType)) {
      throw new ProblemException(HttpStatus.BAD_REQUEST, {
        code: 'not_an_image',
        detail: `The file is not a ${contentType} image of at most ${String(MAX_CUSTOMER_PHOTO_BYTES)} bytes.`,
      });
    }
    // Random, not a UUIDv7: whoever has the key can put the photo into their own review.
    const key = `${folder}/uploads/${randomUUID()}.${IMAGE_EXTENSIONS[contentType]}`;
    await this.call(this.bucket().write(key, content, contentType));
    return key;
  }

  /** Whether the upload is there; false as well once it was redrawn. */
  async exists(uploadKey: string): Promise<boolean> {
    return (await this.call(this.bucket().head(uploadKey))) !== undefined;
  }

  /**
   * Makes the clean copies at `{folder}/{name}.webp` and returns that key. The upload stays until the
   * caller has saved the key, then `removeUpload` deletes it. Throws `UnreadableFileError` for a file
   * that will never become a photo.
   */
  async redraw(folder: PrivateFolder, uploadKey: string, name: string): Promise<string> {
    const file = await this.bucket().read(uploadKey);
    if (file === undefined) throw new UnreadableFileError('there is no such file');
    const { large, small } = await redrawPhoto(file);
    const key = `${folder}/${name}.webp`;
    await this.bucket().write(smallPhotoKey(key), small, REDRAWN_PHOTO_TYPE);
    await this.bucket().write(key, large, REDRAWN_PHOTO_TYPE);
    return key;
  }

  async removeUpload(uploadKey: string): Promise<void> {
    await this.deleteFile(this.bucket(), uploadKey);
  }

  /** A clean copy, for staff. The caller has checked who asks. */
  async read(key: string, size: 'large' | 'small'): Promise<Uint8Array | undefined> {
    return this.call(this.bucket().read(size === 'small' ? smallPhotoKey(key) : key));
  }

  /** Lets everybody see the photo. Safe to repeat. */
  async publish(key: string): Promise<void> {
    for (const file of [smallPhotoKey(key), key]) {
      const content = await this.call(this.bucket().read(file));
      if (content === undefined) throw new Error(`The photo ${file} is not stored`);
      await this.call(this.publicStorage.write(file, content, REDRAWN_PHOTO_TYPE));
    }
  }

  /** Hides the photo again; staff can still see it. Best effort: the sweep removes what is left. */
  async unpublish(key: string): Promise<void> {
    for (const file of [key, smallPhotoKey(key)]) await this.deleteFile(this.publicStorage, file);
  }

  /** Deletes the photo everywhere. Best effort, as above. */
  async remove(key: string): Promise<void> {
    await this.unpublish(key);
    if (this.storage === undefined) return;
    for (const file of [key, smallPhotoKey(key)]) await this.deleteFile(this.storage, file);
  }

  publicUrl(key: string): string {
    return this.publicStorage.publicUrl(key);
  }

  /**
   * Deletes the folder's files older than a day that nothing uses, in both buckets, as of `at`.
   * `inUse` gets keys without the small copies' ending, and says which are `known` at all and which
   * are `shown` to everybody.
   */
  async sweep(
    folder: PrivateFolder,
    inUse: (keys: string[]) => Promise<{ known: Set<string>; shown: Set<string> }>,
    at: Date = new Date(),
  ): Promise<SweepResult> {
    const before = new Date(at.getTime() - SWEEP_AFTER_MS);
    const isPublic = await this.sweepBucket(
      this.publicStorage,
      folder,
      async (keys) => (await inUse(keys)).shown,
      before,
    );
    if (this.storage === undefined) return isPublic;
    const isPrivate = await this.sweepBucket(
      this.storage,
      folder,
      async (keys) => (await inUse(keys)).known,
      before,
    );
    return {
      deleted: isPublic.deleted + isPrivate.deleted,
      failed: isPublic.failed + isPrivate.failed,
    };
  }

  private async sweepBucket(
    storage: FileStorage,
    folder: PrivateFolder,
    used: (keys: string[]) => Promise<Set<string>>,
    before: Date,
  ): Promise<SweepResult> {
    let deleted = 0;
    let failed = 0;
    for await (const page of storage.list(`${folder}/`)) {
      const old = page.filter(({ lastModified }) => lastModified < before).map(({ key }) => key);
      if (old.length === 0) continue;
      const wholeKey = (key: string) => key.replace(/-small\.webp$/, '.webp');
      const keep = await used([...new Set(old.map(wholeKey))]);
      for (const key of old) {
        if (keep.has(wholeKey(key))) continue;
        if (await this.deleteFile(storage, key)) deleted += 1;
        else failed += 1;
      }
    }
    return { deleted, failed };
  }

  private async deleteFile(storage: FileStorage, key: string): Promise<boolean> {
    try {
      await storage.delete(key);
      return true;
    } catch (error) {
      // Not the upload's name: whoever has it could use the file.
      this.logger.warn({ err: error }, 'Could not delete a customer’s photo; left for the sweep');
      return false;
    }
  }

  private bucket(): FileStorage {
    if (this.storage === undefined) {
      throw new ProblemException(HttpStatus.NOT_FOUND, {
        code: 'photos_off',
        detail: 'This shop does not take photos.',
      });
    }
    return this.storage;
  }

  /** Somebody waits for the answer: say that they can try again. */
  private async call<T>(request: Promise<T>): Promise<T> {
    try {
      return await request;
    } catch (error) {
      this.logger.warn({ err: error }, 'Photo storage request failed');
      throw new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
        code: 'storage_unavailable',
        detail: 'Photo storage is not responding. Nothing was saved; try again in a minute.',
        headers: { 'Retry-After': '60' },
      });
    }
  }
}
