import { fileURLToPath } from 'node:url';

import {
  CreateBucketCommand,
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { GenericContainer, Wait } from 'testcontainers';

import { composeImage } from './images.js';

const S3_CONFIG = fileURLToPath(new URL('../../../../docker/seaweedfs/s3.json', import.meta.url));

/** docker/seaweedfs/s3.json makes this bucket publicly readable, as in Docker Compose. */
const BUCKET = 'shop-media';
/** s3.json does not name this one, so only the keys open it (ADR 0060). */
const PRIVATE_BUCKET = 'shop-private';
const ACCESS_KEY = 'test-access-key';
const SECRET_KEY = 'test-secret-key';
const WARM_UP_KEY = 'warm-up';

export interface StorageSettings {
  readonly S3_BUCKET: string;
  readonly S3_PRIVATE_BUCKET: string;
  readonly S3_REGION: string;
  readonly S3_ENDPOINT: string;
  readonly S3_ACCESS_KEY_ID: string;
  readonly S3_SECRET_ACCESS_KEY: string;
  readonly ASSETS_BASE_URL: string;
}

export interface TestStorage {
  /** Settings for `parseConfig`. */
  readonly settings: StorageSettings;
  /** An admin client, for looking at the bucket directly. */
  readonly client: S3Client;
  readonly bucket: string;
  readonly privateBucket: string;
  stop(): Promise<void>;
}

/**
 * SeaweedFS from docker-compose.yml's image, started the same way (ADR 0015), with the bucket
 * created up front as Terraform will in AWS.
 */
export async function startStorage(): Promise<TestStorage> {
  const container = await new GenericContainer(composeImage('seaweedfs'))
    .withCommand(['server', '-s3', '-dir=/data', '-s3.config=/etc/seaweedfs/s3.json'])
    .withEnvironment({ AWS_ACCESS_KEY_ID: ACCESS_KEY, AWS_SECRET_ACCESS_KEY: SECRET_KEY })
    .withCopyFilesToContainer([{ source: S3_CONFIG, target: '/etc/seaweedfs/s3.json' }])
    .withExposedPorts(8333)
    .withWaitStrategy(Wait.forHttp('/healthz', 8333))
    .start();
  const endpoint = `http://${container.getHost()}:${String(container.getMappedPort(8333))}`;
  const settings: StorageSettings = {
    S3_BUCKET: BUCKET,
    S3_PRIVATE_BUCKET: PRIVATE_BUCKET,
    S3_REGION: 'eu-central-1',
    S3_ENDPOINT: endpoint,
    S3_ACCESS_KEY_ID: ACCESS_KEY,
    S3_SECRET_ACCESS_KEY: SECRET_KEY,
    ASSETS_BASE_URL: `${endpoint}/${BUCKET}`,
  };
  const client = new S3Client({
    region: settings.S3_REGION,
    endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY },
  });
  await client.send(new CreateBucketCommand({ Bucket: BUCKET }));
  await client.send(new CreateBucketCommand({ Bucket: PRIVATE_BUCKET }));
  // A new SeaweedFS takes about 8 seconds over its first write. The app's client gives up after 5
  // and tries again, but SeaweedFS still finishes the abandoned write later, over whatever a test
  // has written since (#610). This client has no time limit, so nothing is abandoned.
  await client.send(new PutObjectCommand({ Bucket: BUCKET, Key: WARM_UP_KEY, Body: 'ready' }));
  await client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: WARM_UP_KEY }));
  return {
    settings,
    client,
    bucket: BUCKET,
    privateBucket: PRIVATE_BUCKET,
    async stop() {
      client.destroy();
      await container.stop();
    },
  };
}

/**
 * Sends a file with a presigned upload form, as the admin app's browser does. Returns the storage's
 * status and its error code (`EntityTooLarge`, `AccessDenied`...), if any.
 */
export async function postUpload(
  form: { readonly url: string; readonly fields: Readonly<Record<string, string>> },
  file: Uint8Array,
  overrides: Readonly<Record<string, string>> = {},
): Promise<{ status: number; code: string | undefined }> {
  const body = new FormData();
  for (const [name, value] of Object.entries({ ...form.fields, ...overrides })) {
    body.append(name, value);
  }
  // A copy, because Blob takes only ArrayBuffer-backed arrays.
  body.append('file', new Blob([file.slice()]));
  const response = await fetch(form.url, { method: 'POST', body });
  const text = await response.text();
  return { status: response.status, code: /<Code>([^<]+)<\/Code>/.exec(text)?.[1] };
}
