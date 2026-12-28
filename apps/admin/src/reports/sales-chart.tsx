'use client';

import type { DaySales } from '@shop/contracts';
import { cn, formatMoney } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';

import { axisMax } from './chart-scale';
import { dayName } from './day-name';

/**
 * Sales by day as bars. Pointing at a day (or touching it) names it with its numbers; the table
 * under the chart has them all, for a keyboard and for screen readers.
 */
export function SalesChart({ days }: { days: readonly DaySales[] }) {
  const t = useTranslations('Reports');
  const locale = useLocale();
  const hryvnias = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 0,
    // Russian would write 1500 without the space Ukrainian has.
    useGrouping: 'always',
  });
  const [pointed, setPointed] = useState<number | null>(null);
  const max = axisMax(Math.max(...days.map((day) => day.amount.amount)));
  const shown = pointed === null ? undefined : days[pointed];
  const week = days.length <= 7;
  const middle = Math.floor((days.length - 1) / 2);
  return (
    <div role="img" aria-label={t('chart.label')} className="flex flex-col gap-1 text-xs">
      <div
        className="relative h-56"
        onPointerLeave={() => {
          setPointed(null);
        }}
      >
        {[1, 0.5].map((part) => (
          <div
            key={part}
            className="absolute inset-x-0 border-t"
            style={{ bottom: `${String(part * 85)}%` }}
          >
            <span className="absolute bottom-0.5 left-0 text-muted-foreground tabular-nums">
              {hryvnias.format((max * part) / 100)} ₴
            </span>
          </div>
        ))}
        <div className="absolute inset-0 flex items-stretch border-b border-foreground">
          {days.map(({ day, amount }, index) => (
            // The whole column answers the pointer: a quiet day's bar has no height.
            <div
              key={day}
              className="flex flex-1 items-end justify-center px-px"
              onPointerEnter={() => {
                setPointed(index);
              }}
              onPointerDown={() => {
                setPointed(index);
              }}
            >
              <div
                className={cn(
                  'w-full max-w-6 rounded-t-sm bg-primary',
                  pointed !== null && pointed !== index && 'opacity-50',
                )}
                // A small sale among large ones still shows.
                style={{
                  height: `${((amount.amount / max) * 85).toFixed(2)}%`,
                  minHeight: amount.amount > 0 ? 2 : 0,
                }}
              />
            </div>
          ))}
        </div>
        {shown !== undefined && pointed !== null && (
          <div
            className="pointer-events-none absolute top-0 z-10 rounded-md border bg-popover px-3 py-2 whitespace-nowrap shadow-sm"
            // Moves along with the day and never past the chart's edges.
            style={{
              left: `${String(((pointed + 0.5) / days.length) * 100)}%`,
              transform: `translateX(-${String(((pointed + 0.5) / days.length) * 100)}%)`,
            }}
          >
            <div className="text-muted-foreground">{dayName(shown.day, locale)}</div>
            <div className="text-sm font-semibold tabular-nums">
              {formatMoney(shown.amount, locale)}
            </div>
            <div>{t('orders', { count: shown.orders })}</div>
          </div>
        )}
      </div>
      {/* A week has room for every date, a longer period for its ends and middle. */}
      <div className="flex justify-between text-muted-foreground">
        {days
          .filter((_, index) => week || [0, middle, days.length - 1].includes(index))
          .map(({ day }) => (
            <span key={day} className={cn('whitespace-nowrap', week && 'flex-1 text-center')}>
              {dayName(day, locale)}
            </span>
          ))}
      </div>
    </div>
  );
}
