'use client';

import type { DeliveryCity, PickupPoint, PickupPointKind } from '@shop/contracts';
import { Button, Input, Label, cn } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';

import { comboboxKey } from '../forms/combobox';
import type { ComboboxState } from '../forms/combobox';
import { scheduleLines, shortDayNames } from './schedule';

/** Cities are searched from this many letters, after this long a pause (#326, decision 3). */
const MIN_CITY_QUERY = 2;
const TYPING_PAUSE_MS = 250;
const CITY_LIMIT = 10;
const POINT_PAGE = 20;

type KindFilter = 'all' | PickupPointKind;

interface PointsPage {
  readonly items: readonly PickupPoint[];
  readonly nextCursor: string | null;
}

/** GETs one of the checkout's search route handlers (#326); `null` when it failed. */
async function fetchJson<T>(path: string, signal: AbortSignal): Promise<T | null> {
  try {
    const response = await fetch(path, { signal, headers: { accept: 'application/json' } });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

/**
 * The checkout's delivery choice (#326, decisions 3 and 4): a city search, then the city's Nova
 * Poshta branches and lockers. The chosen point travels with the form as `pickupPointId`. Search
 * needs JavaScript; the checkout page says so without it.
 */
export function DeliveryPicker({
  error,
  onPointChange,
}: {
  error?: string;
  /** The chosen point, or `null` when none is (a new city clears it). */
  onPointChange?: (point: PickupPoint | null) => void;
}) {
  const t = useTranslations('Checkout');
  const [city, setCity] = useState<DeliveryCity | null>(null);
  const [point, setPoint] = useState<PickupPoint | null>(null);
  return (
    <div className="flex flex-col gap-4">
      <CitySearch
        city={city}
        onPick={(picked) => {
          setCity(picked);
          setPoint(null);
          onPointChange?.(null);
        }}
      />
      {city !== null && (
        <PointList
          key={city.id}
          city={city}
          selected={point}
          onSelect={(chosen) => {
            setPoint(chosen);
            onPointChange?.(chosen);
          }}
        />
      )}
      <input type="hidden" name="pickupPointId" value={point?.id ?? ''} />
      {point !== null && <ChosenPoint point={point} />}
      {error !== undefined && <p className="text-sm text-destructive">{error}</p>}
      {city === null && <p className="text-sm text-muted-foreground">{t('cityFirst')}</p>}
    </div>
  );
}

function CitySearch({
  city,
  onPick,
}: {
  city: DeliveryCity | null;
  onPick: (city: DeliveryCity) => void;
}) {
  const t = useTranslations('Checkout');
  const id = useId();
  const [query, setQuery] = useState(city?.name ?? '');
  const [cities, setCities] = useState<readonly DeliveryCity[]>([]);
  const [box, setBox] = useState<ComboboxState>({ open: false, active: -1 });
  const [failed, setFailed] = useState(false);
  // Only searches the customer typed: picking a city puts its name in the box without a search.
  const typed = useRef(false);

  useEffect(() => {
    if (!typed.current) return undefined;
    const term = query.trim();
    if (term.length < MIN_CITY_QUERY) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const url = `/api/delivery/cities?q=${encodeURIComponent(term)}&limit=${String(CITY_LIMIT)}`;
      void fetchJson<{ items: DeliveryCity[] }>(url, controller.signal).then((answer) => {
        if (controller.signal.aborted) return;
        setFailed(answer === null);
        setCities(answer?.items ?? []);
        setBox({ open: true, active: -1 });
      });
    }, TYPING_PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const pick = (index: number) => {
    const picked = cities[index];
    if (picked === undefined) return;
    typed.current = false;
    setQuery(picked.name);
    setBox({ open: false, active: -1 });
    onPick(picked);
  };
  const listId = `${id}-cities`;
  const optionId = (index: number) => `${id}-city-${String(index)}`;
  const showList = box.open && query.trim().length >= MIN_CITY_QUERY;

  return (
    <div className="relative flex flex-col gap-1.5">
      <Label htmlFor={`${id}-city`}>{t('city')}</Label>
      <Input
        id={`${id}-city`}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={listId}
        aria-activedescendant={showList && box.active >= 0 ? optionId(box.active) : undefined}
        autoComplete="off"
        placeholder={t('cityPlaceholder')}
        value={query}
        onChange={(event) => {
          typed.current = true;
          setQuery(event.target.value);
        }}
        onKeyDown={(event) => {
          const action = comboboxKey(event.key, box, cities.length);
          if (action.kind === 'none') return;
          event.preventDefault();
          if (action.kind === 'pick') pick(action.index);
          else setBox(action.state);
        }}
        onBlur={() => {
          setBox({ open: false, active: -1 });
        }}
      />
      {showList && (
        <ul
          id={listId}
          role="listbox"
          aria-label={t('city')}
          className="absolute top-full z-10 mt-1 max-h-72 w-full overflow-auto border border-foreground bg-background py-1 shadow-lg"
        >
          {cities.length === 0 ? (
            <li className="px-3 py-2 text-sm text-muted-foreground">
              {failed ? t('searchFailed') : t('noCities')}
            </li>
          ) : (
            cities.map((option, index) => (
              <li
                key={option.id}
                id={optionId(index)}
                role="option"
                aria-selected={index === box.active}
                // mousedown, not click: it runs before the input's blur closes the list.
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(index);
                }}
                className={cn(
                  'cursor-pointer px-3 py-2 text-sm',
                  index === box.active && 'bg-accent text-accent-foreground',
                )}
              >
                <span className="font-medium">{option.name}</span>{' '}
                <span className="text-muted-foreground">
                  {t('region', { region: option.region })}
                </span>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

function PointList({
  city,
  selected,
  onSelect,
}: {
  city: DeliveryCity;
  selected: PickupPoint | null;
  onSelect: (point: PickupPoint) => void;
}) {
  const t = useTranslations('Checkout');
  const id = useId();
  const [filter, setFilter] = useState('');
  const [kind, setKind] = useState<KindFilter>('all');
  const [pages, setPages] = useState<PointsPage | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);

  // A new filter or kind starts again from the first page.
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        void fetchJson<PointsPage>(
          pointsUrl(city.id, filter, kind, cursor),
          controller.signal,
        ).then((answer) => {
          if (controller.signal.aborted) return;
          setFailed(answer === null);
          setLoading(false);
          setPages((previous) =>
            answer === null
              ? previous
              : {
                  items:
                    cursor === null ? answer.items : [...(previous?.items ?? []), ...answer.items],
                  nextCursor: answer.nextCursor,
                },
          );
        });
      },
      cursor === null ? TYPING_PAUSE_MS : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [city.id, filter, kind, cursor]);

  const restart = () => {
    setCursor(null);
    setLoading(true);
  };
  const kinds: KindFilter[] = ['all', 'branch', 'locker'];
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1.5 text-sm font-semibold">{t('point', { city: city.name })}</legend>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-filter`} className="sr-only">
          {t('pointFilter')}
        </Label>
        <Input
          id={`${id}-filter`}
          type="search"
          autoComplete="off"
          placeholder={t('pointFilter')}
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            restart();
          }}
        />
      </div>
      <div role="group" aria-label={t('kindLabel')} className="flex flex-wrap gap-2">
        {kinds.map((option) => (
          <Button
            key={option}
            type="button"
            size="sm"
            variant={kind === option ? 'default' : 'outline'}
            aria-pressed={kind === option}
            onClick={() => {
              setKind(option);
              restart();
            }}
          >
            {t(`kinds.${option}`)}
          </Button>
        ))}
      </div>
      <div aria-live="polite" aria-busy={loading} className="flex flex-col gap-2">
        {failed && <p className="text-sm text-destructive">{t('searchFailed')}</p>}
        {!loading && pages !== null && pages.items.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('noPoints')}</p>
        )}
        {pages !== null && pages.items.length > 0 && (
          <ul className="flex max-h-96 flex-col divide-y overflow-auto border">
            {pages.items.map((option) => (
              <li key={option.id}>
                <label className="group flex cursor-pointer items-start gap-3 px-3 py-2 text-sm has-[:checked]:bg-accent">
                  <input
                    type="radio"
                    name={`${id}-point`}
                    value={option.id}
                    // Uncontrolled, as the payment choice: a form reset keeps the tick.
                    defaultChecked={selected?.id === option.id}
                    onChange={() => {
                      onSelect(option);
                    }}
                    className="mt-0.5 size-4 accent-primary"
                  />
                  <span className="flex flex-col">
                    <span className="font-medium">
                      {t(`pointName.${option.kind}`, { number: option.number })}
                    </span>
                    {/* Muted grey is too faint on the chosen row's background (WCAG AA, #342). */}
                    <span className="text-muted-foreground group-has-[:checked]:text-accent-foreground">
                      {option.shortAddress}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {pages?.nextCursor != null && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            disabled={loading}
            onClick={() => {
              setCursor(pages.nextCursor);
              setLoading(true);
            }}
          >
            {t('morePoints')}
          </Button>
        )}
      </div>
    </fieldset>
  );
}

function pointsUrl(
  cityId: string,
  filter: string,
  kind: KindFilter,
  cursor: string | null,
): string {
  const query = new URLSearchParams({ cityId, limit: String(POINT_PAGE) });
  const term = filter.trim();
  if (term !== '') query.set('q', term);
  if (kind !== 'all') query.set('kind', kind);
  if (cursor !== null) query.set('cursor', cursor);
  return `/api/delivery/points?${query.toString()}`;
}

function ChosenPoint({ point }: { point: PickupPoint }) {
  const t = useTranslations('Checkout');
  const locale = useLocale();
  const days = shortDayNames(locale);
  return (
    <div className="flex flex-col gap-1 border border-foreground p-4 text-sm" aria-live="polite">
      <p className="font-medium">
        {t('chosen', { name: t(`pointName.${point.kind}`, { number: point.number }) })}
      </p>
      <p>{point.shortAddress}</p>
      {point.schedule !== null && (
        <ul className="text-muted-foreground">
          {scheduleLines(point.schedule).map((line) => (
            <li key={line.from}>
              {line.from === line.to
                ? days[line.from]
                : `${days[line.from] ?? ''}–${days[line.to] ?? ''}`}
              {': '}
              {line.hours ?? t('closed')}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
