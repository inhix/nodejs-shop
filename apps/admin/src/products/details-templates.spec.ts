import type { DetailsTemplate } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { detailsToCopy, findCopySources } from './copy-details-actions';
import { fieldsIn, hasDetails, withFields, withValues } from './details-fill';
import type { DetailValues } from './details-fill';
import { compositionText, detailsInput, EMPTY_ROW, extraRowsIn } from './product-details-input';
import type { TypedExtraRow } from './product-details-input';
import { deleteTemplate, saveTemplate } from './template-actions';
import { TemplateList } from './template-list';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const ID = '01937a5e-0000-7000-8000-000000000001';

const row = (labelUk: string, valueUk = '', labelEn = '', valueEn = ''): TypedExtraRow => ({
  labelUk,
  valueUk,
  labelEn,
  valueEn,
  labelRu: '',
  valueRu: '',
});

function details(over: Partial<DetailValues>, rows: readonly TypedExtraRow[] = []): DetailValues {
  return {
    composition: '[]',
    widthCm: '',
    densityGsm: '',
    pattern: '',
    careUk: '',
    careEn: '',
    careRu: '',
    extra: JSON.stringify(rows),
    ...over,
  };
}

describe('filling the details (#719)', () => {
  it('adds the fields a product lacks, empty, and changes nothing typed', () => {
    const now = details({ widthCm: '150' }, [row('Плетіння', 'полотняне')]);
    const { values, added, left } = withFields(now, [
      { uk: ' плетіння', en: 'Weave' },
      { uk: 'Країна', en: 'Country' },
    ]);
    expect([added, left]).toEqual([1, 0]);
    expect(values.widthCm).toBe('150');
    expect(extraRowsIn(values.extra)).toEqual([
      row('Плетіння', 'полотняне'),
      row('Країна', '', 'Country'),
    ]);
  });

  it('says how many fields found no room among the 20', () => {
    const now = details(
      {},
      Array.from({ length: 19 }, (_, index) => row(`Поле ${String(index)}`, 'так')),
    );
    const filled = withFields(now, [{ uk: 'Країна' }, { uk: 'Усадка' }]);
    expect([filled.added, filled.left]).toEqual([1, 1]);
    expect(extraRowsIn(filled.values.extra)).toHaveLength(20);
  });

  it('copies the values another product has, and keeps the rest', () => {
    const linen = compositionText([['linen', '100']]);
    const now = details({ composition: linen, widthCm: '140', careUk: 'Прати', careEn: 'Wash' }, [
      row('Країна', 'Італія'),
      row('Усадка', '5%'),
    ]);
    const from = details({ widthCm: '150', pattern: 'plain', careUk: 'Не прати' }, [
      row('Країна', 'Литва', 'Country', 'Lithuania'),
      row('Плетіння', 'саржеве'),
    ]);
    expect(withValues(now, from)).toEqual({
      added: 1,
      left: 0,
      values: details(
        // The English care text was a translation of the one replaced.
        { composition: linen, widthCm: '150', pattern: 'plain', careUk: 'Не прати' },
        [
          row('Країна', 'Литва', 'Country', 'Lithuania'),
          row('Усадка', '5%'),
          row('Плетіння', 'саржеве'),
        ],
      ),
    });
    expect(withValues(now, details({})).values).toEqual(now);
  });

  it('takes only the names of the fields for a template, each once', () => {
    const now = details({}, [
      row('Плетіння ', 'саржеве', 'Weave', 'twill'),
      row('плетіння', 'інше'),
      row('', 'без назви'),
    ]);
    expect(fieldsIn(now)).toEqual([{ uk: 'Плетіння', en: 'Weave' }]);
  });

  it('knows a product without details', () => {
    expect(hasDetails(details({}))).toBe(false);
    expect(hasDetails(details({ widthCm: '150' }))).toBe(true);
    expect(hasDetails(details({}, [row('Країна', 'Литва')]))).toBe(true);
  });

  it('does not save a field nobody filled', () => {
    const typed = details({}, [row('Країна', ' '), row('Плетіння', 'саржеве'), EMPTY_ROW]);
    expect(detailsInput(typed).extra).toEqual([
      { label: { uk: 'Плетіння' }, value: { uk: 'саржеве' } },
    ]);
  });
});

describe('the actions', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    refresh.mockClear();
  });

  function stubApi(answer: () => Response) {
    const sent: { call: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      const { pathname, search } = new URL(request.url);
      const text = await request.text();
      sent.push({
        call: `${request.method} ${pathname}${decodeURIComponent(search)}`,
        body: text === '' ? null : (JSON.parse(text) as unknown),
      });
      return answer();
    });
    return sent;
  }

  const refusal = (status: number, code: string) =>
    Response.json({ type: 'about:blank', title: 'x', status, instance: '/x', code }, { status });

  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return data;
  };
  const FIELDS = JSON.stringify([
    { uk: 'Країна', en: '', ru: 'Страна' },
    { uk: '', en: ' ', ru: '' },
    // As a page opened before there was Russian sends them.
    { uk: 'Усадка', en: '' },
  ]);

  it('adds, changes and deletes a template', async () => {
    const sent = stubApi(() => new Response(null, { status: 204 }));
    const body = { name: 'Льон', fields: [{ uk: 'Країна', ru: 'Страна' }, { uk: 'Усадка' }] };
    const target = { id: ID, version: '2' };
    expect(await saveTemplate({}, form({ name: ' Льон ', fields: FIELDS }))).toEqual({
      saved: true,
    });
    await saveTemplate({}, form({ ...target, name: 'Льон', fields: FIELDS }));
    await deleteTemplate({}, form(target));
    expect(sent).toEqual([
      { call: 'POST /admin/details-templates', body },
      { call: `PATCH /admin/details-templates/${ID}`, body: { version: 2, ...body } },
      { call: `DELETE /admin/details-templates/${ID}?version=2`, body: null },
    ]);
  });

  it('says what is wrong, keeping the name, and sends nothing then', async () => {
    const sent = stubApi(() => refusal(409, 'details_template_taken'));
    const twice = JSON.stringify([
      { uk: 'Країна', en: '' },
      { uk: 'країна', en: '' },
    ]);
    for (const [fields, problem] of [
      [{ name: 'Льон', fields: '[]' }, 'fields_required'],
      [{ name: 'Льон', fields: 'не список' }, 'fields_required'],
      [{ name: '', fields: FIELDS }, 'name_invalid'],
      [{ name: 'Льон', fields: twice }, 'fields_invalid'],
    ] as const) {
      expect(await saveTemplate({}, form(fields))).toEqual({ problem, name: fields.name });
    }
    expect(sent).toEqual([]);
    expect(await saveTemplate({}, form({ name: 'Льон', fields: FIELDS }))).toEqual({
      problem: 'details_template_taken',
      name: 'Льон',
    });
  });

  it('looks for products to copy from, and says when the shop does not answer', async () => {
    const sent = stubApi(() => refusal(503, 'unavailable'));
    expect(await findCopySources('  ')).toEqual([]);
    expect(await detailsToCopy('me')).toBeNull();
    expect(sent).toEqual([]);
    expect(await findCopySources('льон')).toBeNull();
    expect(await detailsToCopy(ID)).toBeNull();
    expect(sent.map(({ call }) => call)).toEqual([
      expect.stringMatching(/^GET \/admin\/products\?.*q=льон/),
      `GET /admin/products/${ID}`,
    ]);
  });
});

it('the list names each template on its buttons, and says when there are none', () => {
  const show = (templates: DetailsTemplate[]) =>
    renderToStaticMarkup(
      createElement(NextIntlClientProvider, {
        locale: 'uk',
        messages,
        children: createElement(TemplateList, { templates }),
      }),
    );
  const AT = '2026-12-28T10:00:00.000Z';
  const fields = [{ uk: 'Плетіння' }, { uk: 'Країна', en: 'Country' }];
  const shown = show([{ id: ID, name: 'Льон', fields, version: 1, createdAt: AT, updatedAt: AT }]);
  for (const text of ['Змінити шаблон «Льон»', 'Видалити шаблон «Льон»', 'Плетіння, Країна']) {
    expect(shown).toContain(text);
  }
  expect(show([])).toContain(messages.Templates.none);
});
