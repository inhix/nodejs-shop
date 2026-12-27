import { describe, expect, it } from 'vitest';

import { contactLinkTarget, saveContactLinksRequestSchema } from './contact-links.js';
import type { ContactNetwork } from './contact-links.js';

describe('contactLinkTarget (#685)', () => {
  it.each<[ContactNetwork, string, string]>([
    [
      'instagram',
      'https://www.instagram.com/shop.example/?igsh=abc',
      'https://www.instagram.com/shop.example/',
    ],
    ['instagram', ' instagram.com/shop ', 'https://www.instagram.com/shop'],
    ['facebook', 'https://m.facebook.com/shop#top', 'https://www.facebook.com/shop'],
    [
      'facebook',
      'https://www.facebook.com/profile.php?id=100&sk=about',
      'https://www.facebook.com/profile.php?id=100',
    ],
    ['tiktok', 'https://www.tiktok.com/@shop?lang=uk', 'https://www.tiktok.com/@shop'],
    ['youtube', 'https://youtube.com/@shop', 'https://www.youtube.com/@shop'],
  ])('keeps the page of %s from "%s"', (network, typed, url) => {
    expect(contactLinkTarget(network, typed)).toEqual({ value: url, url });
  });

  it.each<[ContactNetwork, string]>([
    ['instagram', 'http://www.instagram.com/shop'],
    ['instagram', 'https://instagram.com.evil.example/shop'],
    ['instagram', 'https://evilinstagram.com/shop'],
    ['instagram', 'https://evil.example/instagram.com/shop'],
    ['instagram', 'https://instagram.com@evil.example/shop'],
    ['instagram', 'https://me:secret@instagram.com/shop'],
    ['instagram', 'https://instagram.com:8443/shop'],
    ['instagram', 'https://www.instagram.com/'],
    ['instagram', 'https://www.facebook.com/shop'],
    ['instagram', 'javascript:alert(1)//instagram.com/shop'],
    ['instagram', '@shop'],
    ['telegram', '@shop'],
    ['telegram', 'https://evil.example/shopname'],
    ['telegram', 'shop name'],
    ['telegram', 'a'.repeat(33)],
    ['viber', '050 123 45'],
    ['viber', '+48 501 234 567'],
    ['viber', '0501234567&draft=x'],
  ])('refuses for %s "%s"', (network, typed) => {
    expect(contactLinkTarget(network, typed)).toBeUndefined();
  });

  it.each(['shop_name', '@shop_name', 't.me/shop_name', 'https://t.me/shop_name/'])(
    'reads the Telegram username in "%s"',
    (typed) => {
      const url = 'https://t.me/shop_name';
      expect(contactLinkTarget('telegram', typed)).toEqual({ value: 'shop_name', url });
    },
  );

  it.each(['050 123 45 67', '+38 (050) 123-45-67', '380501234567'])(
    'reads the Viber number "%s"',
    (typed) => {
      const url = 'viber://chat?number=%2B380501234567';
      expect(contactLinkTarget('viber', typed)).toEqual({ value: '+380501234567', url });
    },
  );

  it('gives the same when read again, as the shop does with what is stored', () => {
    for (const [network, typed] of [
      ['facebook', 'facebook.com/profile.php?id=1'],
      ['tiktok', 'tiktok.com/@shop'],
      ['telegram', '@shop_name'],
      ['viber', '0501234567'],
    ] as const) {
      const first = contactLinkTarget(network, typed);
      expect(first).toBeDefined();
      expect(contactLinkTarget(network, first?.value ?? '')).toEqual(first);
    }
  });
});

describe('saveContactLinksRequestSchema', () => {
  it('takes each network once', () => {
    const link = { network: 'viber', value: '0501234567', hidden: false };
    expect(saveContactLinksRequestSchema.safeParse({ version: 1, links: [link] }).success).toBe(
      true,
    );
    expect(
      saveContactLinksRequestSchema.safeParse({ version: 1, links: [link, link] }).success,
    ).toBe(false);
  });
});
