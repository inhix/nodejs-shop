'use client';

import { ROLES } from '@shop/contracts';
import type { AdminUser } from '@shop/contracts';
import { Alert, AlertDescription, Button, buttonVariants, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';
import type { ReactNode } from 'react';

import { SelectField } from '../staff/select-field';
import { manageUser } from './user-actions';
import type { UserAction } from './user-state';

interface UserFormsProps {
  user: AdminUser;
  /** The administrator's own page: their role and second factor are not changed here. */
  own: boolean;
}

/** What an administrator can do with an account; each action asks first (#482). */
export function UserForms({ user, own }: UserFormsProps) {
  const t = useTranslations('User');
  const tRole = useTranslations('Shell.roles');
  const [{ action: last, result }, run, pending] = useActionState(manageUser, {});
  const confirm = (action: UserAction, question: string, fields?: ReactNode) => (
    <details>
      <summary
        className={buttonVariants({
          variant: 'outline',
          className:
            'h-auto min-h-10 cursor-pointer list-none px-4 py-2 whitespace-normal [&::-webkit-details-marker]:hidden',
        })}
      >
        {t(`${action}.button`)}
      </summary>
      <form action={run} className="mt-3 flex flex-col gap-3 border-l-2 border-foreground pl-4">
        <input type="hidden" name="id" value={user.id} />
        <input type="hidden" name="action" value={action} />
        {fields}
        <p>{question}</p>
        <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
          {pending ? t('working') : t(`${action}.confirm`)}
        </Button>
      </form>
    </details>
  );
  // The API refuses a staff role before the email is confirmed (#267).
  const canGetRole = user.emailVerified || user.role !== 'customer';
  return (
    <section
      aria-labelledby="user-actions"
      className="flex max-w-xl flex-col items-start gap-3 text-sm"
    >
      <h2 id="user-actions" className="text-lg font-semibold">
        {t('actions')}
      </h2>
      {/* Always there, so a screen reader hears the message when it appears. */}
      <div aria-live="polite" className="self-stretch empty:hidden">
        {result !== undefined && (
          <Alert role="note" variant={result === 'done' ? 'default' : 'destructive'}>
            <AlertDescription>
              {result === 'done'
                ? last !== undefined && t(`${last}.done`)
                : t(`refusals.${result}`)}
            </AlertDescription>
          </Alert>
        )}
      </div>
      {user.deletedAt !== null ? (
        <p>{t('deleted')}</p>
      ) : own ? (
        <p>{t('own')}</p>
      ) : canGetRole ? (
        // The key closes the form once the role has changed.
        <div key={user.role}>
          {confirm(
            'role',
            t('role.question'),
            <SelectField name="role" label={t('role.field')} value={user.role}>
              {ROLES.map((role) => (
                <option key={role} value={role}>
                  {tRole(role)}
                </option>
              ))}
            </SelectField>,
          )}
        </div>
      ) : (
        <p>{t('role.notYet')}</p>
      )}
      {user.deletedAt === null &&
        confirm('sessions', t(own ? 'sessions.ownQuestion' : 'sessions.question'))}
      {!own && user.secondFactor && confirm('secondFactor', t('secondFactor.question'))}
      {user.deletedAt === null &&
        user.role === 'customer' &&
        confirm(
          'delete',
          t('delete.question'),
          <FormField
            name="email"
            type="email"
            label={t('delete.field')}
            autoComplete="off"
            spellCheck={false}
            required
          />,
        )}
    </section>
  );
}
