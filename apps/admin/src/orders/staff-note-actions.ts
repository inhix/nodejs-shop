'use server';

import {
  addStaffNoteRequestSchema,
  idParamsSchema,
  staffNoteParamsSchema,
  withoutInvisible,
} from '@shop/contracts';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { refusalFrom } from './api-refusal';
import { staffNoteRefusalOf } from './staff-note-state';
import type { StaffNoteState } from './staff-note-state';

/** Adds a note for colleagues (#705), and loads the page again to show it. */
async function addNote(form: FormData): Promise<StaffNoteState> {
  const text = form.get('staffNote');
  const typed = typeof text === 'string' ? text.slice(0, 5000) : '';
  const path = idParamsSchema.safeParse({ id: form.get('orderId') });
  if (!path.success) return { action: 'add', result: 'generic', typed };
  const body = addStaffNoteRequestSchema.safeParse({
    text: withoutInvisible(typed.replaceAll('\r\n', '\n')),
  });
  if (!body.success) return { action: 'add', invalid: true, typed };
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.POST('/admin/orders/{id}/notes', { params: { path: path.data }, body: body.data }),
  );
  refresh();
  return refusal === null
    ? { action: 'add', result: 'done' }
    : { action: 'add', result: staffNoteRefusalOf(refusal), typed };
}

/** Deletes a note of one's own. The API keeps who wrote it and when. */
async function removeNote(form: FormData): Promise<StaffNoteState> {
  const path = staffNoteParamsSchema.safeParse({
    id: form.get('orderId'),
    noteId: form.get('noteId'),
  });
  if (!path.success) return { action: 'remove', result: 'generic' };
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.DELETE('/admin/orders/{id}/notes/{noteId}', { params: { path: path.data } }),
  );
  refresh();
  return { action: 'remove', result: refusal === null ? 'done' : staffNoteRefusalOf(refusal) };
}

/** All the forms share one action, so the block has one result to show. */
export async function changeStaffNotes(
  _previous: StaffNoteState,
  form: FormData,
): Promise<StaffNoteState> {
  return form.has('noteId') ? removeNote(form) : addNote(form);
}
