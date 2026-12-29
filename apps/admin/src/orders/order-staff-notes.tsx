'use client';

import { MAX_STAFF_NOTE_LENGTH } from '@shop/contracts';
import type { AdminOrder } from '@shop/contracts';
import { Alert, AlertDescription, Button, buttonVariants } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState, useState } from 'react';

import { typedIn } from '../products/form-input';
import { keepingTyped } from '@shop/next-session/lost-answer';
import { TextAreaField } from '../staff/text-area-field';
import { ANSWER, useAnswerFocus } from '../staff/use-answer-focus';
import { OrderSection } from './order-section';
import { changeStaffNotes } from './staff-note-actions';
import type { StaffNoteState } from './staff-note-state';
import { useOrderTime } from './use-order-time';

const send = keepingTyped<StaffNoteState>(changeStaffNotes, (form) => ({
  action: form.has('noteId') ? 'remove' : 'add',
  result: 'unavailable',
  typed: typedIn(form, ['staffNote']).staffNote,
}));

interface OrderStaffNotesProps {
  orderId: string;
  notes: AdminOrder['staffNotes'];
  /** Who is looking: only one's own notes can be deleted. */
  staffId: string | null;
}

/** What colleagues wrote about the order, newest first, and the form for one more (#705). */
export function OrderStaffNotes({ orderId, notes, staffId }: OrderStaffNotesProps) {
  const t = useTranslations('StaffNotes');
  const time = useOrderTime();
  const [state, run, pending] = useActionState(send, {});
  const area = useAnswerFocus<HTMLDivElement>(state, pending);
  const { action: last, result } = state;
  const { refused, added } = useNewNote(state);
  return (
    <OrderSection id="order-staff-notes" title={t('title')}>
      <div ref={area} className="flex flex-col gap-3">
        <div {...ANSWER} className="outline-none">
          {last !== undefined && result !== undefined && (
            <Alert role="note" variant={result === 'done' ? 'default' : 'destructive'}>
              <AlertDescription>
                {result === 'done' ? t(`done.${last}`) : t(`refusals.${result}`)}
              </AlertDescription>
            </Alert>
          )}
        </div>
        {/* A note added here folds the form up again; a colleague's leaves it as it is. */}
        <details key={added} open={refused !== undefined}>
          <summary className={SUMMARY}>{t('add')}</summary>
          <form action={run} className="mt-3 flex flex-col gap-3 border-l-2 border-foreground pl-4">
            <input type="hidden" name="orderId" value={orderId} />
            <TextAreaField
              name="staffNote"
              label={t('field')}
              hint={t('hint')}
              maxLength={MAX_STAFF_NOTE_LENGTH}
              required
              defaultValue={refused?.typed}
              error={refused?.invalid === true ? t('invalid') : undefined}
            />
            <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
              {pending ? t('working') : t('save')}
            </Button>
          </form>
        </details>
        {notes.length > 0 && (
          <ul className="flex flex-col divide-y border-y">
            {notes.map((note) => (
              <li key={note.id} className="flex flex-col gap-1 py-3">
                <p className="text-muted-foreground">
                  {t('by', {
                    name: note.authorName ?? t('unknownAuthor'),
                    date: time(note.createdAt),
                  })}
                </p>
                {note.text === null ? (
                  <p className="text-muted-foreground italic">{t('deleted')}</p>
                ) : (
                  <p className="text-base break-words whitespace-pre-line">{note.text}</p>
                )}
                {note.text !== null && note.authorId === staffId && (
                  <details>
                    <summary className="w-fit cursor-pointer text-primary underline-offset-4 hover:underline">
                      {t('remove')}
                    </summary>
                    <form action={run} className="mt-2 flex flex-col items-start gap-2">
                      <input type="hidden" name="orderId" value={orderId} />
                      <input type="hidden" name="noteId" value={note.id} />
                      <p>{t('removeAdvice')}</p>
                      <Button
                        type="submit"
                        variant="outline"
                        className="h-10 px-4"
                        disabled={pending}
                      >
                        {pending ? t('working') : t('removeConfirm')}
                      </Button>
                    </form>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </OrderSection>
  );
}

/** The new note's own last refusal, which deleting another note does not end, and how many it added. */
function useNewNote(state: StaffNoteState) {
  const [note, setNote] = useState<{
    state: StaffNoteState;
    refused?: StaffNoteState;
    added: number;
  }>({ state, added: 0 });
  if (note.state === state) return note;
  const next =
    state.action !== 'add'
      ? { ...note, state }
      : state.result === 'done'
        ? { state, added: note.added + 1 }
        : { state, refused: state, added: note.added };
  setNote(next);
  return next;
}

const SUMMARY = buttonVariants({
  variant: 'outline',
  className:
    'h-auto min-h-10 cursor-pointer list-none px-4 py-2 whitespace-normal [&::-webkit-details-marker]:hidden',
});
