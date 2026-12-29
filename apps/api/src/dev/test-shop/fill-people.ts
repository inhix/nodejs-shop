import { randomBytes } from 'node:crypto';

import {
  createDiscountCodeRequestSchema,
  quantityFits,
  saveContactDetailsRequestSchema,
  saveContactLinksRequestSchema,
  saveInfoLineRequestSchema,
} from '@shop/contracts';

import type { CatalogService } from '../../catalog/catalog.service.js';
import type { AdminDiscountCodesService } from '../../checkout/admin-discount-codes.service.js';
import type { DiscountsService } from '../../checkout/discounts.service.js';
import type { Database } from '../../database/drizzle.js';
import type { InventoryService } from '../../inventory/inventory.service.js';
import type { NewOrderLine } from '../../orders/orders.service.js';
import type { ContactDetailsService } from '../../settings/contact-details.service.js';
import type { ContactLinksService } from '../../settings/contact-links.service.js';
import type { InfoLineService } from '../../settings/info-line.service.js';
import type { ShippingService } from '../../shipping/shipping.service.js';
import { branches, makeUsers, writeOrder } from './direct-writes.js';
import type { OrderToWrite } from './direct-writes.js';
import type { TestOrder } from './make-orders.js';
import {
  CONTACT_DETAILS,
  CONTACT_LINKS,
  discountCodes,
  INFO_LINE,
  STAFF_MEMBER,
} from './shop-texts.js';

const CONTEXT = { actorId: null, requestId: 'command:seed-shop' };

export interface SettingsServices {
  readonly infoLine: Pick<InfoLineService, 'save'>;
  readonly contactLinks: Pick<ContactLinksService, 'save'>;
  readonly contactDetails: Pick<ContactDetailsService, 'save'>;
}

/** What nobody has saved yet is version 1. */
const UNSAVED = { version: 1 };

export async function fillSettings(services: SettingsServices): Promise<void> {
  const { infoLine, contactLinks, contactDetails } = services;
  await infoLine.save(saveInfoLineRequestSchema.parse({ ...INFO_LINE, ...UNSAVED }), CONTEXT);
  await contactLinks.save(
    saveContactLinksRequestSchema.parse({ ...CONTACT_LINKS, ...UNSAVED }),
    CONTEXT,
  );
  await contactDetails.save(
    saveContactDetailsRequestSchema.parse({ ...CONTACT_DETAILS, ...UNSAVED }),
    CONTEXT,
  );
}

export interface OrderServices {
  readonly db: Database;
  readonly codes: Pick<AdminDiscountCodesService, 'create'>;
  readonly catalog: Pick<CatalogService, 'variantsForOrder'>;
  readonly discounts: Pick<DiscountsService, 'evaluate' | 'redeem' | 'refuseUsed'>;
  readonly inventory: Pick<InventoryService, 'consume' | 'release' | 'reserve'>;
  readonly shipping: Pick<ShippingService, 'pointForOrder'>;
}

export interface PeopleAndOrders {
  readonly orders: number;
  /** The same for every account; made up in each run, as a fixed one would be public. */
  readonly password: string;
}

/**
 * Users, discount codes and orders. Prices, stock and discounts come from the services checkout
 * asks; only what none of them offers is in `direct-writes.ts`.
 */
export async function fillPeopleAndOrders(
  planned: readonly TestOrder[],
  services: OrderServices,
  { variantIds, now }: { variantIds: ReadonlyMap<string, string>; now: Date },
): Promise<PeopleAndOrders> {
  const { db, shipping } = services;
  const password = randomBytes(12).toString('base64url');
  const accounts = await makeUsers(db, password, now);
  const staff = accounts.get(STAFF_MEMBER.email);
  if (staff === undefined) throw new Error('The staff member was not made');
  const minimums = new Map<string, number>();
  for (const code of discountCodes(now)) {
    await services.codes.create(createDiscountCodeRequestSchema.parse(code), CONTEXT);
    minimums.set(code.code, code.minOrderAmount);
  }

  const points = await branches(db, now);
  for (const [index, plan] of planned.entries()) {
    const point = await shipping.pointForOrder(points[index % points.length] ?? '');
    if (point === undefined) throw new Error('No branch to deliver to');
    const user = plan.guest ? undefined : accounts.get(plan.customer.email);
    await fillOrder(
      { plan, userId: user?.id ?? null, staffId: staff.id, point },
      { variantIds, minimum: minimums.get(plan.code ?? '') ?? 0 },
      services,
    );
  }
  return { orders: planned.length, password };
}

async function fillOrder(
  order: Omit<OrderToWrite, 'discountAmount' | 'lines'>,
  { variantIds, minimum }: { variantIds: ReadonlyMap<string, string>; minimum: number },
  { db, catalog, discounts, inventory }: OrderServices,
): Promise<void> {
  const { code, customer, steps } = order.plan;
  const { userId } = order;
  await db.transaction(async (tx) => {
    const lines = await linesOf(order.plan, variantIds, (ids) => catalog.variantsForOrder(ids, tx));
    const subtotal = lines.reduce((sum, line) => sum + line.unitPriceAmount * line.quantity, 0);
    const discount =
      code === undefined || subtotal < minimum
        ? undefined
        : await discounts.evaluate(code, subtotal, { tx, lock: true });
    if (discount !== undefined)
      await discounts.refuseUsed(discount, { ...customer, userId: userId ?? undefined }, tx);

    const id = await writeOrder({ ...order, lines, discountAmount: discount?.amount ?? 0 }, tx);
    if (discount !== undefined) await discounts.redeem(discount, { id, userId }, customer, tx);
    // A sample holds no stock (ADR 0034).
    await inventory.reserve(
      id,
      lines.filter(({ kind }) => kind !== 'sample'),
      tx,
    );
    const happened = new Set(steps.map(({ event }) => event));
    if (happened.has('parcel_accepted')) await inventory.consume(id, tx);
    if (happened.has('cancel_requested')) await inventory.release(id, tx);
  });
}

async function linesOf(
  plan: TestOrder,
  variantIds: ReadonlyMap<string, string>,
  variantsForOrder: (ids: string[]) => ReturnType<CatalogService['variantsForOrder']>,
): Promise<NewOrderLine[]> {
  const variants = await variantsForOrder(
    plan.lines.map(({ sku }) => variantIds.get(sku) ?? '').filter((id) => id !== ''),
  );
  const variantOf = (sku: string) => {
    const variant = variants.get(variantIds.get(sku) ?? '');
    if (variant?.buyable !== true) throw new Error(`${sku} cannot be bought`);
    const { variantId, productName, attributes } = variant;
    return { variant, line: { variantId, productName, attributes, sku } };
  };
  const lines = plan.lines.map(({ sku, quantity }): NewOrderLine => {
    const { variant, line } = variantOf(sku);
    if (!quantityFits(variant, quantity))
      throw new Error(`${sku} is not sold in ${String(quantity)}`);
    const { price, measure } = variant;
    return { ...line, kind: 'product', unitPriceAmount: price.amount, quantity, measure };
  });
  if (plan.sampleSku === undefined) return lines;
  const { variant, line } = variantOf(plan.sampleSku);
  if (variant.samplePrice === null) throw new Error(`${plan.sampleSku} has no sample`);
  const unitPriceAmount = variant.samplePrice.amount;
  return [...lines, { ...line, kind: 'sample', unitPriceAmount, quantity: 1, measure: 'piece' }];
}
