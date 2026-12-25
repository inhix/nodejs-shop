/**
 * What came of the email's link to an order: `refused` only when the API said the token does not
 * open it; `unavailable` when nobody could tell (#430 P7).
 */
export type OrderLinkResult = 'opened' | 'refused' | 'unavailable';

/**
 * Tries the link's token. It leaves the address only once the answer is known: after an outage
 * the same address, reloaded or tried again, must still open the order.
 */
export async function followOrderLink(
  open: () => Promise<OrderLinkResult>,
  page: { readonly loadOrder: () => void; readonly dropToken: () => void },
): Promise<OrderLinkResult> {
  let result: OrderLinkResult;
  try {
    result = await open();
  } catch {
    // The browser could not reach the shop at all.
    result = 'unavailable';
  }
  if (result === 'opened') page.loadOrder();
  if (result === 'refused') page.dropToken();
  return result;
}
