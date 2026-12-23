import { maxLineQuantity } from '@shop/contracts';
import type { CartLine } from '@shop/contracts';

import { nearestFittingLength } from '../product/length';

/** The keys under `Cart.lineNotices` in the messages. */
export type LineNoticeKey = 'insufficientStock' | 'unavailable' | 'invalidLength' | 'noSample';

export interface LineRules {
  /** `−`: down to the line's minimum (1 piece); below that the customer removes the line. */
  readonly canDecrease: boolean;
  /** `+`: only for a line that can be ordered as it is, up to the line limit. */
  readonly canIncrease: boolean;
  /** The quantities `−` and `+` set: one piece, or one step of fabric (ADR 0032). */
  readonly decreaseTo: number;
  readonly increaseTo: number;
  /** A line off sale can only be removed (#312, decision 6); so can a sample, always one. */
  readonly removeOnly: boolean;
  /** Why the line cannot be ordered as it is; never fixed silently. */
  readonly notice: LineNoticeKey | null;
  /**
   * For a fabric line whose length no longer fits (staff changed the minimum or step): the
   * nearest length that does, offered as one button (#374, decision 3). `null` otherwise.
   */
  readonly fixTo: number | null;
  /** Whether the API counts the line in the subtotal; others show "—". */
  readonly inTotal: boolean;
}

type RuledLine = Pick<
  CartLine,
  'kind' | 'quantity' | 'status' | 'measure' | 'minQuantity' | 'quantityStep'
>;

export function lineRules(line: RuledLine): LineRules {
  const decreaseTo = line.quantity - line.quantityStep;
  const increaseTo = line.quantity + line.quantityStep;
  const unchanged = { decreaseTo, increaseTo, fixTo: null };
  if (line.kind === 'sample') {
    // ADR 0034: whether samples ended or the colour ran out, the customer can only remove it.
    const ok = line.status === 'ok';
    return {
      ...unchanged,
      canDecrease: false,
      canIncrease: false,
      removeOnly: true,
      notice: ok ? null : 'noSample',
      inTotal: ok,
    };
  }
  if (line.status === 'unavailable') {
    return {
      ...unchanged,
      canDecrease: false,
      canIncrease: false,
      removeOnly: true,
      notice: 'unavailable',
      inTotal: false,
    };
  }
  if (line.status === 'invalid_quantity') {
    return {
      ...unchanged,
      canDecrease: false,
      canIncrease: false,
      removeOnly: false,
      notice: 'invalidLength',
      fixTo: nearestFittingLength(line, line.quantity),
      inTotal: false,
    };
  }
  return {
    ...unchanged,
    canDecrease: decreaseTo >= line.minQuantity,
    canIncrease: line.status === 'ok' && increaseTo <= maxLineQuantity(line.measure),
    removeOnly: false,
    notice: line.status === 'insufficient_stock' ? 'insufficientStock' : null,
    inTotal: true,
  };
}
