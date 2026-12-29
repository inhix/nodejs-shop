import type { OrderStatus } from '@shop/contracts';

import type { OrderEventType } from '../../orders/order-state-machine.js';
import { Dice } from './dice.js';
import type { TestShop } from './make-shop.js';
import {
  CANCEL_REASONS,
  CUSTOMER_NOTES,
  CUSTOMERS,
  CUSTOMERS_WITH_ORDERS,
  EVERYDAY_CODE,
  GUESTS,
  MINIMUM_CODE,
  STAFF_NOTES,
  USED_UP_CODE,
} from './shop-texts.js';
import type { TestPerson } from './shop-texts.js';

export interface TestOrderStep {
  readonly event: Exclude<OrderEventType, 'payment_succeeded'>;
  readonly actor: 'customer' | 'staff' | 'system';
  readonly at: Date;
  readonly note?: string;
}

export interface TestOrder {
  readonly placedAt: Date;
  readonly customer: TestPerson;
  readonly guest: boolean;
  /** Pieces, or 10 cm steps of fabric. */
  readonly lines: readonly { readonly sku: string; readonly quantity: number }[];
  /** The fabric to add a sample of. */
  readonly sampleSku?: string;
  /** Used if the cart reaches the code's minimum. */
  readonly code?: string;
  readonly customerNote?: string;
  readonly staffNote?: string;
  /** What happened to it since, in order. */
  readonly steps: readonly TestOrderStep[];
}

/** Paid on collection only: a made-up card payment exists at no bank. */
type Ending = Extract<
  OrderStatus,
  'confirmed' | 'fulfilling' | 'shipped' | 'delivered' | 'completed' | 'cancelled' | 'returned'
>;

/** Days ago and where each order is now, the oldest first. */
const PLAN: readonly (readonly [daysAgo: number, ending: Ending])[] = [
  [60, 'completed'],
  [58, 'completed'],
  [56, 'cancelled'],
  [53, 'completed'],
  [51, 'completed'],
  [49, 'returned'],
  [47, 'completed'],
  [45, 'completed'],
  [42, 'completed'],
  [40, 'cancelled'],
  [38, 'completed'],
  [36, 'completed'],
  [33, 'completed'],
  [31, 'returned'],
  [30, 'completed'],
  [28, 'completed'],
  [26, 'cancelled'],
  [25, 'completed'],
  [23, 'completed'],
  [21, 'completed'],
  [13, 'delivered'],
  [12, 'delivered'],
  [11, 'cancelled'],
  [10, 'delivered'],
  [9, 'delivered'],
  [8, 'delivered'],
  [7, 'delivered'],
  [5, 'shipped'],
  [4, 'shipped'],
  [4, 'shipped'],
  [3, 'shipped'],
  [3, 'shipped'],
  [2, 'fulfilling'],
  [2, 'fulfilling'],
  [2, 'fulfilling'],
  [1, 'confirmed'],
  [1, 'confirmed'],
  [1, 'cancelled'],
  [0, 'confirmed'],
  [0, 'confirmed'],
];

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

type Step = Pick<TestOrderStep, 'event' | 'actor'> & { readonly hours: number };
const PACKED: Step = { event: 'fulfilment_started', actor: 'staff', hours: 16 };
const SENT: Step = { event: 'parcel_accepted', actor: 'system', hours: 36 };
const COLLECTED: Step = { event: 'parcel_delivered', actor: 'system', hours: 90 };

/** Hours after the order was placed; the plan above leaves each ending enough time. */
const STEPS: Readonly<Record<Ending, readonly Step[]>> = {
  confirmed: [],
  fulfilling: [PACKED],
  shipped: [PACKED, SENT],
  delivered: [PACKED, SENT, COLLECTED],
  completed: [
    PACKED,
    SENT,
    COLLECTED,
    // The return period, 14 days, and a little.
    { event: 'return_period_ended', actor: 'system', hours: 90 + 14 * 24 + 1 },
  ],
  cancelled: [{ event: 'cancel_requested', actor: 'staff', hours: 5 }],
  returned: [PACKED, SENT, { event: 'parcel_returned', actor: 'system', hours: 15 * 24 }],
};

function placedAt(daysAgo: number, index: number, now: Date, dice: Dice): Date {
  if (daysAgo === 0) return new Date(now.getTime() - (PLAN.length - index) * 25 * 60_000);
  // During the day in Ukraine, and later than the order before on the same day.
  const midnight = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const sameDay = PLAN.slice(0, index).filter(([days]) => days === daysAgo).length;
  const hour = 7 + sameDay * 3 + dice.next() * 2.5;
  return new Date(midnight - daysAgo * DAY_MS + hour * HOUR_MS);
}

interface Offer {
  readonly sku: string;
  readonly fabric: boolean;
  readonly sample: boolean;
  left: number;
}

/** What customers can buy, with what is left of it as the orders take from it. */
function offersOf(shop: TestShop): Offer[] {
  return shop.products
    .filter(({ request }) => request.status === 'active')
    .flatMap(({ request, stock }) =>
      request.variants.map((variant, at) => ({
        sku: variant.sku,
        fabric: variant.measure === 'length',
        sample: request.samplePrice != null,
        left: stock[at] ?? 0,
      })),
    );
}

/** Orders of the last two months; fewer than planned only in a shop with next to nothing in stock. */
export function makeOrders(shop: TestShop, now: Date): TestOrder[] {
  const dice = new Dice(782);
  const offers = dice.shuffled(offersOf(shop));
  // Some sell better than others, as "Популярне" and the reports should show.
  const favourites = offers.slice(0, 10);

  const lineOf = (taken: ReadonlySet<string>) => {
    const wanted = (offer: Offer) => {
      const quantity = offer.fabric ? dice.between(2, 8) * 5 : dice.between(1, 3);
      // Never the last of it: what is sold out stays the seed's own choice.
      return offer.left >= quantity * 2 && !taken.has(offer.sku) ? quantity : 0;
    };
    const pool = dice.next() < 0.5 ? favourites : offers;
    for (const offer of [...dice.shuffled(pool), ...offers]) {
      const quantity = wanted(offer);
      if (quantity === 0) continue;
      offer.left -= quantity;
      return { offer, quantity };
    }
    return undefined;
  };

  return PLAN.flatMap(([daysAgo, ending], index): TestOrder[] => {
    const placed = placedAt(daysAgo, index, now, dice);
    const guest = index % 3 === 2;
    const turn = Math.floor(index / 3);
    const customer = guest
      ? GUESTS[turn % GUESTS.length]
      : CUSTOMERS[(turn * 2 + (index % 3)) % CUSTOMERS_WITH_ORDERS];
    const taken = new Set<string>();
    const lines = Array.from({ length: dice.between(1, 3) }).flatMap(() => {
      const line = lineOf(taken);
      if (line === undefined) return [];
      taken.add(line.offer.sku);
      return [line];
    });
    if (lines.length === 0 || customer === undefined) return [];
    const sample = index % 5 === 1 ? lines.find(({ offer }) => offer.fabric && offer.sample) : null;
    const code = codeOf(index);
    return [
      {
        placedAt: placed,
        customer,
        guest,
        lines: lines.map(({ offer, quantity }) => ({ sku: offer.sku, quantity })),
        ...(sample != null && { sampleSku: sample.offer.sku }),
        ...(code !== undefined && { code }),
        ...(index % 7 === 3 && { customerNote: dice.pick(CUSTOMER_NOTES) }),
        ...(index % 9 === 5 && { staffNote: dice.pick(STAFF_NOTES) }),
        steps: STEPS[ending].map(({ event, actor, hours }) => ({
          event,
          actor,
          at: new Date(Math.min(placed.getTime() + hours * HOUR_MS, now.getTime())),
          ...(event === 'cancel_requested' && { note: dice.pick(CANCEL_REASONS) }),
        })),
      },
    ];
  });
}

/** Different customers each, as a code works once per customer; not for a cancelled order. */
function codeOf(index: number): string | undefined {
  if ([0, 1, 3].includes(index)) return USED_UP_CODE;
  if ([10, 12, 14, 35].includes(index)) return EVERYDAY_CODE;
  if ([24, 25, 28, 30].includes(index)) return MINIMUM_CODE;
  return undefined;
}
