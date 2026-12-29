'use client';

import type { AdminContactLinks, ContactNetwork } from '@shop/contracts';
import { Alert, AlertDescription, Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { answerOr } from '@shop/next-session/lost-answer';
import { startTransition, useActionState, useState } from 'react';
import { flushSync } from 'react-dom';

import { saveContactLinks } from './contact-links-actions';
import type { TypedContactLinks } from './contact-links-actions';
import { ContactLinkRow } from './contact-link-row';
import { CONTACT_GROUPS, moved, rowsOf } from './contact-links-state';
import type { ContactLinksState, ContactRow } from './contact-links-state';
import { useLastSaved } from './use-last-saved';

const send = (previous: ContactLinksState, typed: TypedContactLinks) =>
  answerOr<ContactLinksState>(
    () => saveContactLinks(previous, typed),
    () => ({ result: 'unavailable' }),
  );

/** The shop's social media and messengers (#685), saved together with one button. */
export function ContactLinksForm({ links: loaded }: { links: AdminContactLinks }) {
  const t = useTranslations('Settings');
  const [state, run, pending] = useActionState(send, {});
  const links = useLastSaved(loaded, state, pending);
  const { result, invalid = [] } = state;
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      {/* A saved list starts anew, with the links as the API stored them. */}
      <Fields
        key={links.version}
        links={links}
        invalid={invalid}
        pending={pending}
        onSave={(rows) => {
          startTransition(() => {
            run({ version: links.version, rows: [...rows] });
          });
        }}
      />
      {/* Always there, so a screen reader hears the message when it appears. */}
      <div aria-live="polite" className="empty:hidden">
        {result !== undefined && !pending && (
          <Alert role="note" variant={result === 'done' ? 'default' : 'destructive'}>
            <AlertDescription>{t(`results.${result}`)}</AlertDescription>
          </Alert>
        )}
      </div>
    </div>
  );
}

function Fields({
  links,
  invalid,
  pending,
  onSave,
}: {
  links: AdminContactLinks;
  invalid: readonly ContactNetwork[];
  pending: boolean;
  onSave: (rows: readonly ContactRow[]) => void;
}) {
  const t = useTranslations('Settings');
  const [rows, setRows] = useState<readonly ContactRow[]>(() => rowsOf(links));
  const change = (next: ContactRow) => {
    setRows((all) => all.map((row) => (row.network === next.network ? next : row)));
  };
  return (
    <form
      noValidate
      className="flex flex-col gap-8"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) onSave(rows);
      }}
    >
      {CONTACT_GROUPS.map(({ key, networks }) => {
        const own = rows.filter(({ network }) => networks.some((name) => name === network));
        return (
          <section key={key} aria-labelledby={`group-${key}`} className="flex flex-col gap-3">
            <h2 id={`group-${key}`} className="text-lg font-semibold">
              {t(`${key}.title`)}
            </h2>
            <p className="text-sm text-muted-foreground">{t(`${key}.about`)}</p>
            <ul className="flex flex-col divide-y border-y">
              {own.map((row, index) => (
                <ContactLinkRow
                  key={row.network}
                  row={row}
                  first={index === 0}
                  last={index === own.length - 1}
                  invalid={invalid.includes(row.network)}
                  onChange={change}
                  onMove={(by, button) => {
                    // Moving an element takes the keyboard's place away from it.
                    flushSync(() => {
                      setRows((all) => moved(all, row.network, by));
                    });
                    button.focus();
                  }}
                />
              ))}
            </ul>
          </section>
        );
      })}
      <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
        {pending ? t('saving') : t('save')}
      </Button>
    </form>
  );
}
