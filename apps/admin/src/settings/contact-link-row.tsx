import { contactLinkTarget } from '@shop/contracts';
import { Button, FormField } from '@shop/ui';
import { useTranslations } from 'next-intl';

import type { ContactRow } from './contact-links-state';

const MOVES = { up: -1, down: 1 } as const;

/** One network: its address, whether customers see it, a try-out link and its place. */
export function ContactLinkRow({
  row,
  first,
  last,
  invalid,
  onChange,
  onMove,
}: {
  row: ContactRow;
  first: boolean;
  last: boolean;
  invalid: boolean;
  onChange: (row: ContactRow) => void;
  onMove: (by: 1 | -1, button: HTMLButtonElement) => void;
}) {
  const t = useTranslations('Settings');
  const { network, value, shown } = row;
  const name = t(`networks.${network}`);
  const target = contactLinkTarget(network, value);
  const atEdge = { up: first, down: last };
  return (
    <li className="flex flex-col gap-3 py-4">
      <FormField
        name={network}
        label={name}
        hint={t(`hints.${network}`)}
        value={value}
        maxLength={300}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        inputMode={network === 'viber' ? 'tel' : network === 'telegram' ? 'text' : 'url'}
        error={invalid ? t(`invalid.${network}`) : undefined}
        onChange={(event) => {
          onChange({ ...row, value: event.target.value });
        }}
      />
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
        <label className="flex items-center gap-2 py-1">
          <input
            type="checkbox"
            className="size-5 shrink-0"
            aria-label={t('shownNamed', { name })}
            checked={shown}
            onChange={(event) => {
              onChange({ ...row, shown: event.target.checked });
            }}
          />
          {t('shown')}
        </label>
        {target !== undefined && (
          <a
            href={target.url}
            target="_blank"
            rel="noopener noreferrer"
            className="py-1 underline"
            aria-label={t('tryNamed', { name })}
          >
            {t('try')}
          </a>
        )}
        <div className="flex gap-2 sm:ml-auto">
          {(['up', 'down'] as const).map((move) => (
            <Button
              key={move}
              type="button"
              variant="outline"
              // Not `disabled`: that would drop the keyboard's place at the edge.
              aria-disabled={atEdge[move]}
              aria-label={t(`${move}Named`, { name })}
              className="aria-disabled:opacity-50"
              onClick={(event) => {
                if (!atEdge[move]) onMove(MOVES[move], event.currentTarget);
              }}
            >
              {t(move)}
            </Button>
          ))}
        </div>
      </div>
    </li>
  );
}
