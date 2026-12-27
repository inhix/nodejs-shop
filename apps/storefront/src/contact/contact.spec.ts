import { CONTACT_NETWORKS } from '@shop/contracts';
import type { StoreContactLinks } from '@shop/contracts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { ContactIcons } from './contact-icons';
import { getContactLinks } from './contact-links';
import { ContactSection } from './contact-section';
import { QuestionsLine } from './questions-line';
import { NETWORK_LOGOS, withMessage } from './networks';

vi.mock('server-only', () => ({}));

const LINKS: StoreContactLinks['links'] = [
  { network: 'telegram', url: 'https://t.me/shop_name' },
  { network: 'tiktok', url: 'https://www.tiktok.com/@shop' },
  { network: 'viber', url: 'viber://chat?number=%2B380501234567' },
];

const render = (element: ReactElement) =>
  renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: 'uk', messages, children: element }),
  );

describe('getContactLinks (#685)', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
    vi.stubEnv('STOREFRONT_URL', 'http://shop.test');
    vi.stubEnv('ASSETS_BASE_URL', 'http://assets.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('gives none when the API is down, so the page still shows, and then the last ones', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed')));
    expect(await getContactLinks()).toEqual([]);
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ links: LINKS })));
    expect(await getContactLinks()).toEqual(LINKS);
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed')));
    expect(await getContactLinks()).toEqual(LINKS);
  });
});

describe('the links in the shop', () => {
  it('are logos with names, or names; only sites open in a new tab', () => {
    const shown = render(createElement(ContactIcons, { links: LINKS }));
    expect(shown).toContain('alt="Telegram"');
    expect(shown).toContain('>TikTok</a>');
    expect(shown.match(/target="_blank" rel="noopener"/g)).toHaveLength(2);
    expect(shown.match(/<a /g)).toHaveLength(3);
  });

  it('leave no empty row or heading behind', () => {
    expect(render(createElement(ContactIcons, { links: [] }))).toBe('');
    expect(render(createElement(ContactSection, { links: [] }))).toBe('');
    const [, social] = LINKS;
    const shown = render(createElement(ContactSection, { links: social ? [social] : [] }));
    expect(shown).toContain(messages.Contact.follow);
    expect(shown).not.toContain(messages.Contact.write);
  });

  it('carry a message only where the app takes one', () => {
    const [telegram, , viber] = LINKS;
    if (telegram === undefined || viber === undefined) throw new Error('No links');
    expect(withMessage(telegram, 'Льон & «сіль»?')).toBe(
      `https://t.me/shop_name?text=${encodeURIComponent('Льон & «сіль»?')}`,
    );
    expect(withMessage(viber, 'Льон')).toBe(viber.url);
  });

  it('offer to ask about an order by its number, in every messenger', () => {
    const line = (links: StoreContactLinks['links']) =>
      render(createElement(QuestionsLine, { links, about: { order: 1024 } }));
    const shown = line(LINKS);
    expect(shown).toMatch(
      /Є питання\? Напишіть нам у <a [^>]*>Telegram<\/a> або <a [^>]*>Viber<\/a><\/p>$/,
    );
    expect(shown).toContain(encodeURIComponent('замовлення №1024'));
    expect(shown).not.toContain('TikTok');
    expect(line(LINKS.filter(({ network }) => network === 'tiktok'))).toBe('');
  });

  it('have a file for every logo', () => {
    for (const network of CONTACT_NETWORKS) {
      const logo = NETWORK_LOGOS[network];
      if (logo) expect(existsSync(join(import.meta.dirname, '../../public', logo.src))).toBe(true);
    }
  });
});
