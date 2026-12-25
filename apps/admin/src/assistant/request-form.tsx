'use client';

import {
  REQUEST_ENGLISH_MAX,
  REQUEST_ORIGINAL_MAX,
  REQUEST_TEXT_MAX,
  REQUEST_TITLE_MAX,
  requestKindSchema,
} from '@shop/contracts';
import type { RequestDraft, SentRequest } from '@shop/contracts';
import { Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useRef } from 'react';

import { TextAreaField } from '../staff/text-area-field';
import { changed, hasContacts } from './conversation';
import type { DraftedRequest } from './conversation';

interface RequestFormProps {
  request: DraftedRequest;
  onChange: (request: DraftedRequest) => void;
  onSend: () => void;
}

/**
 * The request the helper drafted (#549): the administrator reads it, changes it and sends it.
 * Everything the developer will get is in plain sight, so nothing goes out unseen.
 */
export function RequestForm({ request, onChange, onSend }: RequestFormProps) {
  const t = useTranslations('Assistant.request');
  const { draft, edited, original, withOriginal, maybeSent, state } = request;
  if (typeof state === 'object') {
    return <Sent number={state.number} url={state.url} />;
  }
  const sending = state === 'sending';
  const change = (part: Partial<RequestDraft>) => {
    onChange(changed(request, part));
  };
  return (
    <form
      aria-label={t('title')}
      className="flex flex-col gap-3 border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!sending) onSend();
      }}
    >
      <fieldset disabled={sending} className="flex min-w-0 flex-col gap-3">
        <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
          <legend className="mb-1.5 font-medium">{t('kind')}</legend>
          {requestKindSchema.options.map((kind) => (
            <label key={kind} className="flex items-center gap-2">
              <input
                type="radio"
                name="request-kind"
                className="accent-primary"
                checked={draft.kind === kind}
                onChange={() => {
                  change({ kind });
                }}
              />
              {t(`kinds.${kind}`)}
            </label>
          ))}
        </fieldset>
        <FormField
          name="request-title"
          label={t('name')}
          value={draft.title}
          required
          maxLength={REQUEST_TITLE_MAX}
          onChange={(event) => {
            change({ title: event.target.value });
          }}
        />
        <TextAreaField
          name="request-text"
          label={t('text')}
          value={draft.text}
          required
          maxLength={REQUEST_TEXT_MAX}
          onChange={(event) => {
            change({ text: event.target.value });
          }}
        />
        {edited ? (
          <p className="text-muted-foreground">{t('noEnglish')}</p>
        ) : (
          <TextAreaField
            name="request-english"
            label={t('english')}
            className="min-h-16"
            value={draft.english}
            maxLength={REQUEST_ENGLISH_MAX}
            onChange={(event) => {
              change({ english: event.target.value });
            }}
          />
        )}
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="size-5 shrink-0"
            checked={withOriginal}
            onChange={(event) => {
              onChange({ ...request, withOriginal: event.target.checked, state: 'draft' });
            }}
          />
          {t('withOriginal')}
        </label>
        {withOriginal && (
          <TextAreaField
            name="request-original"
            label={t('original')}
            hint={t('originalHint')}
            className="min-h-16"
            value={original}
            maxLength={REQUEST_ORIGINAL_MAX}
            onChange={(event) => {
              onChange({ ...request, original: event.target.value, state: 'draft' });
            }}
          />
        )}
      </fieldset>
      <p role="status" className="empty:hidden">
        {hasContacts(request) && t('contacts')}
      </p>
      {maybeSent && (
        <p role="alert" className="text-destructive">
          {t('problems.maybe')}
        </p>
      )}
      {state !== 'draft' && state !== 'sending' && state !== 'maybe' && (
        <p role="alert" className="text-destructive">
          {t(`problems.${state}`)}
        </p>
      )}
      <Button type="submit" aria-disabled={sending}>
        {t(sending ? 'sending' : 'send')}
      </Button>
    </form>
  );
}

/** Takes the focus from the button that is gone, so the keyboard stays in the chat. */
function Sent({ number, url }: SentRequest) {
  const t = useTranslations('Assistant.request');
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    message.current?.focus();
  }, []);
  return (
    <p ref={message} role="status" tabIndex={-1} className="border border-foreground px-3 py-2">
      {t('sent', { number })}{' '}
      <a href={url} target="_blank" rel="noreferrer" className="underline">
        {t('open')}
      </a>
    </p>
  );
}
