'use client';

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
} from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { answerOr } from '@shop/next-session/lost-answer';
import { detailsToCopy, findCopySources } from './copy-details-actions';
import type { CopySource } from './copy-details-actions';
import { hasDetails } from './details-fill';
import type { DetailValues } from './details-fill';

export type CopyMode = 'fields' | 'values';

interface CopyDetailsProps {
  /** The product being edited: not offered. */
  productId: string;
  onCopy: (from: DetailValues, mode: CopyMode, name: string) => void;
}

/**
 * Finds another product and copies its details into the form (#719). The dialog is drawn outside the
 * product's form, but React passes its events on to it: so no form of its own, and Enter is ours.
 */
export function CopyDetails({ productId, onCopy }: CopyDetailsProps) {
  const t = useTranslations('Templates.copy');
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [found, setFound] = useState<readonly CopySource[]>();
  const [problem, setProblem] = useState<'unavailable' | 'nothing'>();
  const [busy, setBusy] = useState(false);

  const search = async () => {
    if (busy || text.trim() === '') return;
    setBusy(true);
    const products = await answerOr(
      () => findCopySources(text),
      () => null,
    );
    setBusy(false);
    setProblem(products === null ? 'unavailable' : undefined);
    setFound(products?.filter(({ id }) => id !== productId));
  };

  const copy = async (source: CopySource, mode: CopyMode) => {
    setBusy(true);
    const details = await answerOr(
      () => detailsToCopy(source.id),
      () => null,
    );
    setBusy(false);
    if (details === null) setProblem('unavailable');
    else if (!hasDetails(details)) setProblem('nothing');
    else {
      setProblem(undefined);
      setOpen(false);
      onCopy(details, mode, source.name);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" className="h-10 px-4">
          {t('open')}
        </Button>
      </DialogTrigger>
      <DialogContent
        closeLabel={t('close')}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
      >
        <DialogTitle>{t('title')}</DialogTitle>
        <DialogDescription>{t('about')}</DialogDescription>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="copy-search">{t('search')}</Label>
          <div className="flex gap-2">
            <Input
              id="copy-search"
              value={text}
              onChange={(event) => {
                setText(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                void search();
              }}
              maxLength={100}
              autoComplete="off"
            />
            <Button type="button" onClick={() => void search()}>
              {t('find')}
            </Button>
          </div>
        </div>
        <div aria-live="polite" className="empty:hidden">
          {busy && t('working')}
          {!busy && problem !== undefined && <p className="text-destructive">{t(problem)}</p>}
          {!busy && problem === undefined && found?.length === 0 && t('notFound')}
        </div>
        {found !== undefined && found.length > 0 && (
          <ul className="flex flex-col divide-y border-y">
            {found.map((source) => (
              <li key={source.id} className="flex flex-col gap-2 py-3">
                <span className="font-medium break-words">{source.name}</span>
                <div className="flex flex-wrap gap-2">
                  {(['fields', 'values'] as const).map((mode) => (
                    <Button
                      key={mode}
                      type="button"
                      variant="outline"
                      disabled={busy}
                      aria-label={t(`${mode}Named`, { name: source.name })}
                      onClick={() => void copy(source, mode)}
                    >
                      {t(mode)}
                    </Button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
