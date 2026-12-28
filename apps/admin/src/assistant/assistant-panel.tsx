'use client';

import { ASSISTANT_QUESTION_MAX } from '@shop/contracts';
import { guideFor, topicsOfPage } from '@shop/staff-guide';
import { Button } from '@shop/ui';
import { MessageCircleQuestionMark, X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';

import { AssistantAnswer } from './assistant-answer';
import type { DraftedRequest, Exchange } from './conversation';
import { RequestForm } from './request-form';
import { useAssistant } from './use-assistant';

const SUGGESTIONS = 3;
/** From this width the page makes room for the chat (`globals.css`). */
const BESIDE_THE_PAGE = '(min-width: 64rem)';

/**
 * The staff's helper (#549): a button on every page, and a chat beside the page. It opens only
 * when asked to, never covers the page on a computer, and keeps the conversation while the
 * person moves between pages, so they can follow its steps.
 */
export function AssistantPanel({ role, requests }: { role: string; requests: boolean }) {
  const t = useTranslations('Assistant');
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    // The button is back only after this render.
    requestAnimationFrame(() => button.current?.focus());
  };
  return (
    <>
      {!open && (
        <Button
          ref={button}
          type="button"
          // On phones in the header, where it covers nothing.
          className="fixed right-4 bottom-4 z-40 shadow-md max-md:top-1.5 max-md:right-2 max-md:bottom-auto max-md:shadow-none"
          onClick={() => {
            setOpen(true);
          }}
        >
          <MessageCircleQuestionMark aria-hidden="true" />
          {t('open')}
        </Button>
      )}
      <Chat role={role} requests={requests} open={open} onClose={close} />
    </>
  );
}

interface ChatProps {
  role: string;
  /** Whether this person can send requests to the developer. */
  requests: boolean;
  open: boolean;
  onClose: () => void;
}

function Chat({ role, requests, open, onClose }: ChatProps) {
  const t = useTranslations('Assistant');
  const locale = useLocale();
  const pathname = usePathname();
  const { exchanges, busy, ask, restart, changeRequest, sendRequest } = useAssistant(pathname);
  const [draft, setDraft] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  // The newest words stay in view while they are written, but not while a draft is edited.
  const last = exchanges.at(-1);
  const progress = `${String(exchanges.length)}:${String(last?.answer.length)}:${String(last?.end)}`;
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [progress, open]);

  if (!open) return null;

  const guide = guideFor(role, locale);
  const pages = ['/help', ...guide.flatMap(({ slug, page }) => [page, `/help/${slug}`])];
  const topics = topicsOfPage(guide, pathname);
  const suggestions = (topics[0] ?? guide[0])?.questions.slice(0, SUGGESTIONS) ?? [];

  const send = (question: string) => {
    if (busy || question.trim() === '') return;
    setDraft('');
    field.current?.focus();
    void ask(question.trim());
  };
  const onRestart = () => {
    restart();
    // This button goes away with the conversation; the keyboard must stay in the chat.
    field.current?.focus();
  };
  // On a phone the chat covers the page the link opens. The conversation is kept.
  const onFollow = () => {
    if (!window.matchMedia(BESIDE_THE_PAGE).matches) onClose();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') onClose();
  };

  return (
    <aside
      aria-labelledby={`${id}-title`}
      onKeyDown={onKeyDown}
      data-assistant
      className="fixed inset-0 z-40 flex flex-col border-l bg-background sm:left-auto sm:w-96"
    >
      <div className="flex items-center justify-between gap-2 border-b px-4 py-2">
        <h2 id={`${id}-title`} className="text-lg font-semibold">
          {t('title')}
        </h2>
        <div className="flex items-center gap-1">
          {exchanges.length > 0 && (
            <Button type="button" variant="ghost" size="sm" onClick={onRestart}>
              {t('restart')}
            </Button>
          )}
          <Button type="button" variant="ghost" size="icon-sm" onClick={onClose}>
            <X aria-hidden="true" />
            <span className="sr-only">{t('close')}</span>
          </Button>
        </div>
      </div>
      <div
        ref={log}
        role="log"
        aria-busy={busy}
        aria-label={t('conversation')}
        tabIndex={0}
        className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 text-sm"
      >
        <p>{t('hello')}</p>
        {requests && <p>{t('request.hello')}</p>}
        {exchanges.length === 0 && (
          <ul className="flex flex-col items-start gap-2">
            {suggestions.map(({ id: key, question }) => (
              <li key={key}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-auto py-1.5 text-left whitespace-normal"
                  onClick={() => {
                    send(question);
                  }}
                >
                  {question}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {exchanges.map((exchange, index) => (
          <ExchangeView
            key={index}
            exchange={exchange}
            pages={pages}
            onFollow={onFollow}
            replaced={exchanges.slice(index + 1).some(({ request }) => request !== undefined)}
            onChange={(request) => {
              changeRequest(index, request);
            }}
            onSend={(request) => {
              void sendRequest(index, request);
            }}
          />
        ))}
      </div>
      <form
        className="flex flex-col gap-2 border-t p-4"
        onSubmit={(event) => {
          event.preventDefault();
          send(draft);
        }}
      >
        <label htmlFor={`${id}-question`} className="text-sm font-medium">
          {t('question')}
        </label>
        <textarea
          ref={field}
          id={`${id}-question`}
          value={draft}
          rows={2}
          maxLength={ASSISTANT_QUESTION_MAX}
          aria-describedby={`${id}-privacy`}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onKeyDown={(event) => {
            // Enter sends, as in every chat. Not the Enter that ends composing a letter.
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            send(draft);
          }}
          className="field-sizing-content max-h-40 min-h-16 w-full border border-input bg-transparent px-2.5 py-1.5 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm"
        />
        <Button type="submit" aria-disabled={busy}>
          {t('send')}
        </Button>
        <p id={`${id}-privacy`} className="text-xs text-muted-foreground">
          {t('privacy')}
        </p>
      </form>
    </aside>
  );
}

interface ExchangeViewProps {
  exchange: Exchange;
  pages: readonly string[];
  onFollow: () => void;
  /** A later answer has a newer draft. */
  replaced: boolean;
  onChange: (request: DraftedRequest) => void;
  onSend: (request: DraftedRequest) => void;
}

function ExchangeView(props: ExchangeViewProps) {
  const { exchange, pages, onFollow, replaced, onChange, onSend } = props;
  const t = useTranslations('Assistant');
  const { question, answer, end, request } = exchange;
  // Two open drafts of one request would invite sending both.
  const outdated = replaced && request !== undefined && typeof request.state !== 'object';
  return (
    <div className="flex flex-col gap-3">
      <p className="ml-8 self-end bg-muted px-3 py-2 break-words whitespace-pre-wrap">
        <span className="sr-only">{t('you')} </span>
        {question}
      </p>
      {answer !== '' && <AssistantAnswer answer={answer} pages={pages} onFollow={onFollow} />}
      {outdated && <p className="text-muted-foreground">{t('request.replaced')}</p>}
      {request !== undefined && !outdated && (
        <RequestForm
          request={request}
          onChange={onChange}
          onSend={() => {
            onSend(request);
          }}
        />
      )}
      {end === null && answer === '' && <p className="text-muted-foreground">{t('thinking')}</p>}
      {end !== null && end !== 'complete' && (
        <p className="text-destructive">{t(`problems.${end}`)}</p>
      )}
    </div>
  );
}
