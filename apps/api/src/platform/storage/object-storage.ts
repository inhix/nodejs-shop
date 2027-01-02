/** Injection token for the app's `ObjectStorage`: pictures everybody may see. */
export const OBJECT_STORAGE = Symbol('OBJECT_STORAGE');

/**
 * Injection token for the `FileStorage` nobody can read from outside (ADR 0060), `undefined` without
 * `S3_PRIVATE_BUCKET`. Use it through `PrivatePhotos`.
 */
export const PRIVATE_STORAGE = Symbol('PRIVATE_STORAGE');

/** What an upload form lets the browser send (ADR 0015). The storage enforces it, not us. */
export interface UploadPolicy {
  readonly contentType: string;
  readonly maxBytes: number;
  readonly expiresInSeconds: number;
}

/** An HTML form POST: send `fields` first, then the file as the last field, `file`. */
export interface PresignedUpload {
  readonly url: string;
  readonly fields: Readonly<Record<string, string>>;
}

export interface StoredObject {
  readonly size: number;
  readonly contentType: string | undefined;
  /** When the object was written (uploaded). */
  readonly lastModified: Date;
}

/** One object in a listing. */
export interface ListedObject {
  readonly key: string;
  readonly lastModified: Date;
}

/**
 * Files the app keeps outside the database. Business code depends on this interface, never on S3,
 * so tests and other providers can stand in (ADR 0015).
 */
export interface FileStorage {
  /** The object's size and type, or undefined when there is none. */
  head(key: string): Promise<StoredObject | undefined>;
  /** The whole object; undefined when there is none. */
  read(key: string): Promise<Uint8Array | undefined>;
  /** Writes an object, replacing any at this key. */
  write(key: string, content: Uint8Array, contentType: string): Promise<void>;
  /** Up to the first `length` bytes of the object. */
  readStart(key: string, length: number): Promise<Uint8Array>;
  /**
   * Every object whose key starts with `prefix`, a page at a time (#179): the image sweep reads
   * the bucket this way without holding it all in memory.
   */
  list(prefix: string): AsyncIterable<readonly ListedObject[]>;
  /**
   * Copies an object to another key, with its type, inside storage (no bytes pass through the
   * app). Images are attached from such a copy, which no upload form can overwrite (ADR 0015).
   */
  copy(sourceKey: string, targetKey: string): Promise<void>;
  /** Deletes the object; deleting a missing object succeeds. */
  delete(key: string): Promise<void>;
}

/** Files customers load by their address: photos of products and categories. */
export interface ObjectStorage extends FileStorage {
  /** A form that uploads one file straight to `key`, within the policy's limits. */
  presignUpload(key: string, policy: UploadPolicy): Promise<PresignedUpload>;
  /** Where customers load the object from (CloudFront in AWS). */
  publicUrl(key: string): string;
}
