import { describe, expect, it } from 'vitest';

import { readErrorReportSettings } from './settings.js';

describe('readErrorReportSettings', () => {
  it('takes the address of Sentry or of a tool on our own server', () => {
    for (const SENTRY_DSN of [
      'https://abc123@o1.ingest.de.sentry.io/42',
      'http://k@errors:8000/1',
    ]) {
      expect(readErrorReportSettings({ SENTRY_DSN, SHOP_VERSION: 'v1.4.0' })).toEqual({
        SENTRY_DSN,
        SHOP_VERSION: 'v1.4.0',
      });
    }
  });

  it.each(['https://sentry.io/42', 'https://key@sentry.io/', 'key@sentry.io/42', ''])(
    'counts a wrong address as none: %j',
    (SENTRY_DSN) => {
      expect(readErrorReportSettings({ SENTRY_DSN })).toEqual({});
    },
  );
});
