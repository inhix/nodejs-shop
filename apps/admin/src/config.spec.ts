import { describe, expect, it } from 'vitest';

import { ConfigValidationError, imageOrigins, parseConfig } from './config';

const ASSETS_BASE_URL = 'https://media.example.com/shop';

describe('parseConfig', () => {
  it('accepts an http(s) API_URL', () => {
    expect(parseConfig({ API_URL: 'http://127.0.0.1:3000', ASSETS_BASE_URL }).API_URL).toBe(
      'http://127.0.0.1:3000',
    );
  });

  it('requires API_URL and ASSETS_BASE_URL', () => {
    expect(() => parseConfig({ ASSETS_BASE_URL })).toThrow(/API_URL/);
    expect(() => parseConfig({ API_URL: 'http://127.0.0.1:3000' })).toThrow(/ASSETS_BASE_URL/);
  });

  it('rejects other schemes without echoing the value', () => {
    try {
      parseConfig({ API_URL: 'ftp://secret-host.internal' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigValidationError);
      expect(String(error)).toContain('API_URL');
      expect(String(error)).not.toContain('secret-host');
    }
  });
});

describe('imageOrigins', () => {
  it('are both the media origin, unless files are sent somewhere else', () => {
    const mediaOrigin = 'https://media.example.com';
    expect(imageOrigins({ ASSETS_BASE_URL })).toEqual({ mediaOrigin, uploadOrigin: mediaOrigin });
    const IMAGE_UPLOAD_URL = 'https://shop-media.s3.eu-central-1.amazonaws.com/';
    expect(imageOrigins({ ASSETS_BASE_URL, IMAGE_UPLOAD_URL })).toEqual({
      mediaOrigin,
      uploadOrigin: 'https://shop-media.s3.eu-central-1.amazonaws.com',
    });
  });
});
