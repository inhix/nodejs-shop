'use client';

import type { AdminOrder, AdminShipment } from '@shop/contracts';
import { Alert, AlertDescription, Button, buttonVariants, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { typedIn } from '../products/form-input';
import { keepingTyped } from '../staff/lost-answer';
import { changeWaybill } from './waybill-actions';
import { PARCEL_FIELDS } from './waybill-state';
import type { ParcelField, WaybillState } from './waybill-state';

const send = keepingTyped<WaybillState>(changeWaybill, (form) => ({
  refusal: 'unavailable',
  // Deleting has no fields: the form to create one keeps what it starts with.
  ...(form.get('action') === 'create' && { typed: typedIn(form, PARCEL_FIELDS) }),
}));

interface WaybillFormsProps {
  orderId: string;
  allowed: AdminOrder['allowedActions'];
  shipment: AdminShipment | null;
  toLocker: boolean;
}

/** Create or delete the order's waybill, and what the last try came to (#436). */
export function WaybillForms({ orderId, allowed, shipment, toLocker }: WaybillFormsProps) {
  const t = useTranslations('Waybill');
  const [state, run, pending] = useActionState(send, {});
  const { done, refusal, invalid, typed } = state;
  // Not known to exist at Nova Poshta: staff look there first, so the words differ.
  const removal = shipment?.status === 'needs_check' ? 'checked' : 'delete';
  const start = (name: ParcelField) =>
    typed?.[name] ?? (shipment === null ? undefined : String(shipment[name]).replace('.', ','));
  const button = (variant: 'default' | 'outline') =>
    buttonVariants({
      variant,
      className:
        'h-auto min-h-10 cursor-pointer list-none px-4 py-2 whitespace-normal [&::-webkit-details-marker]:hidden',
    });
  const form = 'mt-3 flex flex-col gap-3 border-l-2 border-foreground pl-4';
  return (
    <div className="flex flex-col gap-3">
      {/* Always there, so a screen reader hears the message when it appears. */}
      <div aria-live="polite">
        {(done !== undefined || refusal !== undefined) && (
          <Alert
            role="note"
            variant={refusal === undefined && done !== 'needs_check' ? 'default' : 'destructive'}
          >
            <AlertDescription>
              {refusal === undefined
                ? done !== undefined && t(`done.${done}`)
                : t(`refusals.${refusal}`)}
            </AlertDescription>
          </Alert>
        )}
      </div>
      {allowed.includes('create_shipment') && (
        <details>
          <summary className={button('default')}>{t('create.button')}</summary>
          <form action={run} className={form} noValidate>
            <input type="hidden" name="orderId" value={orderId} />
            <input type="hidden" name="action" value="create" />
            <p className="text-sm">{t('create.advice')}</p>
            {toLocker && <p className="text-sm font-medium">{t('create.locker')}</p>}
            <div className="grid grid-cols-2 gap-3">
              {PARCEL_FIELDS.map((name) => (
                <FormField
                  key={name}
                  name={name}
                  label={t(`fields.${name}`)}
                  inputMode={name === 'weightKg' ? 'decimal' : 'numeric'}
                  autoComplete="off"
                  required
                  defaultValue={start(name)}
                  error={invalid?.includes(name) ? t(`invalid.${name}`) : undefined}
                />
              ))}
            </div>
            <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
              {pending ? t('working') : t('create.confirm')}
            </Button>
          </form>
        </details>
      )}
      {allowed.includes('delete_shipment') && shipment !== null && (
        <details>
          <summary className={button('outline')}>{t(`${removal}.button`)}</summary>
          <form action={run} className={form}>
            <input type="hidden" name="orderId" value={orderId} />
            <input type="hidden" name="action" value="delete" />
            <input type="hidden" name="shipmentId" value={shipment.id} />
            <p className="text-sm">{t(`${removal}.advice`)}</p>
            <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
              {pending ? t('working') : t(`${removal}.confirm`)}
            </Button>
          </form>
        </details>
      )}
    </div>
  );
}
