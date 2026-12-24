import { FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';

interface SlugFieldProps {
  /** The address now; none yet for a new product. */
  current?: string;
  value: string;
  error: string | undefined;
}

/** The product page's address, folded away: it is rarely typed, and changing it breaks links. */
export function SlugField({ current, value, error }: SlugFieldProps) {
  const t = useTranslations('ProductForm');
  return (
    <details open={value !== (current ?? '') || error !== undefined}>
      <summary className="cursor-pointer py-1 text-sm underline underline-offset-4">
        {t(current === undefined ? 'slugSet' : 'slugChange')}
      </summary>
      <div className="mt-2 flex flex-col gap-3 border-l-2 border-foreground pl-4">
        {current !== undefined && (
          <p className="text-sm">
            {t('slugNow', { slug: current })}
            <br />
            {t('slugWarning')}
          </p>
        )}
        <FormField
          name="slug"
          label={t('slug')}
          error={error}
          defaultValue={value}
          maxLength={100}
          autoComplete="off"
          spellCheck={false}
          hint={current === undefined ? t('slugHint') : undefined}
        />
      </div>
    </details>
  );
}
