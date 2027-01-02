import { describe, expect, it } from 'vitest';

import { TEST_FRAME } from '../../../test/support/email-frame.js';
import {
  button,
  customerEmail,
  paragraph,
  rows,
  shownPhone,
  smallPrint,
  strongParagraph,
} from './layout.js';
import type { EmailFrame } from './layout.js';

const LOGO = { url: 'https://shop.example/shop-files/email-logo.png?v=1', width: 960, height: 96 };
const emailIn = (frame: EmailFrame) =>
  customerEmail(frame, 'uk', { subject: 'Тема', text: ['Текст'], html: [paragraph('Текст')] });

describe('the design of emails to customers (ADR 0062)', () => {
  it('shows the logo within 240 × 48 px, with the name for those who see no images', () => {
    const { html } = emailIn({ ...TEST_FRAME, logo: LOGO });
    expect(html).toContain(`src="${LOGO.url}" alt="Shop" width="240" height="24"`);
    const small = emailIn({ ...TEST_FRAME, logo: { ...LOGO, width: 100, height: 40 } });
    // Never enlarged: it would be blurred.
    expect(small.html).toContain('width="100" height="40"');
  });

  it('shows the name as text without a logo', () => {
    const { html } = emailIn(TEST_FRAME);
    expect(html).not.toContain('<img');
    expect(html).toMatch(/<a class="e-text" href="https:\/\/shop\.example\.ua"[^>]*>Shop<\/a>/);
  });

  it('ends with the contacts, in the text part too', () => {
    const { html, text } = emailIn(TEST_FRAME);
    expect(html).toContain('href="tel:+380441234567"');
    expect(html).toContain('href="mailto:help@shop.example.ua"');
    expect(text).toBe(
      [
        'Текст',
        '',
        'Shop',
        'https://shop.example.ua',
        '+380 44 123 45 67',
        'help@shop.example.ua',
        '9:00-18:00',
      ].join('\n'),
    );
    const contacts = { phone: null, email: 'help@shop.example.ua', hours: null };
    const fewer = emailIn({ ...TEST_FRAME, contacts });
    expect(fewer.html).not.toContain('tel:');
    expect(fewer.text).toMatch(/shop\.example\.ua\nhelp@shop\.example\.ua$/);
  });

  it('escapes whatever it is given', () => {
    const bad = `"><script>x</script>`;
    const frame: EmailFrame = {
      shopName: bad,
      shopUrl: `https://shop.example/${bad}`,
      logo: { ...LOGO, url: bad },
      contacts: { phone: `+38044${bad}`, email: bad, hours: bad },
    };
    const html = [
      paragraph(bad),
      smallPrint(bad, { url: bad, label: bad }),
      button(bad, bad),
      rows([{ label: bad, value: bad }]),
    ];
    for (const logo of [frame.logo, null]) {
      const email = customerEmail({ ...frame, logo }, 'uk', { subject: bad, text: [], html });
      expect(email.html).not.toContain('<script');
      expect(email.html).not.toContain('""');
    }
  });

  it('breaks long words, so that a link in a note does not widen the email, but never an amount', () => {
    const word = 'x'.repeat(300);
    const breaks = (html: string) =>
      /style="[^"]*overflow-wrap: anywhere; word-break: break-word;[^"]*">x{300}</.test(html);
    for (const html of [paragraph(word), strongParagraph(word), smallPrint(word)]) {
      expect(breaks(html)).toBe(true);
    }
    const row = rows([{ label: word, value: '12 345,00 ₴' }]);
    expect(breaks(row)).toBe(true);
    expect(row).toMatch(/style="(?![^"]*overflow-wrap)[^"]*white-space: nowrap;">12 345,00 ₴</);
    const { html } = customerEmail(TEST_FRAME, 'uk', { subject: word, text: [], html: [] });
    expect(breaks(html)).toBe(true);
  });

  it('keeps the line breaks of a text', () => {
    expect(paragraph('один\r\nдва\n<b>')).toContain('один<br>два<br>&lt;b&gt;');
  });

  it('stays far below the 102 KB at which Gmail cuts an email, with the 50 lines of a full cart', () => {
    const line = { label: 'Льон з бавовною, темно-синій 12,5 м'.repeat(3), value: '12 345,00 ₴' };
    const { html } = customerEmail(TEST_FRAME, 'uk', {
      subject: 'Тема',
      text: [],
      html: [rows(Array.from({ length: 50 }, () => line))],
    });
    expect(Buffer.byteLength(html)).toBeLessThan(80_000);
  });

  it('writes a Ukrainian number in groups, and any other as it is', () => {
    expect(shownPhone('+380501234567')).toBe('+380 50 123 45 67');
    expect(shownPhone('+48123456789')).toBe('+48123456789');
  });
});
