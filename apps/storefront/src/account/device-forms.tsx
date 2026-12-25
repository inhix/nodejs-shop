'use client';

import { Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { signOutDevice, signOutOtherDevices } from './account-actions';
import type { DeviceActionState } from './account-actions';
import { formErrorMessage } from './auth-messages';

const IDLE: DeviceActionState = { at: 0 };

/** "Вийти" on one of the other devices (#336, decision 4). */
export function SignOutDeviceForm({ sessionId, label }: { sessionId: string; label: string }) {
  const t = useTranslations('Account');
  const [state, action, pending] = useActionState(signOutDevice, IDLE);
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="sessionId" value={sessionId} />
      <Button
        type="submit"
        variant="outline"
        size="sm"
        disabled={pending}
        aria-label={t('signOutDeviceLabel', { device: label })}
      >
        {pending ? t('signingOutDevice') : t('signOutDevice')}
      </Button>
      <DeviceError state={state} />
    </form>
  );
}

/** "Вийти на всіх інших пристроях": every other device in turn. */
export function SignOutOthersForm() {
  const t = useTranslations('Account');
  const [state, action, pending] = useActionState(signOutOtherDevices, IDLE);
  return (
    <form action={action} className="flex flex-col gap-2">
      <Button type="submit" variant="outline" className="h-11 self-start px-5" disabled={pending}>
        {pending ? t('signingOutDevice') : t('signOutOthers')}
      </Button>
      <DeviceError state={state} />
    </form>
  );
}

function DeviceError({ state }: { state: DeviceActionState }) {
  const t = useTranslations('Account');
  const tAuth = useTranslations('Auth');
  if (state.failed !== undefined) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {t('signOutOthersFailed', { count: state.failed })}
      </p>
    );
  }
  const message = formErrorMessage({ ...state, formError: state.error });
  if (message === null) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {tAuth(`formErrors.${message.key}`, message.values)}
    </p>
  );
}
