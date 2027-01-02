import { describe, expect, it } from 'vitest';

import {
  ConfigValidationError,
  DEV_ORDER_TOKEN_KEY,
  DEV_SECOND_FACTOR_KEY,
  DEV_SUPPORT_EMAIL,
  isPublicHttpsUrl,
  isRealShop,
  parseConfig,
  parseMigrationConfig,
} from './config.js';

/** A production-shaped order-token key: 32 bytes, not the public development one. */
const LIVE_ORDER_TOKEN_KEY = Buffer.alloc(32, 7).toString('base64');
const LIVE_SECOND_FACTOR_KEY = Buffer.alloc(32, 8).toString('base64');

/** The shop's Nova Poshta sender (#249): production needs all of it. */
const SENDER = {
  NOVA_POSHTA_SENDER_REF: 'sender-ref',
  NOVA_POSHTA_SENDER_CONTACT_REF: 'contact-ref',
  NOVA_POSHTA_SENDER_CITY_REF: 'city-ref',
  NOVA_POSHTA_SENDER_ADDRESS_REF: 'branch-ref',
  NOVA_POSHTA_SENDER_PHONE: '+380501234567',
};

const EMAIL = {
  EMAIL_SENDER: 'ses',
  EMAIL_FROM: 'no-reply@shop.example.ua',
  SUPPORT_EMAIL: 'help@shop.example.ua',
  STOREFRONT_URL: 'https://shop.example.ua',
  STAFF_ALERT_EMAIL: 'staff@shop.example.ua',
};

/** The Next.js and ALB subnets (ADR 0024): production needs them as ranges, not a hop count. */
const PROXIES = { TRUST_PROXY: '10.0.0.0/16' };

const CHECKBOX = {
  CHECKBOX_LICENSE_KEY: 'live-license-secret',
  CHECKBOX_CASHIER_PIN: 'live-pin-secret',
  CHECKBOX_TAX_CODES: '',
  CHECKBOX_COD_RECEIPTS: 'false',
};

const REQUIRED = {
  DATABASE_URL: 'postgres://shop:secret-password@127.0.0.1:5432/shop',
  REDIS_URL: 'redis://127.0.0.1:6379',
  S3_BUCKET: 'shop-media',
  S3_REGION: 'eu-central-1',
  ASSETS_BASE_URL: 'https://media.example.com',
};

function validationErrorFor(env: Record<string, string | undefined>): ConfigValidationError {
  try {
    parseConfig(env);
  } catch (error) {
    if (error instanceof ConfigValidationError) return error;
    throw error;
  }
  throw new Error('Expected parseConfig to throw ConfigValidationError');
}

describe('card payment config (#169)', () => {
  const PAYMENTS = {
    ...REQUIRED,
    CARD_PAYMENT_PROVIDERS: 'monobank',
    MONOBANK_TOKEN: 'test-token',
    PUBLIC_API_URL: 'https://api.example.ua/',
    STOREFRONT_URL: 'https://shop.example.ua',
  };

  it('reads the enabled providers and trims the URLs', () => {
    expect(
      parseConfig({ ...PAYMENTS, CARD_PAYMENT_PROVIDERS: ' monobank , monobank ' }),
    ).toMatchObject({
      CARD_PAYMENT_PROVIDERS: ['monobank'],
      PUBLIC_API_URL: 'https://api.example.ua',
    });
  });

  it('turns card payments off when no provider is listed, needing nothing else', () => {
    expect(parseConfig({ ...REQUIRED, CARD_PAYMENT_PROVIDERS: '' }).CARD_PAYMENT_PROVIDERS).toEqual(
      [],
    );
  });

  it.each([
    ['MONOBANK_TOKEN', 'MONOBANK_TOKEN: custom'],
    ['PUBLIC_API_URL', 'PUBLIC_API_URL: custom'],
    ['STOREFRONT_URL', 'STOREFRONT_URL: custom'],
  ])('refuses to start with monobank enabled but no %s', (name, issue) => {
    const env = Object.fromEntries(Object.entries(PAYMENTS).filter(([key]) => key !== name));
    expect(validationErrorFor(env).issues).toContain(issue);
  });

  it('refuses an unknown provider', () => {
    expect(validationErrorFor({ ...PAYMENTS, CARD_PAYMENT_PROVIDERS: 'paypal' }).issues).toContain(
      'CARD_PAYMENT_PROVIDERS: custom',
    );
  });

  it('enables LiqPay with both keys, and refuses it with either missing (#177)', () => {
    const liqpay = {
      ...PAYMENTS,
      CARD_PAYMENT_PROVIDERS: 'monobank,liqpay',
      LIQPAY_PUBLIC_KEY: 'sandbox_public',
      LIQPAY_PRIVATE_KEY: 'sandbox_private_secret',
    };
    expect(parseConfig(liqpay)).toMatchObject({
      CARD_PAYMENT_PROVIDERS: ['monobank', 'liqpay'],
      LIQPAY_API_URL: 'https://www.liqpay.ua',
    });
    for (const name of ['LIQPAY_PUBLIC_KEY', 'LIQPAY_PRIVATE_KEY']) {
      const env = Object.fromEntries(Object.entries(liqpay).filter(([key]) => key !== name));
      const error = validationErrorFor(env);
      expect(error.issues).toContain('LIQPAY_PRIVATE_KEY: custom');
      expect(error.message).not.toContain('sandbox_private_secret');
    }
  });

  it('never puts the token in an error', () => {
    const error = validationErrorFor({ ...PAYMENTS, MONOBANK_TOKEN: '' });
    expect(error.message).not.toContain('test-token');
  });
});

describe('production guards (#185 J2)', () => {
  const PRODUCTION = {
    ...REQUIRED,
    ...EMAIL,
    ...PROXIES,
    NODE_ENV: 'production',
    ORDER_TOKEN_KEY: LIVE_ORDER_TOKEN_KEY,
    SECOND_FACTOR_KEY: LIVE_SECOND_FACTOR_KEY,
    CARD_PAYMENT_PROVIDERS: 'monobank,liqpay',
    MONOBANK_TOKEN: 'live-token',
    LIQPAY_PUBLIC_KEY: 'i00000000000',
    LIQPAY_PRIVATE_KEY: 'live-private-secret',
    PUBLIC_API_URL: 'https://api.example.ua',
    STOREFRONT_URL: 'https://shop.example.ua',
    NOVA_POSHTA_API_KEY: 'live-nova-poshta-secret',
    ...SENDER,
    ...CHECKBOX,
  };

  it('starts with the official provider hosts, live keys and public https addresses', () => {
    expect(parseConfig(PRODUCTION)).toMatchObject({
      MONOBANK_API_URL: 'https://api.monobank.ua',
      LIQPAY_API_URL: 'https://www.liqpay.ua',
      NOVA_POSHTA_API_URL: 'https://api.novaposhta.ua',
    });
    // The official hosts may also be spelled out, with a trailing slash.
    expect(() =>
      parseConfig({
        ...PRODUCTION,
        MONOBANK_API_URL: 'https://api.monobank.ua/',
        LIQPAY_API_URL: 'https://www.liqpay.ua',
      }),
    ).not.toThrow();
  });

  it.each([
    ['MONOBANK_API_URL', 'http://127.0.0.1:3009/monobank'],
    ['MONOBANK_API_URL', 'http://api.monobank.ua'],
    ['MONOBANK_API_URL', 'https://api.monobank.ua.example.com'],
    ['LIQPAY_API_URL', 'http://127.0.0.1:3009/liqpay'],
    ['LIQPAY_API_URL', 'https://liqpay.example.com'],
    ['NOVA_POSHTA_API_URL', 'http://127.0.0.1:3010'],
    ['NOVA_POSHTA_API_URL', 'https://api.novaposhta.ua.example.com'],
    ['CHECKBOX_API_URL', 'http://127.0.0.1:3011'],
    ['ANTHROPIC_API_URL', 'http://127.0.0.1:3011'],
    ['ANTHROPIC_API_URL', 'https://api.anthropic.com.example.com'],
    ['GITHUB_API_URL', 'http://127.0.0.1:3012'],
    ['TELEGRAM_API_URL', 'http://127.0.0.1:3014'],
    ['ADMIN_URL', 'http://admin.example.ua'],
    ['ADMIN_URL', 'https://127.0.0.1:3002'],
    ['CHECKBOX_API_URL', 'https://api.checkbox.ua.example.com'],
    ['LIQPAY_PUBLIC_KEY', 'sandbox_i00000000000'],
    ['LIQPAY_PRIVATE_KEY', 'sandbox_private_secret'],
    ['PUBLIC_API_URL', 'http://api.example.ua'],
    ['PUBLIC_API_URL', 'https://127.0.0.1:3000'],
    ['PUBLIC_API_URL', 'https://localhost'],
    ['STOREFRONT_URL', 'http://127.0.0.1:3001'],
    ['STOREFRONT_URL', 'https://[::1]:3001'],
    ['ASSETS_BASE_URL', 'http://media.example.ua'],
    ['ASSETS_BASE_URL', 'https://127.0.0.1:8333/shop-media'],
    ['STOREFRONT_URL', 'https://shop.localhost'],
    // #198 L16: other spellings of this machine.
    ['PUBLIC_API_URL', 'https://localhost.'],
    ['PUBLIC_API_URL', 'https://127.1'],
    ['PUBLIC_API_URL', 'https://[::]'],
    ['PUBLIC_API_URL', 'https://[::ffff:127.0.0.1]'],
    ['PUBLIC_API_URL', 'https://[::ffff:7f00:1]'],
    ['STOREFRONT_URL', 'https://shop.localhost.'],
    ['STOREFRONT_URL', 'https://[::ffff:0.0.0.0]'],
  ])('refuses to start in production with %s=%s', (name, value) => {
    const error = validationErrorFor({ ...PRODUCTION, [name]: value });
    const path = name === 'LIQPAY_PRIVATE_KEY' ? 'LIQPAY_PUBLIC_KEY' : name;
    expect(error.issues).toEqual([`${path}: custom`]);
    expect(error.message).not.toContain('secret');
  });

  describe('on staging (#625)', () => {
    const STAGING = {
      ...PRODUCTION,
      SHOP_ENV: 'staging',
      LIQPAY_PUBLIC_KEY: 'sandbox_i00000000000',
      LIQPAY_PRIVATE_KEY: 'sandbox_private_secret',
    };

    it('starts with LiqPay sandbox keys, or without LiqPay', () => {
      expect(parseConfig(STAGING)).toMatchObject({ SHOP_ENV: 'staging' });
      expect(() =>
        parseConfig({
          ...STAGING,
          CARD_PAYMENT_PROVIDERS: 'monobank',
          LIQPAY_PUBLIC_KEY: undefined,
          LIQPAY_PRIVATE_KEY: undefined,
        }),
      ).not.toThrow();
    });

    it.each(['LIQPAY_PUBLIC_KEY', 'LIQPAY_PRIVATE_KEY'] as const)('refuses a real %s', (name) => {
      const error = validationErrorFor({ ...STAGING, [name]: PRODUCTION[name] });
      expect(error.issues).toEqual(['LIQPAY_PUBLIC_KEY: custom']);
    });

    it.each([
      ['MONOBANK_API_URL', 'https://monobank.example.com'],
      ['STOREFRONT_URL', 'http://shop.example.ua'],
      ['TRUST_PROXY', '1'],
      ['EMAIL_SENDER', 'mailpit'],
    ])('keeps the other production rules: refuses %s=%s', (name, value) => {
      expect(validationErrorFor({ ...STAGING, [name]: value }).issues).toEqual([`${name}: custom`]);
    });

    it('is never assumed: unset means the real shop, and a typo stops the start', () => {
      expect(parseConfig(PRODUCTION).SHOP_ENV).toBe('production');
      expect(validationErrorFor({ ...STAGING, SHOP_ENV: 'stagin' }).issues).toEqual([
        'SHOP_ENV: invalid_value',
      ]);
    });

    it('is not the real shop, and neither is a development machine', () => {
      expect(isRealShop(parseConfig(PRODUCTION))).toBe(true);
      expect(isRealShop(parseConfig(STAGING))).toBe(false);
      expect(isRealShop(parseConfig(REQUIRED))).toBe(false);
    });
  });

  it('refuses to start in production without a Nova Poshta API key (#241, decision 7)', () => {
    const withoutKey = Object.fromEntries(
      Object.entries(PRODUCTION).filter(([name]) => name !== 'NOVA_POSHTA_API_KEY'),
    );
    expect(validationErrorFor(withoutKey).issues).toEqual(['NOVA_POSHTA_API_KEY: custom']);
    // The worker too: it is the one that syncs the directory.
    expect(() => parseConfig(withoutKey)).toThrow(ConfigValidationError);
  });

  it('refuses the public development order-token key in production, set or by default (#182 H3)', () => {
    expect(
      validationErrorFor({ ...PRODUCTION, ORDER_TOKEN_KEY: DEV_ORDER_TOKEN_KEY }).issues,
    ).toEqual(['ORDER_TOKEN_KEY: custom']);
    const withoutKey = Object.fromEntries(
      Object.entries(PRODUCTION).filter(([name]) => name !== 'ORDER_TOKEN_KEY'),
    );
    expect(validationErrorFor(withoutKey).issues).toEqual(['ORDER_TOKEN_KEY: custom']);
  });

  it('refuses the public development second-factor key in production, set or by default (ADR 0037)', () => {
    expect(
      validationErrorFor({ ...PRODUCTION, SECOND_FACTOR_KEY: DEV_SECOND_FACTOR_KEY }).issues,
    ).toEqual(['SECOND_FACTOR_KEY: custom']);
    const withoutKey = Object.fromEntries(
      Object.entries(PRODUCTION).filter(([name]) => name !== 'SECOND_FACTOR_KEY'),
    );
    expect(validationErrorFor(withoutKey).issues).toEqual(['SECOND_FACTOR_KEY: custom']);
  });

  it('needs the order-token key in the worker too: it opens guest tokens for order emails (#263)', () => {
    const withoutKey = Object.fromEntries(
      Object.entries(PRODUCTION).filter(([name]) => name !== 'ORDER_TOKEN_KEY'),
    );
    expect(validationErrorFor(withoutKey).issues).toEqual(['ORDER_TOKEN_KEY: custom']);
  });

  it.each([
    ['without EMAIL_SENDER', { EMAIL_SENDER: undefined }, 'EMAIL_SENDER'],
    ['with Mailpit', { EMAIL_SENDER: 'mailpit' }, 'EMAIL_SENDER'],
    ['without SUPPORT_EMAIL (#476 U3)', { SUPPORT_EMAIL: undefined }, 'SUPPORT_EMAIL'],
    ['without STAFF_ALERT_EMAIL (#265)', { STAFF_ALERT_EMAIL: undefined }, 'STAFF_ALERT_EMAIL'],
  ])('refuses to start in production %s (#263)', (_case, change, path) => {
    const env = Object.fromEntries(
      Object.entries({ ...PRODUCTION, ...change }).filter(([, value]) => value !== undefined),
    ) as Record<string, string>;
    expect(validationErrorFor(env).issues).toEqual([`${path}: custom`]);
  });

  it('needs EMAIL_FROM and STOREFRONT_URL for any email sender (#263)', () => {
    expect(validationErrorFor({ ...REQUIRED, EMAIL_SENDER: 'mailpit' }).issues.toSorted()).toEqual([
      'EMAIL_FROM: custom',
      'STOREFRONT_URL: custom',
    ]);
    expect(
      parseConfig({
        ...REQUIRED,
        EMAIL_SENDER: 'mailpit',
        EMAIL_FROM: 'no-reply@shop.example.ua',
        STOREFRONT_URL: 'http://127.0.0.1:3001',
      }),
    ).toMatchObject({ MAILPIT_URL: 'http://127.0.0.1:8025', SES_REGION: 'eu-central-1' });
  });

  it('takes the shop’s own name, one short line; empty counts as unset (#666)', () => {
    expect(parseConfig({ ...REQUIRED, SHOP_NAME_UK: ' Льон ' }).SHOP_NAME_UK).toBe('Льон');
    expect(parseConfig({ ...REQUIRED, SHOP_NAME_UK: '' }).SHOP_NAME_UK).toBeUndefined();
    for (const name of ['Льон\nі шовк', 'Л'.repeat(41)]) {
      expect(validationErrorFor({ ...REQUIRED, SHOP_NAME_UK: name }).issues).toHaveLength(1);
    }
  });

  it('needs SUPPORT_EMAIL with SES everywhere; Mailpit starts without it (#476 U3)', () => {
    const env = {
      ...REQUIRED,
      EMAIL_FROM: 'no-reply@shop.example.ua',
      STOREFRONT_URL: 'http://127.0.0.1:3001',
    };
    expect(validationErrorFor({ ...env, EMAIL_SENDER: 'ses' }).issues).toEqual([
      'SUPPORT_EMAIL: custom',
    ]);
    const mailpit = { ...env, EMAIL_SENDER: 'mailpit' };
    expect(parseConfig(mailpit).SUPPORT_EMAIL).toBe(DEV_SUPPORT_EMAIL);
    expect(parseConfig({ ...mailpit, SUPPORT_EMAIL: 'help@shop.ua' }).SUPPORT_EMAIL).toBe(
      'help@shop.ua',
    );
  });

  it('takes a previous order-token key for rotation, checked like the current one (#198 L3)', () => {
    expect(
      parseConfig({
        ...PRODUCTION,
        ORDER_TOKEN_KEY_PREVIOUS: Buffer.alloc(32, 3).toString('base64'),
      }).ORDER_TOKEN_KEY_PREVIOUS,
    ).toBe(Buffer.alloc(32, 3).toString('base64'));
    const { issues } = validationErrorFor({
      ...PRODUCTION,
      ORDER_TOKEN_KEY_PREVIOUS: Buffer.alloc(16).toString('base64'),
    });
    expect(new Set(issues.map((issue) => issue.split(':')[0]))).toEqual(
      new Set(['ORDER_TOKEN_KEY_PREVIOUS']),
    );
  });

  it.each(['not base64!', Buffer.alloc(16).toString('base64')])(
    'refuses an order-token key that is not 32 bytes of base64: %s',
    (value) => {
      const { issues } = validationErrorFor({ ...REQUIRED, ORDER_TOKEN_KEY: value });
      expect(new Set(issues.map((issue) => issue.split(':')[0]))).toEqual(
        new Set(['ORDER_TOKEN_KEY']),
      );
    },
  );

  it('allows all of that outside production, for tests and local runs', () => {
    for (const env of ['development', 'test']) {
      expect(() =>
        parseConfig({
          ...PRODUCTION,
          NODE_ENV: env,
          MONOBANK_API_URL: 'http://127.0.0.1:3009/monobank',
          LIQPAY_API_URL: 'http://127.0.0.1:3009/liqpay',
          LIQPAY_PUBLIC_KEY: 'sandbox_i00000000000',
          LIQPAY_PRIVATE_KEY: 'sandbox_private_secret',
          PUBLIC_API_URL: 'http://127.0.0.1:3000',
          STOREFRONT_URL: 'http://127.0.0.1:3001',
          NOVA_POSHTA_API_URL: 'http://127.0.0.1:3010',
        }),
      ).not.toThrow();
    }
  });

  it('refuses to start in production without the Nova Poshta sender (#249)', () => {
    const withoutSender = Object.fromEntries(
      Object.entries(PRODUCTION).filter(([name]) => !name.startsWith('NOVA_POSHTA_SENDER_')),
    );
    expect(validationErrorFor(withoutSender).issues).toEqual(['NOVA_POSHTA_SENDER_REF: custom']);
  });

  it('takes the whole Nova Poshta sender or none of it, anywhere (#249)', () => {
    expect(() => parseConfig({ ...REQUIRED, NODE_ENV: 'test' })).not.toThrow();
    expect(() => parseConfig({ ...REQUIRED, NODE_ENV: 'test', ...SENDER })).not.toThrow();
    const partial = { ...REQUIRED, NODE_ENV: 'test', NOVA_POSHTA_SENDER_REF: 'sender-ref' };
    expect(validationErrorFor(partial).issues).toEqual(['NOVA_POSHTA_SENDER_REF: custom']);
    const badPhone = {
      ...REQUIRED,
      NODE_ENV: 'test',
      ...SENDER,
      NOVA_POSHTA_SENDER_PHONE: '0501234567',
    };
    expect(validationErrorFor(badPhone).issues.map((issue) => issue.split(':')[0])).toContain(
      'NOVA_POSHTA_SENDER_PHONE',
    );
  });

  it.each(['CHECKBOX_LICENSE_KEY', 'CHECKBOX_TAX_CODES', 'CHECKBOX_COD_RECEIPTS'])(
    'refuses to start in production without %s (#259, #303)',
    (name) => {
      const without = Object.fromEntries(
        Object.entries(PRODUCTION).filter(([key]) => key !== name),
      );
      const { issues, message } = validationErrorFor(
        name === 'CHECKBOX_LICENSE_KEY'
          ? Object.fromEntries(
              Object.entries(without).filter(([key]) => key !== 'CHECKBOX_CASHIER_PIN'),
            )
          : without,
      );
      expect(issues).toEqual([`${name}: custom`]);
      expect(message).not.toContain('secret');
    },
  );

  it.each([
    ['unset', undefined],
    ['a hop count', '2'],
    ['every IPv4 address (#427 O5)', '0.0.0.0/0'],
    ['every IPv6 address among others (#427 O5)', '10.0.0.0/16, ::/0'],
  ])('refuses to start in production with TRUST_PROXY %s (#136)', (_case, value) => {
    expect(validationErrorFor({ ...PRODUCTION, TRUST_PROXY: value }).issues).toEqual([
      'TRUST_PROXY: custom',
    ]);
  });

  it('starts in production with narrow TRUST_PROXY ranges', () => {
    const narrow = '10.0.0.0/8,fd00::/8,10.1.2.3';
    expect(parseConfig({ ...PRODUCTION, TRUST_PROXY: narrow }).TRUST_PROXY).toEqual(
      narrow.split(','),
    );
  });

  it('needs no Nova Poshta API key outside production', () => {
    expect(parseConfig({ ...REQUIRED, NODE_ENV: 'test' }).NOVA_POSHTA_API_KEY).toBeUndefined();
  });

  it('needs no public addresses in production while card payments are off', () => {
    expect(() =>
      parseConfig({
        ...REQUIRED,
        NODE_ENV: 'production',
        ORDER_TOKEN_KEY: LIVE_ORDER_TOKEN_KEY,
        SECOND_FACTOR_KEY: LIVE_SECOND_FACTOR_KEY,
        NOVA_POSHTA_API_KEY: 'live-nova-poshta-secret',
        ...SENDER,
        ...CHECKBOX,
        ...EMAIL,
        ...PROXIES,
        CARD_PAYMENT_PROVIDERS: '',
      }),
    ).not.toThrow();
  });
});

describe('parseConfig', () => {
  it('applies defaults when only the required variables are set', () => {
    expect(parseConfig(REQUIRED)).toEqual({
      NODE_ENV: 'development',
      SHOP_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: 3000,
      LOG_LEVEL: 'info',
      API_DOCS_ENABLED: true,
      CARD_PAYMENT_PROVIDERS: [],
      MONOBANK_API_URL: 'https://api.monobank.ua',
      LIQPAY_API_URL: 'https://www.liqpay.ua',
      NOVA_POSHTA_API_URL: 'https://api.novaposhta.ua',
      CHECKBOX_API_URL: 'https://api.checkbox.ua',
      ANTHROPIC_API_URL: 'https://api.anthropic.com',
      GITHUB_API_URL: 'https://api.github.com',
      TELEGRAM_API_URL: 'https://api.telegram.org',
      MAILPIT_URL: 'http://127.0.0.1:8025',
      SES_REGION: 'eu-central-1',
      ORDER_TOKEN_KEY: DEV_ORDER_TOKEN_KEY,
      SECOND_FACTOR_KEY: DEV_SECOND_FACTOR_KEY,
      ...REQUIRED,
    });
  });

  it('takes the repository for requests and its token together (#549)', () => {
    const repository = { REQUESTS_GITHUB_REPOSITORY: 'shop/requests' };
    expect(() => parseConfig({ ...REQUIRED, ...repository })).toThrow(/REQUESTS_GITHUB_TOKEN/);
    expect(() => parseConfig({ ...REQUIRED, REQUESTS_GITHUB_TOKEN: 'x' })).toThrow(
      /REQUESTS_GITHUB_TOKEN/,
    );
    const token = { REQUESTS_GITHUB_TOKEN: 'x' };
    expect(parseConfig({ ...REQUIRED, ...repository, ...token })).toMatchObject(repository);
    expect(() =>
      parseConfig({ ...REQUIRED, ...token, REQUESTS_GITHUB_REPOSITORY: '../../user' }),
    ).toThrow(/REQUESTS_GITHUB_REPOSITORY/);
  });

  it('takes the Telegram token alone, a group only with it, and empty ones as unset (#820)', () => {
    const token = { TELEGRAM_BOT_TOKEN: '123456:AAH-x_9' };
    const group = { TELEGRAM_STAFF_CHAT_ID: '-1001234567890' };
    expect(parseConfig({ ...REQUIRED, ...token, TELEGRAM_STAFF_CHAT_ID: '' })).toMatchObject(token);
    expect(parseConfig({ ...REQUIRED, ...token, ...group }).TELEGRAM_STAFF_CHAT_ID).toBe(
      -1001234567890,
    );
    const empty = { TELEGRAM_BOT_TOKEN: '', TELEGRAM_STAFF_CHAT_ID: '', ADMIN_URL: '' };
    expect(parseConfig({ ...REQUIRED, ...empty })).toEqual(parseConfig(REQUIRED));
    expect(validationErrorFor({ ...REQUIRED, ...group }).issues).toEqual([
      'TELEGRAM_BOT_TOKEN: custom',
    ]);
    for (const [name, value] of [
      ['TELEGRAM_BOT_TOKEN', '123456:a/../b'],
      ['TELEGRAM_STAFF_CHAT_ID', '12345'],
      ['TELEGRAM_STAFF_CHAT_ID', '@group'],
    ] as const) {
      expect(() => parseConfig({ ...REQUIRED, ...token, [name]: value })).toThrow(name);
    }
  });

  it('takes the Checkbox credentials together, and tax codes as a list (#259)', () => {
    expect(
      validationErrorFor({ ...REQUIRED, CHECKBOX_LICENSE_KEY: 'test-license' }).issues,
    ).toEqual(['CHECKBOX_CASHIER_PIN: custom']);
    expect(parseConfig({ ...REQUIRED, CHECKBOX_TAX_CODES: ' 8, 1,8' }).CHECKBOX_TAX_CODES).toEqual([
      8, 1,
    ]);
    expect(parseConfig({ ...REQUIRED, CHECKBOX_TAX_CODES: '' }).CHECKBOX_TAX_CODES).toEqual([]);
    expect(validationErrorFor({ ...REQUIRED, CHECKBOX_TAX_CODES: 'ПДВ' }).issues).toEqual([
      'CHECKBOX_TAX_CODES: custom',
    ]);
  });

  it('trusts no proxy unless TRUST_PROXY is set', () => {
    expect(parseConfig(REQUIRED).TRUST_PROXY).toBeUndefined();
  });

  it('reads TRUST_PROXY as a hop count or a list of addresses and CIDR ranges', () => {
    expect(parseConfig({ ...REQUIRED, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(
      parseConfig({ ...REQUIRED, TRUST_PROXY: '10.0.0.0/16, 127.0.0.1,::1' }).TRUST_PROXY,
    ).toEqual(['10.0.0.0/16', '127.0.0.1', '::1']);
  });

  it.each(['true', '*', '10.0.0.0/99', 'proxy.internal', '10.0.0.1,'])(
    'rejects TRUST_PROXY=%j by name',
    (value) => {
      const { issues } = validationErrorFor({ ...REQUIRED, TRUST_PROXY: value });
      expect(issues.map((issue) => issue.split(':')[0])).toEqual(['TRUST_PROXY']);
    },
  );

  it('serves API docs by default in development only', () => {
    expect(parseConfig({ ...REQUIRED, NODE_ENV: 'development' }).API_DOCS_ENABLED).toBe(true);
    expect(parseConfig({ ...REQUIRED, NODE_ENV: 'test' }).API_DOCS_ENABLED).toBe(false);
    expect(
      parseConfig({
        ...REQUIRED,
        NODE_ENV: 'production',
        ORDER_TOKEN_KEY: LIVE_ORDER_TOKEN_KEY,
        SECOND_FACTOR_KEY: LIVE_SECOND_FACTOR_KEY,
        NOVA_POSHTA_API_KEY: 'live-nova-poshta-secret',
        ...SENDER,
        ...CHECKBOX,
        ...EMAIL,
        ...PROXIES,
      }).API_DOCS_ENABLED,
    ).toBe(false);
  });

  it('lets API_DOCS_ENABLED override the default either way', () => {
    const production = {
      ...REQUIRED,
      NODE_ENV: 'production',
      ORDER_TOKEN_KEY: LIVE_ORDER_TOKEN_KEY,
      SECOND_FACTOR_KEY: LIVE_SECOND_FACTOR_KEY,
      NOVA_POSHTA_API_KEY: 'live-nova-poshta-secret',
      ...SENDER,
      ...CHECKBOX,
      ...EMAIL,
      ...PROXIES,
    };
    expect(parseConfig({ ...production, API_DOCS_ENABLED: 'true' }).API_DOCS_ENABLED).toBe(true);
    expect(parseConfig({ ...production, API_DOCS_ENABLED: '1' }).API_DOCS_ENABLED).toBe(true);
    expect(parseConfig({ ...REQUIRED, API_DOCS_ENABLED: 'false' }).API_DOCS_ENABLED).toBe(false);
    expect(parseConfig({ ...REQUIRED, API_DOCS_ENABLED: '0' }).API_DOCS_ENABLED).toBe(false);
  });

  it.each(['yes', 'on', 'TRUE '])('rejects API_DOCS_ENABLED=%s by name', (value) => {
    const { issues } = validationErrorFor({ ...REQUIRED, API_DOCS_ENABLED: value });
    expect(issues.map((issue) => issue.split(':')[0])).toEqual(['API_DOCS_ENABLED']);
  });

  it('coerces PORT from a string', () => {
    expect(parseConfig({ ...REQUIRED, PORT: '8080' }).PORT).toBe(8080);
  });

  it('names every invalid variable', () => {
    const { issues } = validationErrorFor({ ...REQUIRED, PORT: '70000', NODE_ENV: 'staging' });
    expect(issues.map((issue) => issue.split(':')[0])).toEqual(['NODE_ENV', 'PORT']);
  });

  it('requires the connection strings and the image storage', () => {
    const { issues } = validationErrorFor({});
    expect(issues.map((issue) => issue.split(':')[0])).toEqual([
      'DATABASE_URL',
      'REDIS_URL',
      'S3_BUCKET',
      'S3_REGION',
      'ASSETS_BASE_URL',
    ]);
  });

  it('accepts postgresql:// and rediss:// (TLS)', () => {
    const config = parseConfig({
      ...REQUIRED,
      DATABASE_URL: 'postgresql://shop@db.internal/shop',
      REDIS_URL: 'rediss://cache.internal:6379',
    });
    expect(config.DATABASE_URL).toBe('postgresql://shop@db.internal/shop');
  });

  it('rejects connection strings with the wrong scheme', () => {
    const { issues } = validationErrorFor({
      ...REQUIRED,
      DATABASE_URL: 'mysql://shop@127.0.0.1/shop',
      REDIS_URL: 'http://127.0.0.1:6379',
    });
    expect(issues.map((issue) => issue.split(':')[0])).toEqual(['DATABASE_URL', 'REDIS_URL']);
  });

  it('never includes the received values in the error', () => {
    const error = validationErrorFor({
      ...REQUIRED,
      DATABASE_URL: 'mysql://shop:secret-password@127.0.0.1/shop',
      LOG_LEVEL: 'super-secret-value',
    });
    expect(error.message).not.toContain('super-secret-value');
    expect(error.message).not.toContain('secret-password');
  });
});

describe('parseConfig: image storage', () => {
  it('uses the default AWS credentials unless both local keys are set', () => {
    const config = parseConfig(REQUIRED);
    expect(config.S3_ENDPOINT).toBeUndefined();
    expect(config.S3_ACCESS_KEY_ID).toBeUndefined();
    const local = parseConfig({
      ...REQUIRED,
      S3_ENDPOINT: 'http://127.0.0.1:8333',
      S3_ACCESS_KEY_ID: 'local-key',
      S3_SECRET_ACCESS_KEY: 'local-secret',
    });
    expect(local.S3_ACCESS_KEY_ID).toBe('local-key');
  });

  it.each<Record<string, string>>([
    { S3_ACCESS_KEY_ID: 'local-key' },
    { S3_SECRET_ACCESS_KEY: 'local-secret' },
  ])('refuses one S3 key without the other (%j), without echoing it', (keys) => {
    const error = validationErrorFor({ ...REQUIRED, ...keys });
    expect(error.issues).toEqual(['S3_SECRET_ACCESS_KEY: custom']);
    expect(error.message).not.toContain('local-');
  });

  it('drops trailing slashes from ASSETS_BASE_URL, so keys join with one slash', () => {
    const config = parseConfig({
      ...REQUIRED,
      ASSETS_BASE_URL: 'http://127.0.0.1:8333/shop-media/',
    });
    expect(config.ASSETS_BASE_URL).toBe('http://127.0.0.1:8333/shop-media');
  });

  it.each([
    ['S3_BUCKET', 'Shop_Media'],
    ['S3_REGION', 'frankfurt'],
    ['S3_ENDPOINT', 'ftp://127.0.0.1'],
    ['ASSETS_BASE_URL', 'media.example.com'],
  ])('rejects %s=%j by name', (name, value) => {
    const { issues } = validationErrorFor({ ...REQUIRED, [name]: value });
    expect(issues.map((issue) => issue.split(':')[0])).toEqual([name]);
  });
});

describe('parseMigrationConfig', () => {
  it('needs only DATABASE_URL, so a migration can run without Redis', () => {
    expect(parseMigrationConfig({ DATABASE_URL: REQUIRED.DATABASE_URL })).toEqual({
      DATABASE_URL: REQUIRED.DATABASE_URL,
      LOG_LEVEL: 'info',
    });
  });

  it('rejects a bad DATABASE_URL without echoing it', () => {
    let error: unknown;
    try {
      parseMigrationConfig({ DATABASE_URL: 'mysql://shop:secret-password@127.0.0.1/shop' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConfigValidationError);
    expect((error as ConfigValidationError).issues).toEqual(['DATABASE_URL: invalid_format']);
    expect((error as ConfigValidationError).message).not.toContain('secret-password');
  });
});

describe('isPublicHttpsUrl (#198 L16)', () => {
  it.each([
    'https://api.example.ua',
    'https://api.example.ua.',
    'https://127.example.ua',
    'https://[2001:db8::1]',
    'https://[::ffff:8.8.8.8]',
  ])('accepts %s', (url) => {
    expect(isPublicHttpsUrl(url)).toBe(true);
  });
});
