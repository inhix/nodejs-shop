import { CARD_PAYMENT_PROVIDERS } from '@shop/contracts';
import type { CardPaymentProvider } from '@shop/contracts';
import { errorReportSettings } from '@shop/error-reports';
import { z } from 'zod';

const proxyAddressSchema = z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]);

/**
 * Which proxies may set `X-Forwarded-For` (ADR 0014): a hop count (`1`) or a comma-separated
 * list of addresses and CIDR ranges (`10.0.0.0/16`). Unset: none, so the client IP is the
 * TCP peer and a forged header is ignored. "Trust everyone" is not accepted on purpose.
 */
export const trustProxySchema = z
  .string()
  .trim()
  .transform((value, context): number | string[] => {
    if (/^\d+$/.test(value)) return Number(value);
    const entries = value.split(',').map((entry) => entry.trim());
    for (const entry of entries) {
      if (!proxyAddressSchema.safeParse(entry).success) {
        context.addIssue({ code: 'custom', message: 'Expected a hop count or IPs/CIDR ranges' });
        return z.NEVER;
      }
    }
    return entries;
  });

/** The providers' official API hosts: the only ones production may talk to (#185 J2). */
export const OFFICIAL_PROVIDER_URLS = {
  MONOBANK_API_URL: 'https://api.monobank.ua',
  LIQPAY_API_URL: 'https://www.liqpay.ua',
  NOVA_POSHTA_API_URL: 'https://api.novaposhta.ua',
  CHECKBOX_API_URL: 'https://api.checkbox.ua',
  ANTHROPIC_API_URL: 'https://api.anthropic.com',
  GITHUB_API_URL: 'https://api.github.com',
  TELEGRAM_API_URL: 'https://api.telegram.org',
} as const;

/**
 * The order-token key for development and tests: public, in this file, so production refuses it
 * (#182 H3). Built from readable text, so it is plainly not a secret.
 */
export const DEV_ORDER_TOKEN_KEY = Buffer.from('dev-only-order-token-key-32bytes').toString(
  'base64',
);

/** The second-factor key for development and tests, refused in production for the same reason. */
export const DEV_SECOND_FACTOR_KEY = Buffer.from('dev-only-second-factor-key-32byt').toString(
  'base64',
);

/** What the shop is called when SHOP_NAME_UK is unset. */
export const DEFAULT_SHOP_NAME = 'Магазин';

/** The reply address with Mailpit when SUPPORT_EMAIL is unset: nothing sent there leaves it. */
export const DEV_SUPPORT_EMAIL = 'support@shop.localhost';

/** LiqPay test keys start with this; they never move real money (docs/vendor/liqpay). */
const LIQPAY_SANDBOX_PREFIX = 'sandbox_';

/**
 * Whether a URL is one the outside world can reach safely: `https`, and not this machine. Used
 * for the addresses providers send webhooks and customers to (#185 J2).
 */
export function isPublicHttpsUrl(url: string): boolean {
  const { protocol } = new URL(url);
  // `new URL` writes IPv4 in any form (`127.1`, `2130706433`) as a dotted quad and IPv6
  // compressed (`[::ffff:127.0.0.1]` → `[::ffff:7f00:1]`), but keeps a trailing dot (#198 L16).
  const hostname = new URL(url).hostname.replace(/\.$/, '');
  const loopback =
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '0.0.0.0' ||
    /^127\.\d+\.\d+\.\d+$/.test(hostname) ||
    hostname === '[::1]' ||
    hostname === '[::]' ||
    // IPv4-mapped: 127.0.0.0/8 and 0.0.0.0.
    /^\[::ffff:(7f[\da-f]{2}:[\da-f]{1,4}|0:0)\]$/.test(hostname);
  return protocol === 'https:' && !loopback;
}

/** The shop's sender on waybills (#249): all set, or none. */
const SENDER_FIELDS = [
  'NOVA_POSHTA_SENDER_REF',
  'NOVA_POSHTA_SENDER_CONTACT_REF',
  'NOVA_POSHTA_SENDER_CITY_REF',
  'NOVA_POSHTA_SENDER_ADDRESS_REF',
  'NOVA_POSHTA_SENDER_PHONE',
] as const;

/** 32 bytes, base64: an AES-256 key. */
const encryptionKeySchema = z
  .base64()
  .refine((value) => Buffer.from(value, 'base64').length === 32, 'Expected 32 bytes');

/** An optional setting for which `NAME=` in the file means the same as no line at all. */
function emptyAsUnset<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => (value === '' ? undefined : value), schema.optional());
}

export const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // Which shop a server with NODE_ENV=production is (#625); without effect elsewhere. Staging takes
  // test payments and test receipts only, and keeps every other production rule. Unset: the real shop.
  SHOP_ENV: z.enum(['production', 'staging']).default('production'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Required, no defaults: a missing connection string must stop the app at boot.
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  // Scalar API reference at /docs. Unset: on in development only (see appConfigSchema).
  API_DOCS_ENABLED: z.stringbool({ truthy: ['true', '1'], falsy: ['false', '0'] }).optional(),
  TRUST_PROXY: trustProxySchema.optional(),
  // Object storage for product images (ADR 0015): S3 in AWS, SeaweedFS locally.
  S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
  S3_REGION: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/),
  // The local emulator's address. Unset in AWS, where the SDK finds S3 itself.
  S3_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
  // Local keys for the emulator. Unset in AWS, where the ECS task role signs requests.
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  // Where customers load images from: CloudFront in AWS. An image's URL is this plus its key.
  ASSETS_BASE_URL: z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, '')),
  // Card payments (ADR 0019, #169). The providers customers may choose, comma-separated, e.g.
  // `monobank`; unset or empty: card payments are off. Each enabled provider needs its
  // credentials, and card payments need both URLs (checked below).
  CARD_PAYMENT_PROVIDERS: z
    .string()
    .default('')
    .transform((value, context): CardPaymentProvider[] => {
      const names = value
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name !== '');
      const parsed = z.array(z.enum(CARD_PAYMENT_PROVIDERS)).safeParse(names);
      if (!parsed.success) {
        context.addIssue({ code: 'custom', message: 'Unknown payment provider' });
        return z.NEVER;
      }
      return [...new Set(parsed.data)];
    }),
  // monobank acquiring: a merchant (or test) token from api.monobank.ua. Never logged.
  MONOBANK_TOKEN: z.string().min(1).optional(),
  // Tests and local runs point this at a fake server; production must keep the default (below).
  MONOBANK_API_URL: z
    .url({ protocol: /^https?$/ })
    .default(OFFICIAL_PROVIDER_URLS.MONOBANK_API_URL)
    .transform((url) => url.replace(/\/+$/, '')),
  // LiqPay: the shop's key pair from its LiqPay company (test keys start with sandbox_). The
  // private key signs every payment and callback: never logged, never sent to a browser.
  LIQPAY_PUBLIC_KEY: z.string().min(1).optional(),
  LIQPAY_PRIVATE_KEY: z.string().min(1).optional(),
  // Tests and local runs point this at a fake server; production must keep the default (below).
  LIQPAY_API_URL: z
    .url({ protocol: /^https?$/ })
    .default(OFFICIAL_PROVIDER_URLS.LIQPAY_API_URL)
    .transform((url) => url.replace(/\/+$/, '')),
  // Nova Poshta (ADR 0020): the API key from the business cabinet. It travels in request bodies,
  // which are never logged. Unset: the directory sync is off (development, tests); production
  // requires it (below).
  NOVA_POSHTA_API_KEY: z.string().min(1).optional(),
  // The shop as sender on waybills (#249): references from the shop's Nova Poshta account,
  // printed by `pnpm --filter @shop/api shipping:sender-refs`. Waybills need all five.
  NOVA_POSHTA_SENDER_REF: z.string().min(1).optional(),
  NOVA_POSHTA_SENDER_CONTACT_REF: z.string().min(1).optional(),
  NOVA_POSHTA_SENDER_CITY_REF: z.string().min(1).optional(),
  // The sending branch's warehouse ref.
  NOVA_POSHTA_SENDER_ADDRESS_REF: z.string().min(1).optional(),
  NOVA_POSHTA_SENDER_PHONE: z
    .string()
    .regex(/^\+380\d{9}$/, 'E.164, e.g. +380501234567')
    .optional(),
  // Tests point this at a fake server; production must keep the default (below).
  NOVA_POSHTA_API_URL: z
    .url({ protocol: /^https?$/ })
    .default(OFFICIAL_PROVIDER_URLS.NOVA_POSHTA_API_URL)
    .transform((url) => url.replace(/\/+$/, '')),
  // Checkbox (ADR 0021): the cash register's license key and its cashier's PIN, from the Checkbox
  // cabinet. Both are credentials, never logged. Unset: no fiscal receipts (development, tests);
  // production requires them (below). A test register outside production, a real one in it.
  CHECKBOX_LICENSE_KEY: z.string().min(1).optional(),
  CHECKBOX_CASHIER_PIN: z.string().min(1).optional(),
  // Tax rate codes of the register for every receipt line, comma-separated (e.g. `8`), or empty
  // when the goods are not taxable (#259, decision 5). Production must set it, even empty.
  CHECKBOX_TAX_CODES: z
    .string()
    .optional()
    .transform((value, context) => {
      if (value === undefined) return undefined;
      const codes = value
        .split(',')
        .map((code) => code.trim())
        .filter((code) => code !== '');
      if (!codes.every((code) => /^\d{1,3}$/.test(code))) {
        context.addIssue({ code: 'custom', message: 'Expected tax codes like 1,8 (or empty)' });
        return z.NEVER;
      }
      return [...new Set(codes.map(Number))];
    }),
  // COD receipts through Checkbox's Nova Poshta waybill flow (#303). Works only on a real register
  // with the option on and a Nova Poshta key in the Checkbox cabinet; production must say (below).
  CHECKBOX_COD_RECEIPTS: z.stringbool({ truthy: ['true', '1'], falsy: ['false', '0'] }).optional(),
  // Tests point this at a fake server; production must keep the default (below).
  CHECKBOX_API_URL: z
    .url({ protocol: /^https?$/ })
    .default(OFFICIAL_PROVIDER_URLS.CHECKBOX_API_URL)
    .transform((url) => url.replace(/\/+$/, '')),
  // The staff's helper in the admin (ADR 0038): an Anthropic API key, never logged. Unset: no
  // helper, in production too; nothing else depends on it.
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  // Tests and local runs point this at a fake server; production must keep the default (below).
  ANTHROPIC_API_URL: z
    .url({ protocol: /^https?$/ })
    .default(OFFICIAL_PROVIDER_URLS.ANTHROPIC_API_URL)
    .transform((url) => url.replace(/\/+$/, '')),
  // Requests to the developer (ADR 0039): the repository whose issues they become, and a token
  // that may only write its issues, never logged. Both or neither; unset: no requests.
  REQUESTS_GITHUB_REPOSITORY: z
    .string()
    .regex(/^[A-Za-z0-9-]+\/[\w.-]+$/, 'Expected owner/name')
    .optional(),
  REQUESTS_GITHUB_TOKEN: z.string().min(1).optional(),
  GITHUB_API_URL: z
    .url({ protocol: /^https?$/ })
    .default(OFFICIAL_PROVIDER_URLS.GITHUB_API_URL)
    .transform((url) => url.replace(/\/+$/, '')),
  // Alerts to the staff's Telegram group (ADR 0057): the bot's token, never logged, and the group's
  // ID. Unset: no alerts, only emails. The token alone is fine: it is needed first, to find the
  // group (docs/runbooks/telegram-alerts.md).
  TELEGRAM_BOT_TOKEN: emptyAsUnset(z.string().regex(/^\d+:[\w-]+$/)),
  TELEGRAM_STAFF_CHAT_ID: emptyAsUnset(
    z
      .string()
      .regex(/^-\d{1,16}$/)
      .transform(Number)
      .pipe(z.int()),
  ),
  TELEGRAM_API_URL: z
    .url({ protocol: /^https?$/ })
    .default(OFFICIAL_PROVIDER_URLS.TELEGRAM_API_URL)
    .transform((url) => url.replace(/\/+$/, '')),
  // The admin's public address, for links in alerts to staff. Unset: alerts have no link.
  ADMIN_URL: emptyAsUnset(
    z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, '')),
  ),
  // The shop's own name (#666), as in the storefront: in alerts to staff, in their sign-in code app,
  // and as the sender of emails unless EMAIL_FROM_NAME says otherwise. Empty counts as unset.
  SHOP_NAME_UK: z
    .string()
    .trim()
    .max(40)
    .regex(/^\P{Cc}*$/u)
    .optional()
    .transform((value) => (value === '' ? undefined : value)),
  // Email (ADR 0023): `ses` in production and staging, `mailpit` in development (Docker Compose),
  // unset for none (tests). The From address must be verified in SES; links go to STOREFRONT_URL.
  EMAIL_SENDER: z.enum(['ses', 'mailpit']).optional(),
  EMAIL_FROM: z.email().optional(),
  EMAIL_FROM_NAME: z.string().trim().min(1).max(100).optional(),
  // The shop's support address: the reply address of every email (#476 U3), because customers are
  // told to answer. SES needs it; with Mailpit, unset means DEV_SUPPORT_EMAIL.
  SUPPORT_EMAIL: z.email().optional(),
  // Where alerts about money problems go (excess payments, refused refunds, failed receipts;
  // #265). Production requires it; unset elsewhere sends no alerts.
  STAFF_ALERT_EMAIL: z.email().optional(),
  // Mailpit's HTTP API (development only).
  MAILPIT_URL: z
    .url({ protocol: /^https?$/ })
    .default('http://127.0.0.1:8025')
    .transform((url) => url.replace(/\/+$/, '')),
  // SES v2: the region of the verified identity, and the configuration set for bounce and
  // complaint events once it exists (Phase 8). Credentials come from the ECS task role.
  SES_REGION: z
    .string()
    .regex(/^[a-z]{2}(-[a-z]+)+-\d$/)
    .default('eu-central-1'),
  SES_CONFIGURATION_SET: z.string().min(1).optional(),
  // Encrypts guest order tokens kept for repeated checkouts (#182 H3): 32 random bytes, base64
  // (`openssl rand -base64 32`). Never logged. Production must set its own (`parseConfig`): the
  // API seals tokens, the worker opens them for the guest's order email (#263, decision 2).
  ORDER_TOKEN_KEY: encryptionKeySchema.default(DEV_ORDER_TOKEN_KEY),
  // The key before the last rotation, so tokens it sealed still open (#198 L3). Unset otherwise.
  ORDER_TOKEN_KEY_PREVIOUS: encryptionKeySchema.optional(),
  // Encrypts the staff's authenticator secrets (ADR 0037): 32 random bytes, base64. Its own key,
  // so a leak of the other one does not expose them. Production must set it (`parseConfig`).
  SECOND_FACTOR_KEY: encryptionKeySchema.default(DEV_SECOND_FACTOR_KEY),
  // The key before the last rotation, until `reseal-second-factors` says it can go (#477 V7).
  SECOND_FACTOR_KEY_PREVIOUS: encryptionKeySchema.optional(),
  // Where providers send webhooks: this API's public address, e.g. https://api.example.ua.
  PUBLIC_API_URL: z
    .url({ protocol: /^https?$/ })
    .transform((url) => url.replace(/\/+$/, ''))
    .optional(),
  // Where a customer returns after paying: the storefront's public address.
  STOREFRONT_URL: z
    .url({ protocol: /^https?$/ })
    .transform((url) => url.replace(/\/+$/, ''))
    .optional(),
  // Unexpected errors go there (ADR 0046).
  ...errorReportSettings,
  // Lets the worker tell the storefront what staff changed (#643); the storefront has the same
  // value. Unset, changes show within five minutes.
  STOREFRONT_REFRESH_SECRET: z.string().min(32).optional(),
});

/** The validated environment, with defaults that depend on other variables resolved. */
export const appConfigSchema = configSchema
  .refine(
    (config) =>
      (config.S3_ACCESS_KEY_ID === undefined) === (config.S3_SECRET_ACCESS_KEY === undefined),
    { path: ['S3_SECRET_ACCESS_KEY'], error: 'Set both S3 keys or neither' },
  )
  .refine(
    (config) => config.CARD_PAYMENT_PROVIDERS.length === 0 || config.PUBLIC_API_URL !== undefined,
    { path: ['PUBLIC_API_URL'], error: 'Card payments need PUBLIC_API_URL for webhooks' },
  )
  .refine(
    (config) => config.CARD_PAYMENT_PROVIDERS.length === 0 || config.STOREFRONT_URL !== undefined,
    { path: ['STOREFRONT_URL'], error: 'Card payments need STOREFRONT_URL to return to' },
  )
  .refine(
    (config) =>
      !config.CARD_PAYMENT_PROVIDERS.includes('monobank') || config.MONOBANK_TOKEN !== undefined,
    { path: ['MONOBANK_TOKEN'], error: 'monobank is enabled but has no token' },
  )
  .refine(
    (config) =>
      !config.CARD_PAYMENT_PROVIDERS.includes('liqpay') ||
      (config.LIQPAY_PUBLIC_KEY !== undefined && config.LIQPAY_PRIVATE_KEY !== undefined),
    { path: ['LIQPAY_PRIVATE_KEY'], error: 'liqpay is enabled but lacks its key pair' },
  )
  // Production guards (#185 J2): an operator mistake here costs money, so refuse to boot.
  // monobank's webhook signing key comes from MONOBANK_API_URL, and LiqPay's card form posts to
  // LIQPAY_API_URL: any other host could mark orders paid or see card entry.
  .refine(
    (config) =>
      config.NODE_ENV !== 'production' ||
      config.MONOBANK_API_URL === OFFICIAL_PROVIDER_URLS.MONOBANK_API_URL,
    { path: ['MONOBANK_API_URL'], error: 'Production must use monobank’s official API' },
  )
  .refine(
    (config) =>
      config.NODE_ENV !== 'production' ||
      config.LIQPAY_API_URL === OFFICIAL_PROVIDER_URLS.LIQPAY_API_URL,
    { path: ['LIQPAY_API_URL'], error: 'Production must use LiqPay’s official API' },
  )
  // Checkout needs the branch directory, which only the key can fill (#241, decision 7).
  .refine(
    (config) => config.NODE_ENV !== 'production' || config.NOVA_POSHTA_API_KEY !== undefined,
    {
      path: ['NOVA_POSHTA_API_KEY'],
      error: 'Production needs a Nova Poshta API key',
    },
  )
  // Waybills need the whole sender, or none of it (#249).
  .refine(
    (config) => {
      const set = SENDER_FIELDS.filter((name) => config[name] !== undefined).length;
      return set === 0 || set === SENDER_FIELDS.length;
    },
    { path: ['NOVA_POSHTA_SENDER_REF'], error: 'Set every NOVA_POSHTA_SENDER_* or none' },
  )
  .refine(
    (config) =>
      config.NODE_ENV !== 'production' || SENDER_FIELDS.every((name) => config[name] !== undefined),
    { path: ['NOVA_POSHTA_SENDER_REF'], error: 'Production needs the Nova Poshta sender' },
  )
  .refine(
    (config) =>
      config.NODE_ENV !== 'production' ||
      config.NOVA_POSHTA_API_URL === OFFICIAL_PROVIDER_URLS.NOVA_POSHTA_API_URL,
    { path: ['NOVA_POSHTA_API_URL'], error: 'Production must use Nova Poshta’s official API' },
  )
  // Fiscal receipts (ADR 0021, #259): both credentials or neither; production needs them, the
  // official host, and an explicit decision on tax codes.
  .refine(
    (config) =>
      (config.CHECKBOX_LICENSE_KEY === undefined) === (config.CHECKBOX_CASHIER_PIN === undefined),
    {
      path: ['CHECKBOX_CASHIER_PIN'],
      error: 'Set CHECKBOX_LICENSE_KEY and CHECKBOX_CASHIER_PIN together',
    },
  )
  .refine(
    (config) => config.NODE_ENV !== 'production' || config.CHECKBOX_LICENSE_KEY !== undefined,
    { path: ['CHECKBOX_LICENSE_KEY'], error: 'Production needs a Checkbox cash register' },
  )
  .refine(
    (config) => config.NODE_ENV !== 'production' || config.CHECKBOX_COD_RECEIPTS !== undefined,
    {
      path: ['CHECKBOX_COD_RECEIPTS'],
      error: 'Production must set CHECKBOX_COD_RECEIPTS (true once the Checkbox cabinet is set up)',
    },
  )
  .refine((config) => config.NODE_ENV !== 'production' || config.CHECKBOX_TAX_CODES !== undefined, {
    path: ['CHECKBOX_TAX_CODES'],
    error: 'Production must set CHECKBOX_TAX_CODES (empty if not taxable)',
  })
  .refine(
    (config) =>
      config.NODE_ENV !== 'production' ||
      config.CHECKBOX_API_URL === OFFICIAL_PROVIDER_URLS.CHECKBOX_API_URL,
    { path: ['CHECKBOX_API_URL'], error: 'Production must use Checkbox’s official API' },
  )
  .refine(
    (config) =>
      config.NODE_ENV !== 'production' ||
      config.ANTHROPIC_API_URL === OFFICIAL_PROVIDER_URLS.ANTHROPIC_API_URL,
    { path: ['ANTHROPIC_API_URL'], error: 'Production must use Anthropic’s official API' },
  )
  .refine(
    (config) =>
      (config.REQUESTS_GITHUB_REPOSITORY === undefined) ===
      (config.REQUESTS_GITHUB_TOKEN === undefined),
    {
      path: ['REQUESTS_GITHUB_TOKEN'],
      error: 'Set REQUESTS_GITHUB_REPOSITORY and REQUESTS_GITHUB_TOKEN together, or neither',
    },
  )
  .refine(
    (config) =>
      config.NODE_ENV !== 'production' ||
      config.GITHUB_API_URL === OFFICIAL_PROVIDER_URLS.GITHUB_API_URL,
    { path: ['GITHUB_API_URL'], error: 'Production must use GitHub’s official API' },
  )
  .refine(
    (config) =>
      config.TELEGRAM_STAFF_CHAT_ID === undefined || config.TELEGRAM_BOT_TOKEN !== undefined,
    { path: ['TELEGRAM_BOT_TOKEN'], error: 'TELEGRAM_STAFF_CHAT_ID needs the bot’s token' },
  )
  .refine(
    (config) =>
      config.NODE_ENV !== 'production' ||
      config.TELEGRAM_API_URL === OFFICIAL_PROVIDER_URLS.TELEGRAM_API_URL,
    { path: ['TELEGRAM_API_URL'], error: 'Production must use Telegram’s official API' },
  )
  .refine(
    (config) =>
      config.NODE_ENV !== 'production' ||
      config.ADMIN_URL === undefined ||
      isPublicHttpsUrl(config.ADMIN_URL),
    { path: ['ADMIN_URL'], error: 'Production needs a public https address' },
  )
  // Email (ADR 0023, #263): a sender needs a From address and the storefront for its links;
  // production sends through SES only.
  .refine((config) => config.EMAIL_SENDER === undefined || config.EMAIL_FROM !== undefined, {
    path: ['EMAIL_FROM'],
    error: 'EMAIL_SENDER needs EMAIL_FROM',
  })
  .refine((config) => config.EMAIL_SENDER !== 'ses' || config.SUPPORT_EMAIL !== undefined, {
    path: ['SUPPORT_EMAIL'],
    error: 'Emails need SUPPORT_EMAIL as their reply address',
  })
  .refine(
    (config) =>
      config.STOREFRONT_REFRESH_SECRET === undefined || config.STOREFRONT_URL !== undefined,
    { path: ['STOREFRONT_URL'], error: 'Refreshing the storefront needs its STOREFRONT_URL' },
  )
  .refine((config) => config.EMAIL_SENDER === undefined || config.STOREFRONT_URL !== undefined, {
    path: ['STOREFRONT_URL'],
    error: 'Emails need STOREFRONT_URL for their links',
  })
  .refine((config) => config.NODE_ENV !== 'production' || config.EMAIL_SENDER === 'ses', {
    path: ['EMAIL_SENDER'],
    error: 'Production sends email through SES',
  })
  .refine((config) => config.NODE_ENV !== 'production' || config.STAFF_ALERT_EMAIL !== undefined, {
    path: ['STAFF_ALERT_EMAIL'],
    error: 'Production needs STAFF_ALERT_EMAIL for money alerts',
  })
  .refine(
    (config) =>
      config.NODE_ENV !== 'production' ||
      [config.LIQPAY_PUBLIC_KEY, config.LIQPAY_PRIVATE_KEY].every(
        (key) =>
          key === undefined ||
          key.startsWith(LIQPAY_SANDBOX_PREFIX) === (config.SHOP_ENV === 'staging'),
      ),
    {
      path: ['LIQPAY_PUBLIC_KEY'],
      error: 'LiqPay needs sandbox keys on staging and real ones in production',
    },
  )
  // Client IP (ADR 0024, #136): unset, every customer behind Next.js shares one rate limit. A hop
  // count trusts the ALB's hop for direct callers too (webhooks), so they could forge their IP. A
  // `/0` range trusts everyone, so any client could (#427 O5).
  .refine(
    ({ NODE_ENV, TRUST_PROXY }) =>
      NODE_ENV !== 'production' ||
      (Array.isArray(TRUST_PROXY) && !TRUST_PROXY.some((entry) => entry.endsWith('/0'))),
    {
      path: ['TRUST_PROXY'],
      error: 'Production needs TRUST_PROXY as the Next.js and ALB addresses or CIDR ranges',
    },
  )
  .refine(
    (config) =>
      config.NODE_ENV !== 'production' ||
      config.PUBLIC_API_URL === undefined ||
      isPublicHttpsUrl(config.PUBLIC_API_URL),
    { path: ['PUBLIC_API_URL'], error: 'Production needs a public https address' },
  )
  .refine(
    (config) =>
      config.NODE_ENV !== 'production' ||
      config.STOREFRONT_URL === undefined ||
      isPublicHttpsUrl(config.STOREFRONT_URL),
    { path: ['STOREFRONT_URL'], error: 'Production needs a public https address' },
  )
  .refine(
    (config) => config.NODE_ENV !== 'production' || isPublicHttpsUrl(config.ASSETS_BASE_URL),
    { path: ['ASSETS_BASE_URL'], error: 'Production needs a public https address' },
  )
  .transform((config) => ({
    ...config,
    // Not a schema default: a shop that sends real email must name its own address.
    ...(config.EMAIL_SENDER === 'mailpit' && {
      SUPPORT_EMAIL: config.SUPPORT_EMAIL ?? DEV_SUPPORT_EMAIL,
    }),
    API_DOCS_ENABLED: config.API_DOCS_ENABLED ?? config.NODE_ENV === 'development',
  }));

export type AppConfig = z.infer<typeof appConfigSchema>;

/** Whether this is the real shop, where payments and receipts are real. */
export function isRealShop(config: Pick<AppConfig, 'NODE_ENV' | 'SHOP_ENV'>): boolean {
  return config.NODE_ENV === 'production' && config.SHOP_ENV === 'production';
}

/** The migration runner talks to Postgres only, so it does not require the rest. */
export const migrationConfigSchema = configSchema.pick({ DATABASE_URL: true, LOG_LEVEL: true });

export type MigrationConfig = z.infer<typeof migrationConfigSchema>;

/** `telegram:setup` only, which runs before the rest is set up. */
export const telegramSettingsSchema = configSchema.pick({
  TELEGRAM_BOT_TOKEN: true,
  TELEGRAM_STAFF_CHAT_ID: true,
  TELEGRAM_API_URL: true,
  ADMIN_URL: true,
});

/** `reseal-second-factors` only: no default key, so it can never encrypt with the public one. */
const secondFactorKeysSchema = z.object({
  SECOND_FACTOR_KEY: encryptionKeySchema.refine((key) => key !== DEV_SECOND_FACTOR_KEY),
  SECOND_FACTOR_KEY_PREVIOUS: encryptionKeySchema.optional(),
});

/** Thrown when the environment is invalid. Lists variable names and reasons, never values. */
export class ConfigValidationError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid configuration:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
    this.name = 'ConfigValidationError';
  }
}

type Env = Readonly<Record<string, string | undefined>>;

export function parseConfig(env: Env): AppConfig {
  const config = parseEnv(appConfigSchema, env);
  // Production needs its own order-token key (#182 H3): the API seals guest tokens and, since
  // #263, the worker opens them for the guest's order email.
  if (config.NODE_ENV === 'production' && config.ORDER_TOKEN_KEY === DEV_ORDER_TOKEN_KEY) {
    throw new ConfigValidationError(['ORDER_TOKEN_KEY: custom']);
  }
  if (config.NODE_ENV === 'production' && config.SECOND_FACTOR_KEY === DEV_SECOND_FACTOR_KEY) {
    throw new ConfigValidationError(['SECOND_FACTOR_KEY: custom']);
  }
  return config;
}

export function parseMigrationConfig(env: Env): MigrationConfig {
  return parseEnv(migrationConfigSchema, env);
}

export function parseSecondFactorKeys(env: Env): z.infer<typeof secondFactorKeysSchema> {
  return parseEnv(secondFactorKeysSchema, env);
}

function parseEnv<T extends z.ZodType>(schema: T, env: Env): z.infer<T> {
  const result = schema.safeParse(env);
  if (!result.success) {
    // Only the variable name and issue code: Zod messages can echo the received value.
    throw new ConfigValidationError(
      result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.code}`),
    );
  }
  return result.data;
}
