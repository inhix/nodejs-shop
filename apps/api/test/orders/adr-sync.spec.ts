import { readFileSync } from 'node:fs';

import { TERMINAL_ORDER_STATUSES } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { initialStatus, TRANSITIONS } from '../../src/orders/order-state-machine.js';
import type { Actor } from '../../src/orders/order-state-machine.js';

const ADR = new URL('../../../../docs/adr/0011-order-state-machine.md', import.meta.url);

interface AdrRow {
  readonly from: string[];
  readonly event: string;
  readonly to: string;
  readonly actorText: string;
  readonly guard: string;
}

/** The rows of the markdown table under "### Transition table". */
function adrRows(): AdrRow[] {
  const markdown = readFileSync(ADR, 'utf8');
  const section = markdown.split('### Transition table')[1]?.split('\n### ')[0];
  if (section === undefined) throw new Error('ADR 0011 has no "### Transition table" section');
  return section
    .split('\n')
    .filter((line) => line.startsWith('| ') && !line.startsWith('| From'))
    .map((line) => {
      const [from = '', event = '', to = '', actorText = '', guard = ''] = line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim());
      const names = (cell: string) => [...cell.matchAll(/`([a-z_]+)`/g)].map((m) => m[1] ?? '');
      return {
        from: names(from),
        event: names(event)[0] ?? '',
        to: names(to)[0] ?? '',
        actorText,
        guard,
      };
    });
}

/** The ADR names jobs, webhooks and the payments module; the machine calls them all `system`. */
function actors(text: string): Actor[] {
  const mapped = text.split(',').map((part): Actor => {
    const actor = part.trim();
    return actor === 'customer' || actor === 'staff' ? actor : 'system';
  });
  return [...new Set(mapped)].sort();
}

function paymentMethod(guard: string): 'cod' | 'card' | undefined {
  if (/\bCOD only\b/.test(guard)) return 'cod';
  if (/\bcard only\b/.test(guard)) return 'card';
  return undefined;
}

describe('ADR 0011 and the code', () => {
  const rows = adrRows();

  it('has the same transition table', () => {
    const fromAdr = rows
      .filter((row) => row.from.length > 0)
      .flatMap((row) =>
        row.from.map((from) => ({
          from,
          event: row.event,
          to: row.to,
          actors: actors(row.actorText),
          paymentMethod: paymentMethod(row.guard),
        })),
      );
    const fromCode = TRANSITIONS.map((rule) => ({
      from: rule.from,
      event: rule.event,
      to: rule.to,
      actors: [...rule.actors].sort(),
      paymentMethod: rule.paymentMethod,
    }));
    const key = (row: { from: string; event: string; to: string }) =>
      `${row.from} ${row.event} ${row.to}`;
    expect(fromCode.sort((a, b) => key(a).localeCompare(key(b)))).toEqual(
      fromAdr.sort((a, b) => key(a).localeCompare(key(b))),
    );
  });

  it('marks as terminal the statuses the contracts list as terminal', () => {
    // The state tables: | `status` | meaning | yes... / no |
    const terminal = [
      ...readFileSync(ADR, 'utf8').matchAll(/^\| `([a-z_]+)` \| [^|]+ \| yes\b/gm),
    ].map((match) => match[1]);
    expect(terminal.sort()).toEqual([...TERMINAL_ORDER_STATUSES].sort());
  });

  it('starts new orders where the "(new)" rows say', () => {
    const newRows = rows.filter((row) => row.from.length === 0);
    expect(newRows.map((row) => row.to).sort()).toEqual(
      [initialStatus('card'), initialStatus('cod')].sort(),
    );
    const cod = newRows.find((row) => row.guard.startsWith('COD'));
    expect(cod?.to).toBe(initialStatus('cod'));
  });
});
