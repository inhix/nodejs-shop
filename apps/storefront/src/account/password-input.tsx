'use client';

import { cn, Input } from '@shop/ui';
import { Eye, EyeOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, useSyncExternalStore } from 'react';
import type { ComponentProps } from 'react';

const noSubscription = () => () => undefined;

/**
 * A password input with a show/hide toggle (#321): an eye button inside the field's right edge.
 * The password is hidden whenever the field mounts; the form remounts it (`key`) after a failed
 * submit. The button never submits the form, keeps the field's `autocomplete`, and appears only
 * once the page's scripts run: without them it could not work, and the field simply stays hidden.
 */
export function PasswordInput({ className, ...input }: Omit<ComponentProps<typeof Input>, 'type'>) {
  const t = useTranslations('Auth');
  const [shown, setShown] = useState(false);
  // `false` on the server and before hydration, `true` once scripts run.
  const interactive = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  return (
    <div className="relative">
      <Input
        {...input}
        type={shown ? 'text' : 'password'}
        className={cn(interactive && 'pr-9', className)}
      />
      {interactive && (
        <button
          type="button"
          onClick={() => {
            setShown((current) => !current);
          }}
          // One label, its state in `aria-pressed`: "Показати пароль, натиснуто".
          aria-label={t('showPassword')}
          aria-pressed={shown}
          aria-controls={input.id}
          className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-lg text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {shown ? (
            <EyeOff aria-hidden="true" className="size-4" />
          ) : (
            <Eye aria-hidden="true" className="size-4" />
          )}
        </button>
      )}
    </div>
  );
}
