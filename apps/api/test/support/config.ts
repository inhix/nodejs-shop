/**
 * Image storage settings for tests that never touch storage. Like the Redis URL these tests
 * use, the endpoint points at a closed port, so an unexpected call fails at once.
 */
export const UNUSED_STORAGE = {
  S3_BUCKET: 'unused-media',
  S3_REGION: 'eu-central-1',
  S3_ENDPOINT: 'http://127.0.0.1:1',
  S3_ACCESS_KEY_ID: 'unused',
  S3_SECRET_ACCESS_KEY: 'unused',
  ASSETS_BASE_URL: 'http://127.0.0.1:1/unused-media',
} as const;
