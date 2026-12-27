import { IMAGE_CONTENT_TYPES, MAX_TEXT_IMAGES } from '@shop/contracts';
import { Button, FormField } from '@shop/ui';
import type { Editor } from '@tiptap/react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

import { FloatingBox } from './floating-box';
import { imageCount, insertImage, selectedImage } from './text-image';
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
    if (file === null) return;
    if (imageCount(editor) >= MAX_TEXT_IMAGES) {
      setProblem('too_many');
      return;
    }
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
    insertImage(editor, { src: added.key, alt: words });
    onClose();
  };

  return (
    <FloatingBox editor={editor} height={300} onEnter={() => void save()} onClose={onClose}>
      {chosen === undefined && (
        <FormField
          name={`${controls}-image`}
          // Of no form: saving the text must not send the file along.
          form=""
          type="file"
          label={t('photoFile')}
          hint={t('photoFileHint')}
          error={checked && file === null ? t('photoFileMissing') : undefined}
          accept={IMAGE_CONTENT_TYPES.join(',')}
          disabled={sending}
          ref={first}
          onChange={({ target }) => {
            setFile(target.files?.[0] ?? null);
            setProblem(null);
          }}
        />
      )}
      <FormField
        name={`${controls}-image-alt`}
        form=""
        label={t('photoAlt')}
        hint={t('photoAltHint')}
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
