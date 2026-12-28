import type { AdminOrder } from '@shop/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { ORDER, shown, STAFF } from './order-example';
import { changeStaffNotes } from './staff-note-actions';
import { staffNoteRefusalOf } from './staff-note-state';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ refresh }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const NOTE = '01937a5e-0000-7000-8000-00000000000c';
const words = messages.StaffNotes;
const NOTES = `/admin/orders/${ORDER.id}/notes`;

const note = (over: Partial<AdminOrder['staffNotes'][number]> = {}) => ({
  id: NOTE,
  text: 'Не <b>відповідає</b>',
  authorId: STAFF,
  authorName: 'Тестова Марія',
  createdAt: '2026-12-23T22:40:00.000Z',
  deletedAt: null,
  ...over,
});

function stubApi(answer: () => Response | Promise<Response>) {
  const sent: { call: string; body: string }[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    const call = `${request.method} ${new URL(request.url).pathname}`;
    sent.push({ call, body: await request.text() });
    return answer();
  });
  return sent;
}

function run(fields: Record<string, string>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return changeStaffNotes({}, form);
}

describe('changeStaffNotes', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    refresh.mockClear();
  });

  it('adds a note over several lines and loads the page again', async () => {
    const sent = stubApi(() => Response.json({}, { status: 201 }));

    const state = await run({ orderId: ORDER.id, staffNote: ' Не відповідає\r\nЗавтра ще раз ' });

    expect(state).toEqual({ action: 'add', result: 'done' });
    expect(sent).toEqual([
      { call: `POST ${NOTES}`, body: JSON.stringify({ text: 'Не відповідає\nЗавтра ще раз' }) },
    ]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('sends nothing when nothing is written, or the order is not one', async () => {
    const sent = stubApi(() => Response.json({}));

    expect(await run({ orderId: ORDER.id, staffNote: ' ' })).toMatchObject({ invalid: true });
    expect(await run({ orderId: '../x', staffNote: 'Так' })).toMatchObject({ result: 'generic' });
    expect(await run({ orderId: ORDER.id, noteId: '../x' })).toMatchObject({ result: 'generic' });
    expect(sent).toEqual([]);
  });

  it('keeps what was typed when the shop does not answer', async () => {
    stubApi(() => Promise.reject(new TypeError('fetch failed')));

    expect(await run({ orderId: ORDER.id, staffNote: 'Не відповідає' })).toEqual({
      action: 'add',
      result: 'unavailable',
      typed: 'Не відповідає',
    });
  });

  it('deletes a note by its ID', async () => {
    const sent = stubApi(() => Response.json({}));

    const state = await run({ orderId: ORDER.id, noteId: NOTE });

    expect(state).toEqual({ action: 'remove', result: 'done' });
    expect(sent).toEqual([{ call: `DELETE ${NOTES}/${NOTE}`, body: '' }]);
  });

  it('knows every refusal it has words for, and calls the rest generic', () => {
    for (const code of Object.keys(words.refusals)) expect(staffNoteRefusalOf(code)).toBe(code);
    expect(staffNoteRefusalOf('something_new')).toBe('generic');
  });
});

describe('the notes on the order page', () => {
  it('shows who wrote what, as text, and offers to delete one of your own', () => {
    const page = shown({ staffNotes: [note()] });
    expect(page).toContain('Не &lt;b&gt;відповідає&lt;/b&gt;');
    expect(page).toContain('Тестова Марія, ');
    expect(page).toContain(words.removeConfirm);
  });

  it("does not offer to delete a colleague's, or one deleted already", () => {
    const colleague = shown({ staffNotes: [note({ authorId: ORDER.id })] });
    expect(colleague).not.toContain(words.removeConfirm);
    const deleted = shown({ staffNotes: [note({ text: null, deletedAt: note().createdAt })] });
    expect(deleted).toContain(words.deleted);
    expect(deleted).not.toContain(words.removeConfirm);
  });
});
