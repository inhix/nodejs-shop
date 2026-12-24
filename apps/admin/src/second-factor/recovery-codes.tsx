'use client';

import { Alert, AlertDescription, Button } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { CopyButton } from './copy-button';

interface RecoveryCodesProps {
  codes: readonly string[];
  onSaved: () => void;
}

/** The only time these codes are shown: the API keeps hashes (ADR 0037). */
export function RecoveryCodes({ codes, onSaved }: RecoveryCodesProps) {
  const t = useTranslations('SecondFactor.codes');
  const download = () => {
    const text = [t('fileTitle'), '', ...codes, ''].join('\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = t('fileName');
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="flex flex-col gap-4">
      <Alert role="note">
        <AlertDescription>{t('warning')}</AlertDescription>
      </Alert>
      <p className="max-w-prose">{t('use')}</p>
      <ul className="grid gap-x-8 gap-y-1 font-mono text-base sm:grid-cols-[max-content_max-content]">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap items-start gap-2">
        <Button type="button" variant="outline" className="h-10 px-4" onClick={download}>
          {t('download')}
        </Button>
        <CopyButton text={codes.join('\n')} label={t('copy')} />
      </div>
      <Button type="button" className="h-10 self-start px-4" onClick={onSaved}>
        {t('saved')}
      </Button>
    </div>
  );
}
