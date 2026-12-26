'use client';

import { IMAGE_CONTENT_TYPES } from '@shop/contracts';
import { FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { fileProblem, sendFile, withoutHiddenData } from '../images/upload-file';
import { addPhoto, startPhotoUpload } from './photo-actions';
import type { PhotoProblem, Upload } from './photo-state';

/** Adds photos (#466): each chosen file is sent at once, one after another, to keep their order. */
export function PhotoUpload({ productId }: { productId: string }) {
  const t = useTranslations('ProductPhotos');
  const [uploads, setUploads] = useState<readonly Upload[]>([]);
  const busy = uploads.some(({ step }) => step === 'waiting' || step === 'sending');
  const send = async (files: readonly File[]) => {
    setUploads(files.map(({ name }) => ({ name, step: 'waiting' })));
    for (const [index, file] of files.entries()) {
      const mark = (step: Upload['step']) => {
        setUploads((now) => now.with(index, { name: file.name, step }));
      };
      mark('sending');
      mark((await upload(productId, file)) ?? 'added');
    }
  };
  return (
    <div className="flex max-w-xl flex-col gap-3">
      <FormField
        name="photos"
        type="file"
        multiple
        label={t('add')}
        hint={t('addHint')}
        accept={IMAGE_CONTENT_TYPES.join(',')}
        disabled={busy}
        onChange={({ target }) => {
          const files = [...(target.files ?? [])];
          // So the same file can be chosen again after it was refused.
          target.value = '';
          if (files.length > 0) void send(files);
        }}
      />
      {/* Always there, so a screen reader hears each result. */}
      <ul aria-live="polite" aria-label={t('uploads')} className="flex flex-col gap-1">
        {uploads.map(({ name, step }, index) => (
          <li key={index} className="break-words">
            <span className="font-medium">{name}</span>:{' '}
            {step === 'waiting' || step === 'sending' || step === 'added' ? (
              t(`steps.${step}`)
            ) : (
              <span className="text-destructive">{t(`problems.${step}`)}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The three steps of ADR 0015: ask for a form, send the file to storage, confirm it. */
async function upload(productId: string, file: File): Promise<PhotoProblem | null> {
  const refused = fileProblem(file);
  if (refused !== null) return refused;
  const photo = await withoutHiddenData(file);
  if (photo === null) return 'not_an_image';
  try {
    const started = await startPhotoUpload(productId, photo.type);
    if ('problem' in started) return started.problem;
    if (!(await sendFile(started.upload, photo))) return 'not_sent';
    return await addPhoto(productId, started.upload.key);
  } catch {
    // The admin itself was not reached: the other files still get their try.
    return 'unavailable';
  }
}
