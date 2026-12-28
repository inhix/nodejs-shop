import { RichText } from '@shop/ui/rich-text';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

const html = (text: string, heading: 2 | 3 = 2) =>
  renderToStaticMarkup(
    createElement(RichText, { text, heading, imagesUrl: 'https://media.example/x' }),
  ).replace(/ class="[^"]*"/g, '');

describe('RichText (#636)', () => {
  it('shows headings under the page’s own ones', () => {
    expect(html('## Льон\n\n### Догляд')).toBe('<div><h2>Льон</h2><h3>Догляд</h3></div>');
    expect(html('## Льон\n\n### Догляд', 3)).toBe('<div><h3>Льон</h3><h4>Догляд</h4></div>');
  });

  it('skips no level in a text with subheadings only', () => {
    expect(html('### Догляд', 3)).toBe('<div><h3>Догляд</h3></div>');
  });

  it('shows bold, italic, links, line breaks and lists', () => {
    expect(html('**а** *б* [в](/catalog)\nг\n\n- один\n- два\n  1. три')).toBe(
      '<div><p><strong>а</strong> <em>б</em> <a href="/catalog">в</a><br/>г</p>' +
        '<ul><li>один</li><li>два<ol start="1"><li>три</li></ol></li></ul></div>',
    );
  });

  it('shows an image with its description, and keeps room for it', () => {
    const key = 'texts/019b5e6a-1111-7222-8333-444455556666-600x400.png';
    expect(html(`![Сукня "Літо"](${key})`)).toBe(
      `<div><img src="https://media.example/x/${key}" alt="Сукня &quot;Літо&quot;" ` +
        'width="600" height="400" loading="lazy" decoding="async"/></div>',
    );
  });

  it('fills in the seller’s details, which format nothing and may be missing (#734)', () => {
    const filled = renderToStaticMarkup(
      createElement(RichText, {
        text: 'Пишіть: **{{sellerEmail}}**, [лист](mailto:{{sellerEmail}}), {{sellerAddress}}, {{sellerPhone}}, {{other}}',
        heading: 2,
        imagesUrl: '',
        details: {
          values: { sellerEmail: 'shop@example.com', sellerAddress: '*вул.* <b>Тестова</b>' },
          missing: '[буде додано]',
        },
      }),
    );
    expect(filled).toContain(
      '<p>Пишіть: <strong>shop@example.com</strong>, <a href="mailto:shop@example.com">лист</a>, ' +
        '*вул.* &lt;b&gt;Тестова&lt;/b&gt;, <mark>[буде додано]</mark>, {{other}}</p>',
    );
  });

  it('never makes a text part of the page’s code', () => {
    const shown = html(
      '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[а](javascript:alert(1)) [б](/x"onclick="y)',
    );
    expect(shown).not.toMatch(/<(?:script|img)|href="javascript|"onclick/);
    expect(shown).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});
