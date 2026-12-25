import type { AdminProduct } from '@shop/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { productTextRequest, suggestText } from './product-text-request';

const CATEGORY = { id: '01937a5e-0000-7000-8000-000000000002', name: 'Тканини', level: 1 };
const variants = ['синій', 'молочний', 'синій'].map((color) => ({ attributes: { color } }));
const PRODUCT = { variants } as unknown as Pick<AdminProduct, 'variants'>;

function form(over: Record<string, string> = {}): FormData {
  const data = new FormData();
  const fields = {
    nameUk: ' Льон ',
    descriptionUk: 'Опис.\r\nЩе рядок.',
    categoryId: CATEGORY.id,
    composition: '[["linen","100"]]',
    widthCm: '150',
    densityGsm: '180',
    pattern: 'plain',
    careUk: 'Прати окремо',
    samplePrice: '15',
    extra: '[]',
    textHint: 'для суконь',
    ...over,
  };
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}
const of = (action: 'write' | 'improve' | 'translate', over?: Record<string, string>) =>
  productTextRequest(action, form(over), PRODUCT, [CATEGORY]);

describe('what the form asks the helper for (#563)', () => {
  it('is what the form says now, and nothing more', () => {
    expect(of('write')).toEqual({
      action: 'write',
      product: {
        name: 'Льон',
        category: 'Тканини',
        composition: [{ fibre: 'linen', percent: 100 }],
        widthCm: 150,
        densityGsm: 180,
        pattern: 'plain',
        colors: ['синій', 'молочний'],
      },
      hint: 'для суконь',
    });
    expect(of('improve')).toMatchObject({ description: 'Опис.\nЩе рядок.' });
    expect(of('improve')).not.toHaveProperty('hint');
  });

  it('leaves out what is empty or only half typed', () => {
    const { product } = of('write', {
      composition: '[["linen","70"]]',
      widthCm: '1',
      densityGsm: '',
      pattern: '',
    });
    expect(JSON.parse(JSON.stringify(product))).toEqual({
      name: 'Льон',
      category: 'Тканини',
      colors: ['синій', 'молочний'],
    });
  });
});

describe('suggestText', () => {
  const answered = (status: number, body: unknown) => {
    const fetched = vi.fn(() => Promise.resolve(Response.json(body, { status })));
    vi.stubGlobal('fetch', fetched);
    return fetched;
  };
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the suggestion', async () => {
    answered(200, { description: 'Новий опис.' });
    expect(await suggestText(of('write'))).toEqual({
      ok: true,
      text: { description: 'Новий опис.' },
    });
  });

  it('asks nobody when there is nothing to work with', async () => {
    const fetched = answered(200, {});
    expect(await suggestText(of('write', { nameUk: ' ' }))).toMatchObject({ problem: 'no_name' });
    expect(await suggestText(of('improve', { descriptionUk: '' }))).toMatchObject({
      problem: 'no_description',
    });
    expect(fetched).not.toHaveBeenCalled();
    await suggestText(of('translate', { descriptionUk: '' }));
    expect(fetched).toHaveBeenCalledOnce();
  });

  it.each([
    [422, 'text_refused', 'refused'],
    [422, 'text_too_long', 'too_long'],
    [429, 'rate_limited', 'limit'],
    [403, 'forbidden', 'signed_out'],
    [503, 'assistant_unavailable', 'unavailable'],
  ])('explains %i %s', async (status, code, problem) => {
    answered(status, { code });
    expect(await suggestText(of('write'))).toEqual({ ok: false, problem });
  });
});
