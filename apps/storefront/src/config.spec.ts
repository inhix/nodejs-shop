import { describe, expect, it } from 'vitest';

import { ConfigValidationError, mediaOrigin, parseConfig } from './config';

const valid = {
  API_URL: 'http://127.0.0.1:3000',
  ASSETS_BASE_URL: 'http://127.0.0.1:8333/shop-media',
};

describe('parseConfig', () => {
  it('accepts http(s) API_URL and ASSETS_BASE_URL', () => {
    expect(parseConfig(valid)).toEqual(valid);
  });

  it.each(['API_URL', 'ASSETS_BASE_URL'])('requires %s, naming it', (name) => {
    expect(() => parseConfig({ ...valid, [name]: undefined })).toThrow(name);
  });

  it.each(['API_URL', 'ASSETS_BASE_URL'])(
    'rejects other schemes in %s without echoing the value',
    (name) => {
      try {
        parseConfig({ ...valid, [name]: 'ftp://secret-host.internal' });
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigValidationError);
        expect(String(error)).toContain(name);
        expect(String(error)).not.toContain('secret-host');
      }
    },
  );
});

describe('mediaOrigin', () => {
  it.each([
    ['http://127.0.0.1:8333/shop-media', 'http://127.0.0.1:8333'],
    ['https://media.example.com', 'https://media.example.com'],
    ['https://d111.cloudfront.net/images/', 'https://d111.cloudfront.net'],
  ])('takes the origin of %s, never its path', (url, origin) => {
    expect(mediaOrigin({ ASSETS_BASE_URL: url })).toBe(origin);
  });
});
