import { describe, expect, it } from 'vitest';

import { ConfigValidationError, parseConfig } from './config';

const valid = { API_URL: 'http://127.0.0.1:3000', ASSETS_BASE_URL: 'http://127.0.0.1:8333/media' };

describe('parseConfig', () => {
  it('accepts http(s) URLs', () => {
    expect(parseConfig(valid)).toEqual(valid);
    const cloudFront = { ...valid, ASSETS_BASE_URL: 'https://media.example.com' };
    expect(parseConfig(cloudFront)).toEqual(cloudFront);
  });

  it.each(['API_URL', 'ASSETS_BASE_URL'])('requires %s', (name) => {
    expect(() => parseConfig({ ...valid, [name]: undefined })).toThrow(name);
  });

  it.each(['API_URL', 'ASSETS_BASE_URL'])('rejects other schemes in %s, unechoed', (name) => {
    try {
      parseConfig({ ...valid, [name]: 'ftp://secret-host.internal' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigValidationError);
      expect(String(error)).toContain(name);
      expect(String(error)).not.toContain('secret-host');
    }
  });

  it('rejects an ASSETS_BASE_URL without a scheme', () => {
    expect(() => parseConfig({ ...valid, ASSETS_BASE_URL: 'media.example.com' })).toThrow(
      ConfigValidationError,
    );
  });
});
