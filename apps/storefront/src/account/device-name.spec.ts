import { describe, expect, it } from 'vitest';

import { deviceName } from './device-name';

const UA = {
  chromeMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  safariIphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
  chromeIphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  edgeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  operaWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/116.0.0.0',
  firefoxLinux: 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  samsungAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36',
  chromeAndroid:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
};

describe('deviceName', () => {
  it.each([
    ['chromeMac', 'Chrome', 'macOS'],
    ['safariIphone', 'Safari', 'iOS'],
    ['chromeIphone', 'Chrome', 'iOS'],
    ['edgeWindows', 'Edge', 'Windows'],
    ['operaWindows', 'Opera', 'Windows'],
    ['firefoxLinux', 'Firefox', 'Linux'],
    ['samsungAndroid', 'Samsung Internet', 'Android'],
    ['chromeAndroid', 'Chrome', 'Android'],
  ] as const)('names %s', (key, browser, system) => {
    expect(deviceName(UA[key])).toEqual({ browser, system });
  });

  it('says nothing it does not recognise', () => {
    expect(deviceName(null)).toEqual({ browser: null, system: null });
    expect(deviceName('curl/8.7.1')).toEqual({ browser: null, system: null });
    expect(deviceName('SomeBot/1.0 (Windows NT 10.0)')).toEqual({
      browser: null,
      system: 'Windows',
    });
  });
});
