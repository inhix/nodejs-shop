import { describe, expect, it } from 'vitest';

import { ConfigValidationError, parseConfig, parseMigrationConfig } from './config.js';

const REQUIRED = {
  DATABASE_URL: 'postgres://shop:secret-password@127.0.0.1:5432/shop',
  REDIS_URL: 'redis://127.0.0.1:6379',
};

function validationErrorFor(env: Record<string, string>): ConfigValidationError {
  try {
    parseConfig(env);
  } catch (error) {
    if (error instanceof ConfigValidationError) return error;
    throw error;
  }
  throw new Error('Expected parseConfig to throw ConfigValidationError');
}

describe('parseConfig', () => {
  it('applies defaults when only the required variables are set', () => {
    expect(parseConfig(REQUIRED)).toEqual({
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: 3000,
      LOG_LEVEL: 'info',
      API_DOCS_ENABLED: true,
      ...REQUIRED,
    });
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
    expect(parseConfig({ ...REQUIRED, NODE_ENV: 'production' }).API_DOCS_ENABLED).toBe(false);
  });

  it('lets API_DOCS_ENABLED override the default either way', () => {
    const production = { ...REQUIRED, NODE_ENV: 'production' };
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

  it('requires the connection strings', () => {
    const { issues } = validationErrorFor({});
    expect(issues.map((issue) => issue.split(':')[0])).toEqual(['DATABASE_URL', 'REDIS_URL']);
  });

  it('accepts postgresql:// and rediss:// (TLS)', () => {
    const config = parseConfig({
      DATABASE_URL: 'postgresql://shop@db.internal/shop',
      REDIS_URL: 'rediss://cache.internal:6379',
    });
    expect(config.DATABASE_URL).toBe('postgresql://shop@db.internal/shop');
  });

  it('rejects connection strings with the wrong scheme', () => {
    const { issues } = validationErrorFor({
      DATABASE_URL: 'mysql://shop@127.0.0.1/shop',
      REDIS_URL: 'http://127.0.0.1:6379',
    });
    expect(issues.map((issue) => issue.split(':')[0])).toEqual(['DATABASE_URL', 'REDIS_URL']);
  });

  it('never includes the received values in the error', () => {
    const error = validationErrorFor({
      DATABASE_URL: 'mysql://shop:secret-password@127.0.0.1/shop',
      REDIS_URL: REQUIRED.REDIS_URL,
      LOG_LEVEL: 'super-secret-value',
    });
    expect(error.message).not.toContain('super-secret-value');
    expect(error.message).not.toContain('secret-password');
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
