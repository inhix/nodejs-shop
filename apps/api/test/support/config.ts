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

/**
 * Card payments switched on, for tests that place card orders but never start a payment
 * (#310: checkout refuses card orders while no provider is offered). LiqPay, because it calls
 * nothing at startup; its API points at a closed port, so an unexpected call fails at once.
 */
export const UNUSED_CARD_PAYMENTS = {
  CARD_PAYMENT_PROVIDERS: 'liqpay',
  LIQPAY_PUBLIC_KEY: 'sandbox_unused',
  LIQPAY_PRIVATE_KEY: 'sandbox_unused',
  LIQPAY_API_URL: 'http://127.0.0.1:1',
  PUBLIC_API_URL: 'https://api.shop.test',
  STOREFRONT_URL: 'https://shop.test',
} as const;
