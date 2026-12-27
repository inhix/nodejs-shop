import { describe, expect, it } from 'vitest';

import { analyticsPages, ConfigValidationError, imageOrigins, parseConfig } from './config';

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

describe('the links to Umami (#676)', () => {
  const env = { API_URL: 'http://127.0.0.1:3000', ASSETS_BASE_URL };
  const ANALYTICS_SITE_ID = '0193b6d0-0000-4000-8000-000000000001';

  it("lead to the shop's site there", () => {
    const ANALYTICS_PUBLIC_URL = 'https://visits.shop.example/';
    const site = `https://visits.shop.example/websites/${ANALYTICS_SITE_ID}`;
    expect(
      analyticsPages(parseConfig({ ...env, ANALYTICS_PUBLIC_URL, ANALYTICS_SITE_ID })),
    ).toEqual({ visits: site, steps: `${site}/funnels` });
    expect(() => parseConfig({ ...env, ANALYTICS_PUBLIC_URL })).toThrow('ANALYTICS_SITE_ID');
  });

  it("are not there without its address, even with the storefront's site ID", () => {
    expect(analyticsPages(parseConfig(env))).toBeUndefined();
    expect(
      analyticsPages(parseConfig({ ...env, ANALYTICS_PUBLIC_URL: '', ANALYTICS_SITE_ID })),
    ).toBeUndefined();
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
