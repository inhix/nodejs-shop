'use client';

import type { DeliveryCity, PickupPoint } from '@shop/contracts';
import { useEffect, useId, useReducer, useRef, useState } from 'react';

import { comboboxKey } from '../lib/combobox.js';
import type { ComboboxState } from '../lib/combobox.js';
import { fetchJson } from '../lib/fetch-json.js';
import { FIRST_POINTS, pointList, pointsUrl } from '../lib/point-list.js';
import type { KindFilter, PointsPage } from '../lib/point-list.js';
import { scheduleLines, shortDayNames } from '../lib/schedule.js';
import { cn } from '../lib/utils.js';
import { Button } from './button.js';
import { Input } from './input.js';
import { Label } from './label.js';

/** Cities are searched from this many letters, after this long a pause (#326, decision 3). */
const MIN_CITY_QUERY = 2;
const TYPING_PAUSE_MS = 250;
const CITY_LIMIT = 10;

/** The picker's own words: `@shop/ui` has no translations, so each app hands its own over. */
export type DeliveryPickerKey =
  | 'city'
  | 'cityPlaceholder'
  | 'cityFirst'
  | 'searchFailed'
  | 'noCities'
  | 'region'
  | 'point'
  | 'pointFilter'
  | 'kindLabel'
  | `kinds.${KindFilter}`
  | 'noPoints'
  | `pointName.${PickupPoint['kind']}`
  | 'retryPoints'
  | 'morePoints'
  | 'chosen'
  | 'closed';

export type DeliveryPickerText = (
  key: DeliveryPickerKey,
  values?: Record<string, string>,
) => string;

/**
 * The delivery choice of the checkout (#326, decisions 3 and 4) and of the admin's order page: a
 * city search, then the city's Nova Poshta branches and lockers. The chosen point travels with the
 * form as `pickupPointId`. Search needs JavaScript, and the app's own `/api/delivery` routes.
 */
export function DeliveryPicker({
  t,
  locale,
  branchesOnly = false,
  error,
  initialCity = null,
  onPointChange,
}: {
  t: DeliveryPickerText;
  /** For the names of the days in the opening hours. */
  locale: string;
  /** Leaves lockers out: an order paid on delivery cannot go to one. */
  branchesOnly?: boolean;
  error?: string;
  /** The city to start with, e.g. that of the customer's last order. */
  initialCity?: DeliveryCity | null;
  /** The chosen point, or `null` when none is (a new city clears it). */
  onPointChange?: (point: PickupPoint | null) => void;
}) {
  const [city, setCity] = useState<DeliveryCity | null>(initialCity);
  const [point, setPoint] = useState<PickupPoint | null>(null);
  return (
    <div className="flex flex-col gap-4">
      <CitySearch
        t={t}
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
          t={t}
          city={city}
          branchesOnly={branchesOnly}
          selected={point}
          onSelect={(chosen) => {
            setPoint(chosen);
            onPointChange?.(chosen);
          }}
        />
      )}
      <input type="hidden" name="pickupPointId" value={point?.id ?? ''} />
      {point !== null && <ChosenPoint t={t} locale={locale} point={point} />}
      {error !== undefined && <p className="text-sm text-destructive">{error}</p>}
      {city === null && <p className="text-sm text-muted-foreground">{t('cityFirst')}</p>}
    </div>
  );
}

function CitySearch({
  t,
  city,
  onPick,
}: {
  t: DeliveryPickerText;
  city: DeliveryCity | null;
  onPick: (city: DeliveryCity) => void;
}) {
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
          // Enter never sends the form from here: the city is not chosen yet.
          if (action.kind !== 'none' || event.key === 'Enter') event.preventDefault();
          if (action.kind === 'none') return;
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
  t,
  city,
  branchesOnly,
  selected,
  onSelect,
}: {
  t: DeliveryPickerText;
  city: DeliveryCity;
  branchesOnly: boolean;
  selected: PickupPoint | null;
  onSelect: (point: PickupPoint) => void;
}) {
  const id = useId();
  const [list, dispatch] = useReducer(pointList, FIRST_POINTS);
  const { filter, kindFilter, cursor, request, loading, failed, pages } = list;

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        void fetchJson<PointsPage>(
          pointsUrl(city.id, { filter, kindFilter, cursor }, branchesOnly),
          controller.signal,
        ).then((page) => {
          if (!controller.signal.aborted) dispatch({ kind: 'answer', request, page });
        });
      },
      cursor === null ? TYPING_PAUSE_MS : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [city.id, branchesOnly, filter, kindFilter, cursor, request]);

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
            dispatch({ kind: 'search', filter: event.target.value });
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault();
          }}
        />
      </div>
      {!branchesOnly && (
        <div role="group" aria-label={t('kindLabel')} className="flex flex-wrap gap-2">
          {kinds.map((option) => (
            <Button
              key={option}
              type="button"
              size="sm"
              variant={kindFilter === option ? 'default' : 'outline'}
              aria-pressed={kindFilter === option}
              onClick={() => {
                dispatch({ kind: 'search', kindFilter: option });
              }}
            >
              {t(`kinds.${option}`)}
            </Button>
          ))}
        </div>
      )}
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
        {(failed || pages?.nextCursor != null) && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            disabled={loading}
            onClick={() => {
              dispatch({ kind: 'next' });
            }}
          >
            {failed ? t('retryPoints') : t('morePoints')}
          </Button>
        )}
      </div>
    </fieldset>
  );
}

/** The point a parcel goes to, with its address and opening hours. */
export function ChosenPoint({
  t,
  locale,
  point,
}: {
  t: DeliveryPickerText;
  locale: string;
  point: PickupPoint;
}) {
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
