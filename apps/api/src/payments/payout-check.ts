/** A payment as one side of the payout check sees it (#297). */
export interface PayoutEntry {
  readonly paymentId: string;
  /** Kopiykas; null when the provider sent a sum we cannot read. */
  readonly amount: number | null;
  /** Null when the provider sent a date we cannot read. */
  readonly at: Date | null;
}

export type PayoutMismatchKind = 'missing_here' | 'missing_there' | 'amount';

export interface PayoutMismatch {
  readonly kind: PayoutMismatchKind;
  readonly paymentId: string;
  readonly providerAmount: number | null;
  readonly ourAmount: number | null;
}

/**
 * The daily payout check (#297, Phase 3 review S1): what the provider says was paid against what
 * we marked paid, for one day. Both sides come with an hour either side of it, because a payment
 * started before midnight can be timed after it on one side: an entry is reported only if it is
 * inside the day on its own side and missing from the other side's wider list.
 *
 * - `missing_here`: the provider took money we did not record (or a refund we recorded never
 *   reached the provider).
 * - `missing_there`: we marked a payment paid that the provider does not list (money that never
 *   arrived, e.g. a test token in production).
 * - `amount`: both list it, with different amounts, or the provider's cannot be read.
 *
 * An entry without a readable date counts as this day's: the provider listed it for this day.
 */
export function comparePayouts(
  day: { readonly from: Date; readonly to: Date },
  provider: readonly PayoutEntry[],
  ours: readonly PayoutEntry[],
): PayoutMismatch[] {
  const inDay = ({ at }: PayoutEntry) => at === null || (at >= day.from && at < day.to);
  const theirs = new Map(provider.map((entry) => [entry.paymentId, entry]));
  const mine = new Map(ours.map((entry) => [entry.paymentId, entry]));
  const mismatches: PayoutMismatch[] = [];
  for (const entry of provider) {
    if (!inDay(entry)) continue;
    const our = mine.get(entry.paymentId);
    if (our === undefined) {
      mismatches.push({
        kind: 'missing_here',
        paymentId: entry.paymentId,
        providerAmount: entry.amount,
        ourAmount: null,
      });
    } else if (our.amount !== entry.amount) {
      mismatches.push({
        kind: 'amount',
        paymentId: entry.paymentId,
        providerAmount: entry.amount,
        ourAmount: our.amount,
      });
    }
  }
  for (const entry of ours) {
    if (!inDay(entry) || theirs.has(entry.paymentId)) continue;
    mismatches.push({
      kind: 'missing_there',
      paymentId: entry.paymentId,
      providerAmount: null,
      ourAmount: entry.amount,
    });
  }
  return mismatches.sort((a, b) => a.paymentId.localeCompare(b.paymentId));
}

/** 00:00 in Kyiv on the calendar day before `now`'s Kyiv day, and the next 00:00. */
export function previousKyivDay(now: Date): { from: Date; to: Date; label: string } {
  const today = kyivDate(now);
  const yesterday = new Date(Date.UTC(today.year, today.month - 1, today.day - 1));
  const label = yesterday.toISOString().slice(0, 10);
  return {
    from: kyivMidnight(yesterday),
    to: kyivMidnight(new Date(yesterday.getTime() + 24 * 60 * 60 * 1000)),
    label,
  };
}

function kyivDate(at: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: part('year'), month: part('month'), day: part('day') };
}

/** The instant of 00:00 Kyiv time on the UTC calendar date of `date` (DST-aware). */
function kyivMidnight(date: Date): Date {
  const utcMidnight = date.getTime();
  // Kyiv is UTC+2 or +3: the local midnight is 2 or 3 hours before the UTC one.
  for (const hours of [3, 2]) {
    const candidate = new Date(utcMidnight - hours * 60 * 60 * 1000);
    const local = kyivDate(candidate);
    const hour = Number(
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Kyiv',
        hour: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(candidate)
        .find((p) => p.type === 'hour')?.value,
    );
    if (hour === 0 && local.day === date.getUTCDate()) return candidate;
  }
  throw new Error('No Kyiv midnight found');
}
