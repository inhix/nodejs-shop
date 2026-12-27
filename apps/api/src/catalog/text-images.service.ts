import { Inject, Injectable } from '@nestjs/common';
import { LOCALES, textImages } from '@shop/contracts';
import type {
  AddTextImageRequest,
  ImageUpload,
  ImageUploadRequest,
  LocalizedText,
  TextImage,
} from '@shop/contracts';
import { sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { ValidationProblemException } from '../http/validation.js';
import { OBJECT_STORAGE } from '../platform/storage/object-storage.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { DELETED_PRODUCT_IMAGE_AGE_MS } from './image-sweep.job.js';
import { ImageUploadsService } from './image-uploads.service.js';
import { textImagesInUse } from './text-images.js';

/**
 * Images inside category and product texts (#636, ADR 0044). No table lists them: the texts name
 * their files, and the image sweep removes the files that no text names.
 */
@Injectable()
export class TextImagesService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(ImageUploadsService) private readonly uploads: ImageUploadsService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async createUpload({ contentType }: ImageUploadRequest): Promise<ImageUpload> {
    const { rows } = await this.db.execute<{ id: string }>(sql`SELECT uuidv7() AS id`);
    const [row] = rows;
    if (row === undefined) throw new Error('uuidv7() returned no row');
    return this.uploads.createForm('texts', row.id, contentType);
  }

  async add({ key: upload, width, height }: AddTextImageRequest): Promise<TextImage> {
    const size = `-${String(width)}x${String(height)}`;
    const key = await this.uploads.copyUpload('texts', upload, size);
    await this.uploads.deleteFile(upload);
    return { key, url: this.storage.publicUrl(key) };
  }

  /**
   * Refuses a text with an image whose file is gone: a form left open for over a day may name one
   * the sweep has removed. Images some text shows already are not looked up, so an outage of
   * storage stops only a save that brings new ones. Call it outside a transaction.
   */
  async assertStored(description: LocalizedText | null | undefined): Promise<void> {
    const named = LOCALES.flatMap((locale) =>
      textImages(description?.[locale] ?? '').map(({ key }) => ({ locale, key })),
    );
    if (named.length === 0) return;
    const keys = [...new Set(named.map(({ key }) => key))];
    const deletedSince = new Date(Date.now() - DELETED_PRODUCT_IMAGE_AGE_MS);
    const used = await textImagesInUse(this.db, keys, deletedSince);
    const added = keys.filter((key) => !used.has(key));
    const stored = await Promise.all(added.map((key) => this.uploads.exists(key)));
    const missing = new Set(added.filter((_key, index) => stored[index] !== true));
    if (missing.size === 0) return;
    throw new ValidationProblemException(
      named
        .filter(({ key }) => missing.has(key))
        .map(({ locale, key }) => ({
          in: 'body',
          pointer: `/description/${locale}`,
          code: 'image_missing',
          detail: `The image ${key} is no longer stored. Upload it again.`,
        })),
    );
  }
}
