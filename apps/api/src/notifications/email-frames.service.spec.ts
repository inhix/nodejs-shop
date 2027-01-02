import { Logger } from '@nestjs/common';
import type { ContactDetails, EmailFrameParts } from '@shop/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ContactDetailsService } from '../settings/contact-details.service.js';
import { EmailFrames } from './email-frames.service.js';

const SETTINGS = {
  shopName: 'Магазин',
  replyTo: 'help@shop.example',
  storefrontUrl: 'https://shop.example',
};
const PARTS: EmailFrameParts = {
  names: { uk: 'Тканини', en: 'Fabrics', ru: 'Ткани' },
  logo: { path: '/shop-files/email-logo.png?v=0a1b2c3d4e5f', width: 480, height: 96 },
  contactDetails: { phone: '+380440000000', email: 'start@shop.example', hours: { uk: 'Пн–Пт' } },
};
const SAVED: ContactDetails = {
  phone: '+380441234567',
  email: 'saved@shop.example',
  hours: { uk: 'Щодня', en: 'Every day' },
};

describe('what surrounds an email (ADR 0062)', () => {
  let saved: () => Promise<{ details: ContactDetails | null }>;
  let answer: () => Response;
  let asked: string[];
  let frames: EmailFrames;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    saved = () => Promise.resolve({ details: null });
    answer = () => Response.json(PARTS);
    asked = [];
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url);
      return new Promise<Response>((resolve) => {
        resolve(answer());
      });
    });
    frames = new EmailFrames({ forCustomers: () => saved() } as unknown as ContactDetailsService);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is the logo and name of the storefront, and its contacts until others are saved', async () => {
    expect(await frames.frameFor('en', SETTINGS)).toEqual({
      shopName: 'Fabrics',
      shopUrl: 'https://shop.example/en',
      logo: {
        url: 'https://shop.example/shop-files/email-logo.png?v=0a1b2c3d4e5f',
        width: 480,
        height: 96,
      },
      // No English hours there: the Ukrainian ones.
      contacts: { phone: '+380440000000', email: 'start@shop.example', hours: 'Пн–Пт' },
    });
    saved = () => Promise.resolve({ details: SAVED });
    expect((await frames.frameFor('en', SETTINGS)).contacts).toEqual({
      phone: '+380441234567',
      email: 'saved@shop.example',
      hours: 'Every day',
    });
    expect(asked).toEqual(['https://shop.example/api/email-frame']);
  });

  it.each([
    [
      'does not answer',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
    ['is an older release without this page', () => new Response('Not found', { status: 404 })],
    ['answers something else', () => Response.json({ names: {} })],
    [
      'names a picture that is not the logo',
      () =>
        Response.json({ ...PARTS, logo: { path: '//evil.example/a.png', width: 1, height: 1 } }),
    ],
  ])('does without the storefront when it %s', async (_, broken: () => Response) => {
    answer = broken;
    expect(await frames.frameFor('uk', SETTINGS)).toEqual({
      shopName: 'Магазин',
      shopUrl: 'https://shop.example',
      logo: null,
      contacts: { phone: null, email: 'help@shop.example', hours: null },
    });
  });

  it('never shows the storefront’s contacts when it cannot tell whether others are saved', async () => {
    saved = () => Promise.reject(new Error('unreadable'));
    const own = { phone: null, email: 'help@shop.example', hours: null };
    expect(await frames.frameFor('uk', SETTINGS)).toMatchObject({
      shopName: 'Тканини',
      contacts: own,
    });
  });

  it('keeps the contacts last read while they cannot be read', async () => {
    const outage = () => Promise.reject(new Error('unreadable'));
    saved = () => Promise.resolve({ details: SAVED });
    await frames.frameFor('uk', SETTINGS);
    saved = outage;
    expect((await frames.frameFor('uk', SETTINGS)).contacts.phone).toBe('+380441234567');

    // The same when staff had saved none.
    saved = () => Promise.resolve({ details: null });
    await frames.frameFor('uk', SETTINGS);
    saved = outage;
    expect((await frames.frameFor('uk', SETTINGS)).contacts.phone).toBe('+380440000000');
  });

  it('leaves out contacts the storefront has not been given', async () => {
    const contactDetails = { phone: '', email: '', hours: { uk: '' } };
    answer = () => Response.json({ ...PARTS, contactDetails });
    expect((await frames.frameFor('uk', SETTINGS)).contacts).toEqual({
      phone: null,
      email: 'help@shop.example',
      hours: null,
    });
  });

  it('asks again after five minutes, and keeps the last logo through an outage', async () => {
    await frames.frameFor('uk', SETTINGS);
    answer = () => new Response(null, { status: 503 });
    vi.advanceTimersByTime(5 * 60_000);
    expect((await frames.frameFor('uk', SETTINGS)).logo?.width).toBe(480);
    // Emails do not each wait for a storefront that is down.
    await frames.frameFor('uk', SETTINGS);
    expect(asked).toHaveLength(2);
    vi.advanceTimersByTime(60_000);
    await frames.frameFor('uk', SETTINGS);
    expect(asked).toHaveLength(3);
  });
});
