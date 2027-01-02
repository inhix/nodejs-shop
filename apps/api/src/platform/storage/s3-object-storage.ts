import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';

import type { AppConfig } from '../../config/config.js';
import { awsTimeouts } from '../aws-timeouts.js';
import type {
  FileStorage,
  ListedObject,
  ObjectStorage,
  PresignedUpload,
  StoredObject,
  UploadPolicy,
} from './object-storage.js';

/**
 * Browsers keep a photo for a year instead of loading it again: a key's picture never changes,
 * and a new photo gets a new key. Stored with the file, so an error answer is not kept too.
 */
const CACHE_CONTROL = 'public, max-age=31536000, immutable';

const PRIVATE_CACHE_CONTROL = 'private, no-store';

export type StorageConfig = Pick<
  AppConfig,
  | 'S3_BUCKET'
  | 'S3_REGION'
  | 'S3_ENDPOINT'
  | 'S3_ACCESS_KEY_ID'
  | 'S3_SECRET_ACCESS_KEY'
  | 'ASSETS_BASE_URL'
>;

/**
 * `FileStorage` on S3, or on an S3-compatible emulator when `S3_ENDPOINT` is set (ADR 0015).
 * Without local keys the SDK's default credentials apply: the ECS task role in AWS.
 */
export class S3FileStorage implements FileStorage {
  protected readonly client: S3Client;

  constructor(
    config: Omit<StorageConfig, 'S3_BUCKET' | 'ASSETS_BASE_URL'>,
    protected readonly bucket: string,
    private readonly cacheControl: string = PRIVATE_CACHE_CONTROL,
  ) {
    this.client = new S3Client({
      region: config.S3_REGION,
      // An emulator serves buckets as paths (host/bucket/key), not as subdomains.
      ...(config.S3_ENDPOINT !== undefined && {
        endpoint: config.S3_ENDPOINT,
        forcePathStyle: true,
      }),
      ...(config.S3_ACCESS_KEY_ID !== undefined &&
        config.S3_SECRET_ACCESS_KEY !== undefined && {
          credentials: {
            accessKeyId: config.S3_ACCESS_KEY_ID,
            secretAccessKey: config.S3_SECRET_ACCESS_KEY,
          },
        }),
      // A staff member waits on these calls: about 15 seconds at most over the SDK's three
      // attempts, never a hang.
      requestHandler: awsTimeouts(5_000),
    });
  }

  async head(key: string): Promise<StoredObject | undefined> {
    try {
      const object = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        size: object.ContentLength ?? 0,
        contentType: object.ContentType,
        // S3 always sends it on a HEAD; were it missing, the upload counts as just written.
        lastModified: object.LastModified ?? new Date(),
      };
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }

  async read(key: string): Promise<Uint8Array | undefined> {
    try {
      const object = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return await object.Body?.transformToByteArray();
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }

  async write(key: string, content: Uint8Array, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: content,
        ContentType: contentType,
        CacheControl: this.cacheControl,
      }),
    );
  }

  async readStart(key: string, length: number): Promise<Uint8Array> {
    const object = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Range: `bytes=0-${String(length - 1)}`,
      }),
    );
    if (object.Body === undefined) return new Uint8Array();
    return object.Body.transformToByteArray();
  }

  async *list(prefix: string): AsyncIterable<readonly ListedObject[]> {
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }),
      );
      yield (page.Contents ?? []).flatMap((object) =>
        object.Key === undefined || object.LastModified === undefined
          ? []
          : [{ key: object.Key, lastModified: object.LastModified }],
      );
      token = page.IsTruncated === true ? page.NextContinuationToken : undefined;
    } while (token !== undefined);
  }

  async copy(sourceKey: string, targetKey: string): Promise<void> {
    await this.client.send(
      new CopyObjectCommand({
        Bucket: this.bucket,
        Key: targetKey,
        // `bucket/key`, URL-encoded per segment as S3 expects.
        CopySource: [this.bucket, ...sourceKey.split('/')].map(encodeURIComponent).join('/'),
        // The source's Content-Type, Cache-Control and metadata come along.
        MetadataDirective: 'COPY',
      }),
    );
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  close(): void {
    this.client.destroy();
  }
}

/** The bucket with the pictures everybody may see. */
export class S3ObjectStorage extends S3FileStorage implements ObjectStorage {
  private readonly baseUrl: string;

  constructor(config: StorageConfig) {
    super(config, config.S3_BUCKET, CACHE_CONTROL);
    this.baseUrl = config.ASSETS_BASE_URL;
  }

  async presignUpload(key: string, policy: UploadPolicy): Promise<PresignedUpload> {
    const { url, fields } = await createPresignedPost(this.client, {
      Bucket: this.bucket,
      Key: key,
      // Only a POST policy can limit the size; a presigned PUT URL cannot.
      Conditions: [['content-length-range', 1, policy.maxBytes]],
      // The SDK signs every field as an exact-match condition, so the type cannot be changed.
      Fields: { 'Content-Type': policy.contentType, 'Cache-Control': CACHE_CONTROL },
      Expires: policy.expiresInSeconds,
    });
    return { url, fields };
  }

  publicUrl(key: string): string {
    return `${this.baseUrl}/${key}`;
  }
}

/** HEAD has no body, so a missing object or bucket shows only as status 404. */
function isNotFound(error: unknown): boolean {
  return error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404;
}
