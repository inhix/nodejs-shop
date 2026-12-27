'use client';

import { IMAGE_CONTENT_TYPES } from '@shop/contracts';
import type { AdminCategoryListItem, PhotoCopy } from '@shop/contracts';
import { Alert, AlertDescription, Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState, useEffect, useState } from 'react';

import { SmallImage } from '../images/small-image';
import { fileProblem, sendFile, withoutHiddenData } from '../images/upload-file';
import { removePhoto, setPhoto, startPhotoUpload } from './category-photo-actions';
import type { PhotoState } from './category-photo-state';

interface Chosen {
  readonly file: File;
  /** A `blob:` address that shows the file before it is sent. */
  readonly preview: string;
}

/**
 * The file just chosen, or the saved photo. Without the saved one's copies for the file: the browser
 * prefers a copy, and would go on showing the old photo.
 */
export function photoToShow(
  { imageUrl, imageCopies }: Pick<AdminCategoryListItem, 'imageUrl' | 'imageCopies'>,
  preview: string | null,
): { url: string | null; copies: readonly PhotoCopy[] } {
  return preview === null ? { url: imageUrl, copies: imageCopies } : { url: preview, copies: [] };
}

/** The category's photo (#444): choose a file, see it, then save it; or remove the saved one. */
export function CategoryPhoto({ category }: { category: AdminCategoryListItem }) {
  const t = useTranslations('CategoryPhoto');
  const { id, version, imageUrl } = category;
  // Kept here, not in the form: the form is emptied after each try, a refused one too.
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [state, run, pending] = useActionState(async (_previous: PhotoState, form: FormData) => {
    let next: PhotoState = { problem: 'empty' };
    if (form.get('do') === 'remove') {
      next = result('removed', await removePhoto(id, version));
    } else if (chosen !== null) {
      next = await upload(id, version, chosen.file);
    }
    // Done either way: a file still chosen would hide what was just done.
    if (next.done !== undefined) setChosen(null);
    return next;
  }, {});
  useEffect(
    () => () => {
      if (chosen !== null) URL.revokeObjectURL(chosen.preview);
    },
    [chosen],
  );
  // About the file as soon as it is chosen, before anything is sent.
  const refused = chosen === null ? null : fileProblem(chosen.file);
  const shown = photoToShow(category, refused === null ? (chosen?.preview ?? null) : null);
  const problem = refused ?? state.problem;
  return (
    <section aria-label={t('title')} className="flex max-w-xl flex-col gap-3 border-t pt-6">
      <h2 className="text-lg font-semibold">{t('title')}</h2>
      {/* Always there, so a screen reader hears the result when it appears. */}
      <div aria-live="polite" className="empty:hidden">
        {problem !== undefined ? (
          <Alert role="note" variant="destructive">
            <AlertDescription>{t(`problems.${problem}`)}</AlertDescription>
          </Alert>
        ) : (
          state.done !== undefined &&
          chosen === null && (
            <Alert role="note">
              <AlertDescription>{t(`done.${state.done}`)}</AlertDescription>
            </Alert>
          )
        )}
      </div>
      <form action={run} className="flex flex-col items-start gap-4 sm:flex-row">
        <SmallImage {...shown} drawnWidth="160px" className="size-40" />
        <div className="flex min-w-0 flex-col gap-3 self-stretch sm:flex-1">
          <p className="text-sm">
            {shown.url !== imageUrl ? t('notSaved') : imageUrl === null ? t('none') : t('own')}
          </p>
          <FormField
            name="photo"
            type="file"
            label={imageUrl === null ? t('choose') : t('replace')}
            accept={IMAGE_CONTENT_TYPES.join(',')}
            hint={t('hint')}
            disabled={pending}
            onChange={({ target }) => {
              const file = target.files?.[0];
              if (file !== undefined) setChosen({ file, preview: URL.createObjectURL(file) });
            }}
          />
          <div className="flex flex-wrap gap-3">
            <Button
              type="submit"
              className="h-10 px-4"
              disabled={pending || chosen === null || refused !== null}
            >
              {pending ? t('working') : t('save')}
            </Button>
            {imageUrl !== null && (
              <Button
                type="submit"
                name="do"
                value="remove"
                variant="outline"
                className="h-10 px-4"
                disabled={pending}
              >
                {t('remove')}
              </Button>
            )}
          </div>
        </div>
      </form>
    </section>
  );
}

/** The three steps of ADR 0015: ask for a form, send the file to storage, confirm it. */
async function upload(id: string, version: number, file: File): Promise<PhotoState> {
  const photo = await withoutHiddenData(file);
  if (photo === null) return { problem: 'not_an_image' };
  const started = await startPhotoUpload(id, photo.type);
  if ('problem' in started) return started;
  if (!(await sendFile(started.upload, photo))) return { problem: 'not_sent' };
  return result('saved', await setPhoto(id, version, started.upload.key));
}

function result(
  done: 'saved' | 'removed',
  problem: Awaited<ReturnType<typeof setPhoto>>,
): PhotoState {
  return problem === null ? { done } : { problem };
}
