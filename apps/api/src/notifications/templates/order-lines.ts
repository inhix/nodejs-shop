import { lineName } from '../../orders/line-name.js';
import type { OrderEmailContext } from '../order-emails.service.js';
import { formatLineQuantity } from './format.js';

/** What was ordered and how much of it, each with the product's photo if there is one. */
export function orderLines({ order, locale, photos }: OrderEmailContext) {
  return order.items.map((item) => ({
    label: `${lineName(item, locale)} ${formatLineQuantity(item.measure, item.quantity, locale)}`,
    photo: photos.get(item.variantId),
    total: item.lineTotal,
  }));
}
