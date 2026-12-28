import { join } from 'node:path';

/**
 * The end-to-end stack (#342): its own ports, containers and data, never the developer's. The
 * images are the ones Docker Compose pins (read from docker-compose.yml, so they cannot drift).
 */
export const REPO = join(import.meta.dirname, '..', '..', '..');

export const PORTS = {
  postgres: 54532,
  redis: 54579,
  mailpit: 54525,
  api: 4100,
  worker: 4103,
  fakePayments: 4119,
  fakeLiqpay: 4120,
  storefront: 4101,
  // The admin's tests only (#542).
  admin: 4102,
  fakeNovaPoshta: 4110,
  fakeClaude: 4111,
  fakeGithub: 4112,
  // Only while tests/analytics.spec.ts runs: the shop must work without Umami.
  fakeUmami: 4113,
  storage: 54533,
} as const;

export const CONTAINERS = {
  postgres: 'shop-e2e-postgres',
  redis: 'shop-e2e-redis',
  mailpit: 'shop-e2e-mailpit',
} as const;

/** The admin's tests upload photos, so their stack has storage too. */
export const ADMIN_CONTAINERS = { ...CONTAINERS, storage: 'shop-e2e-storage' } as const;

export const STOREFRONT = `http://localhost:${String(PORTS.storefront)}`;
export const ADMIN = `http://localhost:${String(PORTS.admin)}`;
export const FAKE_NOVA_POSHTA = `http://127.0.0.1:${String(PORTS.fakeNovaPoshta)}`;
export const FAKE_CLAUDE = `http://127.0.0.1:${String(PORTS.fakeClaude)}`;
export const FAKE_GITHUB = `http://127.0.0.1:${String(PORTS.fakeGithub)}`;
export const API = `http://127.0.0.1:${String(PORTS.api)}`;

/**
 * Each fake bank has its own address, as the real ones do: with one for both, a redirect to
 * monobank that the page's Content-Security-Policy blocks would pass as LiqPay's (#433 R4).
 */
export const FAKE_MONOBANK = `http://127.0.0.1:${String(PORTS.fakePayments)}`;
export const FAKE_LIQPAY = `http://127.0.0.1:${String(PORTS.fakeLiqpay)}`;

/** Every email the worker sends lands here. */
export const MAILPIT = `http://127.0.0.1:${String(PORTS.mailpit)}`;

/** Not a secret: this stack lives on this computer, for one run (#643). */
const REFRESH_SECRET = 'e2e-storefront-refresh-not-a-secret';

/** The ports the API and the worker reach; the load tests have their own (`load/`). */
type ApiPorts = Readonly<Record<'postgres' | 'redis' | 'api' | 'fakePayments', number>>;

/**
 * The API's and the worker's settings: fake card providers, no storage, and no email unless the
 * stack has Mailpit (`E2E_API_ENV`). The database password is made up per run by the setup and never written down.
 */
export function apiEnv(databasePassword: string, ports: ApiPorts = PORTS): Record<string, string> {
  const fakePayments = `http://127.0.0.1:${String(ports.fakePayments)}`;
  return {
    DATABASE_URL: `postgres://shop:${databasePassword}@127.0.0.1:${String(ports.postgres)}/shop`,
    NODE_ENV: 'test',
    LOG_LEVEL: 'warn',
    REDIS_URL: `redis://127.0.0.1:${String(ports.redis)}`,
    S3_BUCKET: 'e2e-unused',
    S3_REGION: 'eu-central-1',
    S3_ENDPOINT: 'http://127.0.0.1:1',
    S3_ACCESS_KEY_ID: 'e2e-unused',
    S3_SECRET_ACCESS_KEY: 'e2e-unused',
    ASSETS_BASE_URL: 'http://127.0.0.1:1/e2e-media',
    CARD_PAYMENT_PROVIDERS: 'monobank,liqpay',
    MONOBANK_TOKEN: 'e2e-fake',
    MONOBANK_API_URL: `${fakePayments}/monobank`,
    LIQPAY_API_URL: `${fakePayments}/liqpay`,
    LIQPAY_PUBLIC_KEY: 'sandbox_e2e',
    LIQPAY_PRIVATE_KEY: 'sandbox_e2e_private',
    PUBLIC_API_URL: `http://127.0.0.1:${String(ports.api)}`,
    STOREFRONT_URL: STOREFRONT,
    STOREFRONT_REFRESH_SECRET: REFRESH_SECRET,
    FAKE_PAYMENTS_PORT: String(ports.fakePayments),
  };
}

/** The end-to-end stack's own settings: emails to Mailpit, and LiqPay at an address of its own. */
export const E2E_API_ENV: Record<string, string> = {
  EMAIL_SENDER: 'mailpit',
  MAILPIT_URL: MAILPIT,
  EMAIL_FROM: 'shop@shop.example',
  LIQPAY_API_URL: `${FAKE_LIQPAY}/liqpay`,
};

/** A name of its own (#666), with characters that HTML, addresses and message formats treat apart. */
export const SHOP_NAMES = {
  SHOP_NAME_UK: 'Сім’я & {льон}',
  SHOP_NAME_EN: "Family's & {linen}",
  SHOP_NAME_RU: 'Семья & {лён}',
  SHOP_DESCRIPTION_UK: 'Льон на метри з доставкою по Україні.',
} as const;

/** The shop's site in Umami (#676), made up. */
export const ANALYTICS_SITE_ID = '0193b6d0-0000-4000-8000-000000000676';

/** The storefront's settings: the API above, only LiqPay's form origin (monobank redirects). */
export const STOREFRONT_ENV: Record<string, string> = {
  NODE_ENV: 'production',
  API_URL: API,
  ASSETS_BASE_URL: 'http://127.0.0.1:1/e2e-media',
  STOREFRONT_URL: STOREFRONT,
  STOREFRONT_REFRESH_SECRET: REFRESH_SECRET,
  PAYMENT_FORM_ORIGINS: FAKE_LIQPAY,
  ANALYTICS_URL: `http://127.0.0.1:${String(PORTS.fakeUmami)}`,
  ANALYTICS_SITE_ID,
  ...SHOP_NAMES,
  HOSTNAME: 'localhost',
  PORT: String(PORTS.storefront),
};

/** The bucket docker/seaweedfs/s3.json lets anyone read, as in Docker Compose. */
const MEDIA = `http://127.0.0.1:${String(PORTS.storage)}/shop-media`;

/** Made up per run by the setup, like the database password. */
export interface StorageKeys {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

/** What the API and the worker get on top for the admin's tests: storage and a fake Nova Poshta. */
export function adminApiEnv(keys: StorageKeys): Record<string, string> {
  return {
    S3_BUCKET: 'shop-media',
    S3_ENDPOINT: new URL(MEDIA).origin,
    S3_ACCESS_KEY_ID: keys.accessKeyId,
    S3_SECRET_ACCESS_KEY: keys.secretAccessKey,
    ASSETS_BASE_URL: MEDIA,
    NOVA_POSHTA_API_URL: FAKE_NOVA_POSHTA,
    NOVA_POSHTA_API_KEY: 'e2e-fake',
    NOVA_POSHTA_SENDER_REF: 'e2e-sender',
    NOVA_POSHTA_SENDER_CONTACT_REF: 'e2e-contact',
    NOVA_POSHTA_SENDER_CITY_REF: 'e2e-sender-city',
    NOVA_POSHTA_SENDER_ADDRESS_REF: 'e2e-sender-branch',
    NOVA_POSHTA_SENDER_PHONE: '+380501234567',
    FAKE_NOVA_POSHTA_PORT: String(PORTS.fakeNovaPoshta),
    ANTHROPIC_API_URL: FAKE_CLAUDE,
    ANTHROPIC_API_KEY: 'e2e-fake',
    FAKE_CLAUDE_PORT: String(PORTS.fakeClaude),
    GITHUB_API_URL: FAKE_GITHUB,
    REQUESTS_GITHUB_REPOSITORY: 'e2e/requests',
    REQUESTS_GITHUB_TOKEN: 'e2e-fake',
    FAKE_GITHUB_PORT: String(PORTS.fakeGithub),
  };
}

/** The storefront's extra setting then: photos come from the storage. */
export const ADMIN_STOREFRONT_ENV: Record<string, string> = {
  ASSETS_BASE_URL: MEDIA,
  // The shop's own pictures and legal texts (#666); the other stack has neither.
  SELLER_NAME: 'ФОП Приклад & Ко',
  SHOP_FILES_DIR: join(import.meta.dirname, '..', 'shop-files'),
};

export const ADMIN_ENV: Record<string, string> = {
  ANALYTICS_PUBLIC_URL: 'https://visits.shop.example',
  ANALYTICS_SITE_ID,
  NODE_ENV: 'production',
  API_URL: API,
  ASSETS_BASE_URL: MEDIA,
  HOSTNAME: 'localhost',
  PORT: String(PORTS.admin),
};

/**
 * The stack's own folder: what the setup leaves for the tests and the teardown, and each
 * service's log. Not `test-results`, which Playwright empties when the tests start.
 */
export const STACK_DIR = join(import.meta.dirname, '..', '.stack');
export const STATE_FILE = join(STACK_DIR, 'stack.json');

export interface StackState {
  readonly pids: number[];
  readonly adminToken: string;
  readonly products: {
    readonly sneakers: string;
    readonly hat: string;
    readonly hatVariant: string;
    /** Fabric sold by length, 500 ₴/м with 50 m in stock (#374). */
    readonly fabric: string;
  };
}
