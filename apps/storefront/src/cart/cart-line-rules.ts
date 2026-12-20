import { MAX_CART_LINE_QUANTITY } from '@shop/contracts';
import type { CartLine } from '@shop/contracts';

/** The keys under `Cart.lines` in the messages. */
export type LineNoticeKey = 'insufficientStock' | 'unavailable';

export interface LineRules {
  /** `−`: down to 1; below that the customer removes the line. */
  readonly canDecrease: boolean;
  /** `+`: only for a line that can be ordered as it is, up to the API's limit. */
  readonly canIncrease: boolean;
  /** A line off sale can only be removed (#312, decision 6). */
  readonly removeOnly: boolean;
  /** Why the line cannot be ordered as it is; never fixed silently. */
  readonly notice: LineNoticeKey | null;
}

export function lineRules(line: Pick<CartLine, 'quantity' | 'status'>): LineRules {
  if (line.status === 'unavailable') {
    return { canDecrease: false, canIncrease: false, removeOnly: true, notice: 'unavailable' };
  }
  return {
    canDecrease: line.quantity > 1,
    canIncrease: line.status === 'ok' && line.quantity < MAX_CART_LINE_QUANTITY,
    removeOnly: false,
    notice: line.status === 'insufficient_stock' ? 'insufficientStock' : null,
  };
}
