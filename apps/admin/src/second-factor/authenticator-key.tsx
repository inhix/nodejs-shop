'use client';

import type { SecondFactorSetup } from '@shop/contracts';
import { useTranslations } from 'next-intl';
import { QRCodeSVG } from 'qrcode.react';

import { CopyButton } from './copy-button';

/** The key for the app: a QR code drawn in the browser, or the same key to type or copy. */
export function AuthenticatorKey({ setup }: { setup: SecondFactorSetup }) {
  const t = useTranslations('SecondFactor.scan');
  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-prose">{t('intro')}</p>
      {/* Always black on white with the standard's quiet zone, whatever the theme. */}
      <QRCodeSVG value={setup.uri} size={240} marginSize={4} title={t('qrTitle')} />
      <div className="flex flex-col gap-2">
        <p className="max-w-prose">{t('byHand')}</p>
        <p className="font-mono text-base break-words select-all">{inGroups(setup.secret)}</p>
        <CopyButton text={setup.secret} label={t('copyKey')} />
      </div>
    </div>
  );
}

/** `ABCD EFGH …`: easier to type; apps ignore the spaces. */
function inGroups(secret: string): string {
  return (secret.match(/.{1,4}/g) ?? []).join(' ');
}
