import { IMAGE_CONTENT_TYPES, MAX_TEXT_IMAGES } from '@shop/contracts';
import { Button, cn, FormField, Photo } from '@shop/ui';
import type { Editor } from '@tiptap/react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

import { FloatingBox } from './floating-box';
import { useImagesUrl } from './staff-rich-text';
import { imageCount, insertImage, photosNearby, selectedImage } from './text-image';
import type { TextImageProblem } from './text-image-problem';
import { uploadTextImage } from './upload-text-image';

type Problem = TextImageProblem | 'too_many';

interface ImageBoxProps {
  editor: Editor;
  controls: string;
  onClose: () => void;
}

/** Adds a photo to a text (#636), or changes what the selected one is described as. */
export function ImageBox({ editor, controls, onClose }: ImageBoxProps) {
  const t = useTranslations('RichText');
  const [chosen] = useState(() => selectedImage(editor));
  const [nearby] = useState(() => (chosen === undefined ? photosNearby(editor) : []));
  const [reused, setReused] = useState<(typeof nearby)[number] | null>(null);
  const imagesUrl = useImagesUrl();
  const [alt, setAlt] = useState(chosen?.alt ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [checked, setChecked] = useState(false);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const first = useRef<HTMLInputElement>(null);
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    first.current?.focus({ preventScroll: true });
    return () => {
      closed.current = true;
    };
  }, []);

  const save = async () => {
    if (sending) return;
    setChecked(true);
    const words = alt.trim();
    if (words === '') return;
    if (chosen !== undefined) {
      editor.chain().updateAttributes('image', { alt: words }).run();
      onClose();
      return;
    }
    if (file === null && reused === null) return;
    if (imageCount(editor) >= MAX_TEXT_IMAGES) {
      setProblem('too_many');
      return;
    }
    const add = (key: string) => {
      insertImage(editor, { src: key, alt: words });
      onClose();
    };
    if (reused !== null) add(reused.key);
    if (file === null) return;
    setProblem(null);
    setSending(true);
    const added = await uploadTextImage(file);
    // Closed meanwhile: the file is not wanted any more, and the nightly sweep removes it.
    if (closed.current) return;
    setSending(false);
    if ('problem' in added) {
      setProblem(added.problem);
      return;
    }
    add(added.key);
  };

  return (
    <FloatingBox
      editor={editor}
      height={nearby.length === 0 ? 300 : 420}
      onEnter={() => void save()}
      onClose={onClose}
    >
      {nearby.length > 0 && (
        <div role="group" aria-label={t('photosNearby')} className="flex flex-col gap-1.5">
          <p className="text-sm font-medium">{t('photosNearby')}</p>
          <div className="flex max-h-36 flex-wrap gap-2 overflow-y-auto p-1">
            {nearby.map((photo) => (
              <button
                key={photo.key}
                type="button"
                aria-pressed={photo === reused}
                title={photo.alt}
                disabled={sending}
                className={cn(
                  'relative size-16 border outline-ring focus-visible:outline-3',
                  photo === reused && 'border-foreground ring-2 ring-foreground',
                )}
                onClick={() => {
                  setReused(photo === reused ? null : photo);
                  setFile(null);
                  setProblem(null);
                  if (first.current !== null) first.current.value = '';
                }}
              >
                <Photo
                  url={`${imagesUrl}/${photo.key}`}
                  copies={[]}
                  drawnWidth="64px"
                  alt={photo.alt}
                />
              </button>
            ))}
          </div>
        </div>
      )}
      {chosen === undefined && (
        <FormField
          name={`${controls}-image`}
          // Of no form: saving the text must not send the file along.
          form=""
          type="file"
          label={nearby.length === 0 ? t('photoFile') : t('photoFileNew')}
          hint={t('photoFileHint')}
          error={checked && file === null && reused === null ? t('photoFileMissing') : undefined}
          accept={IMAGE_CONTENT_TYPES.join(',')}
          disabled={sending}
          ref={first}
          onChange={({ target }) => {
            setFile(target.files?.[0] ?? null);
            setReused(null);
            setProblem(null);
          }}
        />
      )}
      <FormField
        name={`${controls}-image-alt`}
        form=""
        label={t('photoAlt')}
        hint={reused === null ? t('photoAltHint') : t('photoAltNearby', { alt: reused.alt })}
        error={checked && alt.trim() === '' ? t('photoAltMissing') : undefined}
        value={alt}
        maxLength={200}
        autoComplete="off"
        disabled={sending}
        ref={chosen === undefined ? undefined : first}
        onChange={({ target }) => {
          setAlt(target.value);
        }}
      />
      {/* Always there, so a screen reader hears what happens. */}
      <p aria-live="polite" className="text-sm text-destructive empty:hidden">
        {problem !== null && t(`photoProblems.${problem}`)}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" aria-disabled={sending} onClick={() => void save()}>
          {sending ? t('photoSending') : chosen === undefined ? t('addPhoto') : t('savePhotoAlt')}
        </Button>
        {chosen !== undefined && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              editor.chain().deleteSelection().run();
              onClose();
            }}
          >
            {t('removePhoto')}
          </Button>
        )}
        <Button type="button" variant="outline" onClick={onClose}>
          {t('cancel')}
        </Button>
      </div>
    </FloatingBox>
  );
}
