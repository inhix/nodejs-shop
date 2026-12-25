'use client';

import type { AdminOrder } from '@shop/contracts';
import { Alert, AlertDescription, Button, buttonVariants, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useActionState, useState, useTransition } from 'react';

import { typedIn } from '../products/form-input';
import { keepingTyped } from '../staff/lost-answer';
import { ANSWER, useAnswerFocus } from '../staff/use-answer-focus';
import { changeDelivery, findPoints } from './delivery-actions';
import { RECIPIENT_FIELDS } from './delivery-state';
import type { DeliveryState, FoundPoints } from './delivery-state';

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
            <PointSearch key={`${delivery?.city ?? ''} ${delivery?.name ?? ''}`} cod={cod} />
            <Button type="submit" className="h-10 self-start px-4" disabled={pending}>
              {pending ? t('working') : t('confirm')}
            </Button>
          </form>
        </details>
      )}
    </section>
  );
}

/** Finds a pickup point by city and number. The choice travels with the form as `pickupPointId`. */
function PointSearch({ cod }: { cod: boolean }) {
  const t = useTranslations('Delivery.point');
  const [city, setCity] = useState('');
  const [point, setPoint] = useState('');
  const [found, setFound] = useState<FoundPoints>();
  const [chosen, setChosen] = useState('');
  const [searching, startSearch] = useTransition();
  const search = () => {
    startSearch(async () => {
      const answer = await findPoints({ city, point, cod }).catch(() => null);
      setFound(answer);
      setChosen('');
    });
  };
  // Enter looks for points instead of saving the form.
  const onKeyDown = (event: { key: string; preventDefault: () => void }) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    search();
  };
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="font-medium">{t(cod ? 'titleCod' : 'title')}</legend>
      <p className="text-sm text-muted-foreground">{t('advice')}</p>
      <FormField
        name="pointCity"
        label={t('city')}
        autoComplete="off"
        maxLength={100}
        value={city}
        onKeyDown={onKeyDown}
        onChange={(event) => {
          setCity(event.target.value);
        }}
      />
      <FormField
        name="pointNumber"
        label={t('number')}
        autoComplete="off"
        maxLength={100}
        value={point}
        onKeyDown={onKeyDown}
        onChange={(event) => {
          setPoint(event.target.value);
        }}
      />
      <Button
        type="button"
        variant="outline"
        className="h-10 self-start px-4"
        disabled={searching || city.trim().length < 2}
        onClick={search}
      >
        {t('find')}
      </Button>
      <input type="hidden" name="pickupPointId" value={chosen} />
      <div aria-live="polite" className="flex flex-col gap-3 text-sm">
        {found === null && <p className="text-destructive">{t('failed')}</p>}
        {found?.length === 0 && <p>{t('none')}</p>}
        {found?.map((place) => (
          <div key={place.id} className="flex flex-col gap-1">
            <p className="font-medium">
              {t('cityName', { city: place.name, region: place.region })}
            </p>
            {place.points.map(({ id, name }) => (
              <label key={id} className="flex items-start gap-2 py-1">
                <input
                  type="radio"
                  name="foundPoint"
                  value={id}
                  // Uncontrolled, so the reset after a refusal keeps the tick.
                  defaultChecked={chosen === id}
                  onChange={() => {
                    setChosen(id);
                  }}
                  className="mt-0.5 size-4 shrink-0 accent-primary"
                />
                <span className="break-words">{name}</span>
              </label>
            ))}
            {place.more && <p className="text-muted-foreground">{t('more')}</p>}
          </div>
        ))}
      </div>
    </fieldset>
  );
}
