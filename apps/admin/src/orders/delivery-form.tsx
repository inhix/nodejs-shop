'use client';

import type { AdminOrder } from '@shop/contracts';
import {
  Alert,
  AlertDescription,
  Button,
  buttonVariants,
  DeliveryPicker,
  FormField,
} from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { typedIn } from '../products/form-input';
import { keepingTyped } from '../staff/lost-answer';
import { ANSWER, useAnswerFocus } from '../staff/use-answer-focus';
import { changeDelivery } from './delivery-actions';
import { RECIPIENT_FIELDS } from './delivery-state';
import type { DeliveryState } from './delivery-state';

const send = keepingTyped<DeliveryState>(changeDelivery, (form) => ({
  result: 'unavailable',
  typed: typedIn(form, RECIPIENT_FIELDS),
}));

interface DeliveryFormProps {
  orderId: string;
  customer: AdminOrder['customer'];
  delivery: AdminOrder['delivery'];
  /** Cash on delivery: branches only. */
  cod: boolean;
  allowed: boolean;
}

/** Corrects who collects the parcel and where (#470 S5), and says what the last change came to. */
export function DeliveryForm({ orderId, customer, delivery, cod, allowed }: DeliveryFormProps) {
  const t = useTranslations('Delivery');
  const [state, run, pending] = useActionState(send, {});
  const area = useAnswerFocus<HTMLElement>(state, pending);
  const { result, typed } = state;
  if (!allowed && result === undefined) return null;
  return (
    <section ref={area} aria-label={t('title')} className="mt-2 flex flex-col gap-3">
      <div {...ANSWER} className="outline-none">
        {result !== undefined && (
          <Alert
            role="note"
            variant={result === 'done' || result === 'unchanged' ? 'default' : 'destructive'}
          >
            <AlertDescription>{t(`results.${result}`)}</AlertDescription>
          </Alert>
        )}
      </div>
      {allowed && (
        <details>
          <summary
            className={buttonVariants({
              variant: 'outline',
              className:
                'h-auto min-h-10 cursor-pointer list-none px-4 py-2 whitespace-normal [&::-webkit-details-marker]:hidden',
            })}
          >
            {t('button')}
          </summary>
          <form
            action={run}
            className="mt-3 flex flex-col gap-3 border-l-2 border-foreground pl-4"
            noValidate
          >
            <input type="hidden" name="orderId" value={orderId} />
            <p className="text-sm">{t('advice')}</p>
            {RECIPIENT_FIELDS.map((name) => (
              <div key={name}>
                <input type="hidden" name={`${name}Was`} value={customer[name] ?? ''} />
                <FormField
                  name={name}
                  label={t(`fields.${name}`)}
                  type={name === 'phone' ? 'tel' : 'text'}
                  maxLength={name === 'phone' ? 40 : 50}
                  autoComplete="off"
                  defaultValue={typed?.[name] ?? customer[name] ?? ''}
                />
              </div>
            ))}
            {/* A new search once the point changed; after a refusal the choice stays. */}
            <NewPoint key={`${delivery?.city ?? ''} ${delivery?.name ?? ''}`} cod={cod} />
            <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
              {pending ? t('working') : t('confirm')}
            </Button>
          </form>
        </details>
      )}
    </section>
  );
}

/** The checkout's own picker, so staff choose the place the way a customer does. */
function NewPoint({ cod }: { cod: boolean }) {
  const t = useTranslations('Delivery.point');
  const locale = useLocale();
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="font-medium">{t(cod ? 'titleCod' : 'title')}</legend>
      <p className="text-sm text-muted-foreground">{t('advice')}</p>
      <DeliveryPicker t={t} locale={locale} branchesOnly={cod} />
    </fieldset>
  );
}
