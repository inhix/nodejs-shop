'use client';

import type { AdminOrder } from '@shop/contracts';
import { Alert, AlertDescription, Button, buttonVariants, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { typedIn } from '../products/form-input';
import { keepingTyped } from '@shop/next-session/lost-answer';
import { SelectField } from '../staff/select-field';
import { ANSWER, useAnswerFocus } from '../staff/use-answer-focus';
import { changeCodBlock } from './cod-block-actions';
import { COD_BLOCK_TARGETS } from './cod-block-state';
import type { CodBlockState } from './cod-block-state';
import { useOrderTime } from './use-order-time';

const send = keepingTyped<CodBlockState>(changeCodBlock, (form) => ({
  action: form.has('blockId') ? 'lift' : 'block',
  result: 'unavailable',
  target: COD_BLOCK_TARGETS.find((option) => option === form.get('target')),
  typed: typedIn(form, ['blockReason']).blockReason,
}));

interface CodBlockFormsProps {
  /** The order's phone and, unless it was placed by a guest, its account: whom to block. */
  phone: string;
  userId: string | null;
  blocks: AdminOrder['codBlocks'];
}

/** Why the customer cannot pay on delivery, and the switch to block or allow it (#429). */
export function CodBlockForms({ phone, userId, blocks }: CodBlockFormsProps) {
  const t = useTranslations('CodBlock');
  const time = useOrderTime();
  const [state, run, pending] = useActionState(send, {});
  const area = useAnswerFocus<HTMLElement>(state, pending);
  const { action: last, result } = state;
  const targets = COD_BLOCK_TARGETS.filter(
    (target) =>
      (target === 'phone' || userId !== null) && !blocks.some((block) => block.target === target),
  );
  return (
    <section ref={area} aria-label={t('title')} className="mt-2 flex flex-col gap-3">
      <div {...ANSWER} className="outline-none">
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
      {blocks.map((block) => (
        <div key={block.id} className="flex flex-col gap-1 border-l-2 border-foreground pl-4">
          <p className="font-medium">{t(`blocked.${block.target}`)}</p>
          <p className="break-words">{t('reason', { reason: block.reason })}</p>
          <p className="text-muted-foreground">
            {block.createdByName === null
              ? time(block.createdAt)
              : t('by', { name: block.createdByName, date: time(block.createdAt) })}
          </p>
          <form action={run} className="mt-1">
            <input type="hidden" name="blockId" value={block.id} />
            <Button type="submit" variant="outline" className="h-10 px-4" disabled={pending}>
              {pending ? t('working') : t(`lift.${block.target}`)}
            </Button>
          </form>
        </div>
      ))}
      {/* One block may not be enough: another phone gets round the first, a guest's order the second. */}
      {targets.length > 0 && (
        <details>
          <summary
            className={buttonVariants({
              variant: 'outline',
              className:
                'h-auto min-h-10 cursor-pointer list-none px-4 py-2 whitespace-normal [&::-webkit-details-marker]:hidden',
            })}
          >
            {t('block.button')}
          </summary>
          <form action={run} className="mt-3 flex flex-col gap-3 border-l-2 border-foreground pl-4">
            <input type="hidden" name="phone" value={phone} />
            {userId !== null && <input type="hidden" name="userId" value={userId} />}
            {targets.length > 1 ? (
              <SelectField
                name="target"
                label={t('block.target')}
                value={state.target ?? 'phone'}
                options={targets.map((target) => ({
                  value: target,
                  label: t(`targets.${target}`, { phone }),
                }))}
              />
            ) : (
              <>
                <input type="hidden" name="target" value={targets[0]} />
                {targets[0] !== undefined && (
                  <p className="font-medium">{t(`targets.${targets[0]}`, { phone })}</p>
                )}
              </>
            )}
            <p className="text-sm">{t('block.advice')}</p>
            <FormField
              name="blockReason"
              label={t('block.field')}
              maxLength={500}
              autoComplete="off"
              required
              defaultValue={last === 'block' ? state.typed : undefined}
              error={last === 'block' && state.invalid ? t('block.invalid') : undefined}
            />
            <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
              {pending ? t('working') : t('block.confirm')}
            </Button>
          </form>
        </details>
      )}
    </section>
  );
}
