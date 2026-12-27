import { describe, expect, it } from 'vitest';

import { Photo } from './photo.js';

const ORIGINAL = 'https://media.shop.example/products/a.jpg';
const COPIES = [
  { width: 160, url: 'https://media.shop.example/products/a-160.webp' },
  { width: 400, url: 'https://media.shop.example/products/a-400.webp' },
];

/** The `<img>`'s attributes, in the order they are written. */
function attributes(props: Partial<Parameters<typeof Photo>[0]> = {}): Record<string, unknown> {
  return Photo({ url: ORIGINAL, copies: COPIES, drawnWidth: '96px', alt: '', ...props })
    .props as Record<string, unknown>;
}

describe('Photo', () => {
  it('offers every copy with its width, and says how wide it is drawn', () => {
    expect(attributes()).toMatchObject({
      srcSet:
        'https://media.shop.example/products/a-160.webp 160w, https://media.shop.example/products/a-400.webp 400w',
      sizes: '96px',
      src: ORIGINAL,
      loading: 'lazy',
    });
  });

  it('names the copies before the original, which Safari would load first otherwise', () => {
    const names = Object.keys(attributes());
    expect(names.indexOf('srcSet')).toBeLessThan(names.indexOf('src'));
    expect(names.indexOf('sizes')).toBeLessThan(names.indexOf('src'));
  });

  it('shows the original while there are no copies', () => {
    expect(attributes({ copies: [] })).toMatchObject({ src: ORIGINAL, srcSet: undefined });
  });

  it("loads the page's main photo first", () => {
    expect(attributes({ eager: true, alt: 'Льон' })).toMatchObject({
      loading: 'eager',
      fetchPriority: 'high',
      alt: 'Льон',
    });
  });
});
