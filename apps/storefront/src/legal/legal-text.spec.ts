import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { LOCALES, saveTextPageRequestSchema } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import { organizationData } from '../seo/structured-data';
import {
  forAnalytics,
  LEGAL_PAGES,
  legalTextProblem,
  renderLegalText,
  titleAndText,
  unknownPlaceholders,
} from './legal-text';

const SHOP = 'https://shop.example.com';

describe('titleAndText (#734)', () => {
  it('takes the title off the text', () => {
    expect(titleAndText('# Оферта\n\nПерший.\n\n## Далі\n')).toEqual({
      title: 'Оферта',
      text: 'Перший.\n\n## Далі',
    });
  });

  it.each(LEGAL_PAGES)('gives a %s the admin can save, in every language', (page) => {
    for (const locale of LOCALES) {
      const path = join(import.meta.dirname, '../../content/legal', locale, `${page}.md`);
      const text = titleAndText(forAnalytics(readFileSync(path, 'utf8'), true));
      const request = { version: 1, texts: { uk: text } };
      expect(saveTextPageRequestSchema.safeParse(request).error).toBeUndefined();
    }
  });
});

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

describe('a part that is only true while visits are counted (#676)', () => {
  const source =
    '# A\n\n{{#analytics}}\n## Visits\n\n{{/analytics}}\n- one\n{{#analytics}}\n- two\n{{/analytics}}';

  it('is shown or left out, without its marks', () => {
    expect(forAnalytics(source, true)).toBe('# A\n\n## Visits\n\n- one\n- two\n');
    expect(forAnalytics(source, false)).toBe('# A\n\n- one\n');
    expect(forAnalytics(source.replaceAll('\n', '\r\n'), false)).toBe('# A\n\n- one\n');
  });

  it("is fine in the shop's own text, half of it is not", () => {
    expect(legalTextProblem(source)).toBeUndefined();
    expect(legalTextProblem('# A\n\n{{#analytics}}\ntext')).toContain('{{/analytics}}');
    expect(legalTextProblem('# A\n\ntext {{#analytics}}x{{/analytics}}')).toContain('own');
  });

  it.each(LOCALES)('stands in the %s privacy policy, about visits and how long', (locale) => {
    const path = join(import.meta.dirname, '../../content/legal', locale, 'privacy.md');
    const policy = readFileSync(path, 'utf8');
    const [on, off] = [forAnalytics(policy, true), forAnalytics(policy, false)];
    expect(on.match(/Umami/g)).toHaveLength(1);
    expect(on.length - off.length).toBeGreaterThan(400);
    expect(off).not.toMatch(/Umami|\{\{[#/]/);
    expect(on).not.toMatch(/\{\{[#/]/);
  });
});

describe('the legal texts (content/legal)', () => {
  const text = (locale: string, page: string) =>
    readFileSync(join(import.meta.dirname, '../../content/legal', locale, `${page}.md`), 'utf8');
  const sections = (source: string) =>
    source.split('\n').filter((line) => /^#{1,3} /.test(line)).length;
  const placeholders = (source: string) =>
    [...source.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();

  it.each(LEGAL_PAGES)('%s exists in every language, with only known placeholders', (page) => {
    for (const locale of LOCALES) {
      const source = text(locale, page);
      expect(source.startsWith('# ')).toBe(true);
      expect(unknownPlaceholders(source)).toEqual([]);
      // They are what a shop's own texts start from (#666).
      expect(legalTextProblem(source)).toBeUndefined();
    }
  });

  it.each(LEGAL_PAGES)('%s follows the Ukrainian in translation: sections and details', (page) => {
    for (const locale of ['en', 'ru']) {
      expect(sections(text(locale, page))).toBe(sections(text('uk', page)));
      expect(placeholders(text(locale, page))).toEqual(placeholders(text('uk', page)));
    }
  });
});

// Decided by the owner, 2026-12-25: a good sample or cut does not come back, a bad one is made good.
describe('what the shop says about returning samples and cut fabric (#432 Q6)', () => {
  const text = (locale: string, page: string) =>
    readFileSync(join(import.meta.dirname, '../../content/legal', locale, `${page}.md`), 'utf8');

  it.each([
    ['uk', 'returns', /не приймаємо назад і не обмінюємо/, /замінимо його або повернемо кошти/],
    ['uk', 'offer', /не приймає назад і не обмінює/, /замінює або повертає за нього кошти/],
    ['ru', 'returns', /не принимаем обратно и не обмениваем/, /заменим его или верн[её]м деньги/],
    [
      'ru',
      'offer',
      /не принимает обратно и не обменивает/,
      /заменяет или возвращает за него деньги/,
    ],
    ['en', 'returns', /do not take back or exchange/, /replace it or refund you/],
    ['en', 'offer', /does not take back or exchange/, /replaced or refunded/],
  ])('%s/%s refuses good ones and replaces or refunds bad ones', (locale, page, good, bad) => {
    const source = text(locale, page);
    expect(source).toMatch(good);
    expect(source).toMatch(bad);
    expect(source).toMatch(/відрізану на замовлену|отрезанную на заказанную|cut to the length/);
  });

  it.each([
    [uk, /лише якщо він має недолік або це не той/],
    [en, /only if it is faulty or not the one/],
  ])('says so where samples are sold, and promises no return beside it', (messages, sample) => {
    expect(messages.Product.sample.returns).toMatch(sample);
    expect(messages.Home.facts.returns.text).toMatch(/умови|conditions/);
  });
});

describe('organizationData', () => {
  it('names the shop and the seller, and lists only the contacts that are set', () => {
    expect(
      organizationData(
        { sellerName: 'ФОП Іваненко', sellerPhone: '+380671234567', shopUrl: SHOP },
        'Магазин',
      ),
    ).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'Магазин',
      legalName: 'ФОП Іваненко',
      url: SHOP,
      telephone: '+380671234567',
    });
    expect(organizationData({ shopUrl: SHOP }, 'Магазин')).not.toHaveProperty('legalName');
    const page = 'https://www.instagram.com/shop';
    expect(organizationData({ shopUrl: SHOP }, 'Магазин', undefined, [page])).toMatchObject({
      sameAs: [page],
    });
  });
});
