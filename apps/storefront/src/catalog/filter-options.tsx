import type { StoreProductFacets } from '@shop/contracts';
import { cn, Label } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { COLOR_FAMILY_SHADES, visibleOptions } from '../fabric/fabric-text';
import type { CatalogFilters, OptionGroup } from './catalog-params';
import { OPTION_GROUP_NAMES } from './catalog-params';

/** Where each group's option names are in the messages (`Fabric.*`). */
const LABELS = {
  fibre: 'fibreGroup',
  color: 'color',
  pattern: 'pattern',
  width: 'width',
  density: 'density',
} as const satisfies Record<OptionGroup, string>;

/** An option's name: "Бавовна", "Синій", "до 150 см". */
export function useOptionLabel(): (group: OptionGroup, value: string) => string {
  const t = useTranslations('Fabric');
  return (group, value) => t(`${LABELS[group]}.${value}` as Parameters<typeof t>[0]);
}

const groupTitle = 'text-[0.9375rem] font-semibold';

/**
 * The detail filters as E1 draws them (#381): Склад, Колір (circles), Візерунок, Ширина and
 * Щільність, each option with its count from `GET /store/facets`. An option with no products is
 * left out unless it is ticked; a group with no options is left out whole (a category of shoes
 * has no width). Plain checkboxes of the GET form: several in a group widen the list.
 */
export function OptionFilters({
  facets,
  filters,
  idPrefix,
}: {
  facets: StoreProductFacets;
  filters: CatalogFilters;
  idPrefix: string;
}) {
  const t = useTranslations('Catalog.filters');
  const label = useOptionLabel();
  return OPTION_GROUP_NAMES.map((group) => {
    const ticked: readonly string[] = filters[group];
    const options = visibleOptions<string>(facets[group], ticked);
    if (options.length === 0) return null;
    return (
      <fieldset key={group} className="flex flex-col gap-2">
        <legend className={`${groupTitle} mb-2`}>{t(group)}</legend>
        {group === 'color' ? (
          <div className="grid grid-cols-6 gap-2">
            {options.map((option) => {
              const name = label(group, option.value);
              const shade = COLOR_FAMILY_SHADES[option.value as keyof typeof COLOR_FAMILY_SHADES];
              return (
                <label key={option.value} title={`${name} (${String(option.count)})`}>
                  <input
                    type="checkbox"
                    name={group}
                    value={option.value}
                    defaultChecked={ticked.includes(option.value)}
                    className="peer sr-only"
                  />
                  <span className="sr-only">{`${name}, ${String(option.count)}`}</span>
                  <span
                    aria-hidden="true"
                    style={{ backgroundColor: shade }}
                    className={cn(
                      'block size-8 rounded-full border border-border',
                      'peer-checked:ring-2 peer-checked:ring-foreground peer-checked:ring-offset-2',
                      'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-ring',
                    )}
                  />
                </label>
              );
            })}
          </div>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {options.map((option) => {
              const id = `${idPrefix}-${group}-${option.value}`;
              return (
                <li key={option.value} className="flex items-center justify-between gap-2">
                  <Label htmlFor={id} className="font-normal">
                    <input
                      id={id}
                      type="checkbox"
                      name={group}
                      value={option.value}
                      defaultChecked={ticked.includes(option.value)}
                      className="size-4 accent-primary"
                    />
                    {label(group, option.value)}
                  </Label>
                  <span className="text-xs text-muted-foreground tabular-nums">{option.count}</span>
                </li>
              );
            })}
          </ul>
        )}
      </fieldset>
    );
  });
}
