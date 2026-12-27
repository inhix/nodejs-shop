import 'server-only';
import { headers } from 'next/headers';
import { after } from 'next/server';

import { analyticsOn, sendStep } from './umami';

/**
 * Counts a step that a server action has just finished (#676): only here is it certain that the item
 * is in the cart and the order is placed. Sent after the answer, so the customer never waits for it.
 */
export async function countStep(step: 'cart' | 'order'): Promise<void> {
  if (!analyticsOn()) return;
  const visitor = await headers();
  after(() => sendStep(step, visitor));
}
