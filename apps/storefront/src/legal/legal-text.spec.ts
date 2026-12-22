import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { organizationData } from '../seo/structured-data';
import { LEGAL_PAGES, renderLegalText, unknownPlaceholders } from './legal-text';

const SHOP = 'https://shop.example.com';

describe('renderLegalText', () => {
  it('renders the Markdown and fills in the seller, escaped', () => {
    const html = renderLegalText(
      '# Оферта\n\nПродавець: **{{sellerName}}**, {{shopUrl}}',
      { sellerName: 'ФОП <script>alert(1)</script> & Co', shopUrl: SHOP },
      '[буде додано]',
    );
    expect(html).toContain('<h1>Оферта</h1>');
    expect(html).toContain(
      '<strong>ФОП &lt;script&gt;alert(1)&lt;/script&gt; &amp; Co</strong>, https://shop.example.com',
    );
    expect(html).not.toContain('<script>');
  });

  it('cannot be reformatted by a value: Markdown in it stays text', () => {
    const html = renderLegalText(
      '{{sellerAddress}}',
      { sellerAddress: '**вул.** _Тестова_', shopUrl: SHOP },
      '-',
    );
    expect(html).toContain('**вул.** _Тестова_');
  });

  it('marks a detail that is not set, and leaves an unknown placeholder as written', () => {
    const html = renderLegalText(
      '{{sellerPhone}} {{sellerFax}}',
      { shopUrl: SHOP },
      '[буде додано]',
    );
    expect(html).toContain('<mark>[буде додано]</mark>');
    expect(html).toContain('{{sellerFax}}');
  });
});

describe('the legal texts (content/legal)', () => {
  const text = (locale: string, page: string) =>
    readFileSync(join(import.meta.dirname, '../../content/legal', locale, `${page}.md`), 'utf8');
  const sections = (source: string) =>
    source.split('\n').filter((line) => /^#{1,3} /.test(line)).length;
  const placeholders = (source: string) =>
    [...source.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();

  it.each(LEGAL_PAGES)('%s exists in both languages, with only known placeholders', (page) => {
    for (const locale of ['uk', 'en']) {
      const source = text(locale, page);
      expect(source.startsWith('# ')).toBe(true);
      expect(unknownPlaceholders(source)).toEqual([]);
    }
  });

  it.each(LEGAL_PAGES)('%s in English follows the Ukrainian: same sections and details', (page) => {
    expect(sections(text('en', page))).toBe(sections(text('uk', page)));
    expect(placeholders(text('en', page))).toEqual(placeholders(text('uk', page)));
  });
});

describe('organizationData', () => {
  it('names the seller and lists only the contacts that are set', () => {
    expect(
      organizationData(
        { sellerName: 'ФОП Іваненко', sellerPhone: '+380671234567', shopUrl: SHOP },
        'Магазин',
      ),
    ).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'ФОП Іваненко',
      url: SHOP,
      telephone: '+380671234567',
    });
    expect(organizationData({ shopUrl: SHOP }, 'Магазин').name).toBe('Магазин');
  });
});
