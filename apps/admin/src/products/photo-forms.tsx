'use client';

import type { AdminProductImage, AdminVariant } from '@shop/contracts';
import { Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { InLanguage, LanguageTabs, Original } from '../staff/language-tabs';
import { fieldIn, fieldsWith, TRANSLATIONS } from '../staff/languages';
import { SelectField } from '../staff/select-field';
import { useFirstInvalid } from '../staff/use-first-invalid';
import { useSeen } from '../staff/use-seen';
import { FormResult } from './form-result';
import { deletePhoto, savePhoto } from './photo-actions';
import { variantName } from './photo-state';
import type { PhotoField } from './photo-state';

interface PhotoFormProps {
  photo: AdminProductImage;
  variants: readonly AdminVariant[];
}

/** What a photo shows, in words, and the variant it is of (#466). */
export function PhotoForm({ photo, variants }: PhotoFormProps) {
  const t = useTranslations('ProductPhotos');
  const [state, run, pending] = useActionState(savePhoto, {});
  const form = useFirstInvalid(state, pending);
  const version = useSeen(photo.version, state, pending);
  const values = state.typed ?? {
    ...fieldsWith('alt', photo.alt),
    variantId: photo.variantId ?? '',
  };
  const field = (name: PhotoField) => {
    const error = state.errors?.[name];
    return { name, label: t(name), error: error === undefined ? undefined : t(`errors.${error}`) };
  };
  return (
    <form ref={form} action={run} noValidate>
      <fieldset disabled={pending} className="flex max-w-xl flex-col gap-4">
        <input type="hidden" name="id" value={photo.id} />
        <input type="hidden" name="version" value={version} />
        <LanguageTabs label={t('language')} values={values} answer={state}>
          <InLanguage language="uk">
            <FormField
              {...field('altUk')}
              lang="uk"
              hint={t('altHint')}
              defaultValue={values.altUk}
              maxLength={500}
              autoComplete="off"
            />
          </InLanguage>
          {TRANSLATIONS.map((language) => (
            <InLanguage key={language} language={language}>
              <FormField
                {...field(fieldIn(language, 'alt'))}
                lang={language}
                defaultValue={values[fieldIn(language, 'alt')]}
                maxLength={500}
                autoComplete="off"
              />
              <Original name="alt" />
            </InLanguage>
          ))}
        </LanguageTabs>
        <SelectField {...field('variantId')} hint={t('variantHint')} value={values.variantId}>
          <option value="">{t('allVariants')}</option>
          {variants.map((variant) => (
            <option key={variant.id} value={variant.id}>
              {variantName(variant)}
            </option>
          ))}
        </SelectField>
        <FormResult
          state={state}
          problem={state.problem === undefined ? undefined : t(`problems.${state.problem}`)}
        />
        <Button type="submit" className="h-10 self-start px-4">
          {pending ? t('working') : t('save')}
        </Button>
      </fieldset>
    </form>
  );
}

/** The question before a photo is deleted. When it is, its row goes with this form. */
export function PhotoDelete({ photo }: { photo: AdminProductImage }) {
  const t = useTranslations('ProductPhotos');
  const [{ problem }, run, pending] = useActionState(deletePhoto, {});
  return (
    <form action={run} className="flex flex-col gap-3">
      <input type="hidden" name="id" value={photo.id} />
      <input type="hidden" name="version" value={photo.version} />
      <p>{t('deleteQuestion')}</p>
      <FormResult
        state={{}}
        problem={problem === undefined ? undefined : t(`problems.${problem}`)}
      />
      <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
        {pending ? t('working') : t('deleteConfirm')}
      </Button>
    </form>
  );
}
