/**
 * What no service of the shop offers, because only a made-up shop needs it: accounts that never
 * registered, parcels Nova Poshta never saw, and a past. The one file outside the modules that may
 * write their tables (`eslint.module-boundaries.js`); it never runs in production.
 */
import type { ShipmentStatus, User } from '@shop/contracts';
import { and, eq } from 'drizzle-orm';

import type { Database, Transaction } from '../../database/drizzle.js';
import { initialStatus, transition } from '../../orders/order-state-machine.js';
import type { OrderEventType, OrderState } from '../../orders/order-state-machine.js';
import {
  ORDER_PLACED_EVENT,
  orderItems,
  orders,
  orderStaffNotes,
  orderStatusHistory,
} from '../../orders/orders.schema.js';
import type { NewOrderLine } from '../../orders/orders.service.js';
import { hashSecretToken, newSecretToken } from '../../platform/secret-token.js';
import { searchKey } from '../../shipping/search-key.js';
import { deliveryCities, pickupPoints, shipments } from '../../shipping/shipping.schema.js';
import type { OrderPickupPoint } from '../../shipping/shipping.service.js';
import { hashPassword } from '../../users/password.js';
import { USER_COLUMNS } from '../../users/user-columns.js';
import { users } from '../../users/users.schema.js';
import type { TestOrder } from './make-orders.js';
import { CUSTOMERS, PICKUP_POINTS, STAFF_MEMBER } from './shop-texts.js';
import type { TestPerson } from './shop-texts.js';

const DAY_MS = 86_400_000;

export async function makeUsers(
  db: Database,
  password: string,
  now: Date,
): Promise<Map<string, User>> {
  const passwordHash = await hashPassword(password);
  const row = (person: TestPerson, daysAgo: number) => {
    const createdAt = new Date(now.getTime() - daysAgo * DAY_MS);
    return { ...person, passwordHash, createdAt, emailVerifiedAt: createdAt };
  };
  const made = await db
    .insert(users)
    .values([
      { ...row(STAFF_MEMBER, 120), role: 'staff' as const },
      // Each before their first order.
      ...CUSTOMERS.map((person, index) => row(person, 100 - index * 5)),
    ])
    .returning(USER_COLUMNS);
  return new Map(made.map((user) => [user.email, user]));
}

/** Active branches: the shop's own if Nova Poshta's directory is there, else made-up ones. */
export async function branches(db: Database, now: Date): Promise<string[]> {
  const known = await db
    .select({ id: pickupPoints.id })
    .from(pickupPoints)
    .innerJoin(deliveryCities, eq(deliveryCities.id, pickupPoints.cityId))
    .where(
      and(
        eq(pickupPoints.kind, 'branch'),
        eq(pickupPoints.isActive, true),
        eq(deliveryCities.isActive, true),
      ),
    )
    .orderBy(pickupPoints.id)
    .limit(8);
  if (known.length > 0) return known.map(({ id }) => id);

  const seen = { carrier: 'nova_poshta', isActive: true, lastSeenAt: now } as const;
  const regions = new Map(PICKUP_POINTS.map(({ city, region }) => [city, region]));
  const cities = await db
    .insert(deliveryCities)
    .values(
      [...regions].map(([name, region]) => ({
        ...seen,
        providerRef: `test-city-${name}`,
        name,
        region,
        searchKey: searchKey(name),
      })),
    )
    .returning({ id: deliveryCities.id, name: deliveryCities.name });
  const cityIds = new Map(cities.map(({ id, name }) => [name, id]));
  const made = await db
    .insert(pickupPoints)
    .values(
      PICKUP_POINTS.map(({ city, number, address }) => {
        const cityId = cityIds.get(city);
        if (cityId === undefined) throw new Error(`No city ${city}`);
        return {
          ...seen,
          cityId,
          providerRef: `test-branch-${city}-${number}`,
          kind: 'branch' as const,
          number,
          name: `Відділення №${number}: ${address}`,
          shortAddress: address,
          searchKey: searchKey(`${number} ${address}`),
          maxWeightKg: 30,
          providerType: 'Branch',
          providerCategory: 'Branch',
          providerStatus: 'Working',
        };
      }),
    )
    .returning({ id: pickupPoints.id });
  return made.map(({ id }) => id);
}

export interface OrderToWrite {
  readonly plan: TestOrder;
  readonly userId: string | null;
  readonly staffId: string;
  readonly point: OrderPickupPoint;
  readonly lines: readonly NewOrderLine[];
  readonly discountAmount: number;
}

/** The parcel's end, by the last thing that happened to its order. */
const PARCELS: Readonly<Partial<Record<OrderEventType, ShipmentStatus>>> = {
  parcel_accepted: 'in_transit',
  parcel_delivered: 'delivered',
  return_period_ended: 'delivered',
  parcel_returned: 'returned',
};

/**
 * One order as it is today, with its history, which can be written only once and which the orders
 * module always dates now. Each step is one the state machine allows. No events, so
 * nobody gets an email about an order of two months ago.
 */
export async function writeOrder(order: OrderToWrite, tx: Transaction): Promise<string> {
  const { plan, userId, staffId, point, lines, discountAmount } = order;
  const { customer, placedAt, steps } = plan;
  const subtotalAmount = lines.reduce((sum, line) => sum + line.unitPriceAmount * line.quantity, 0);
  const totalAmount = subtotalAmount - discountAmount;

  const placed: OrderState = {
    status: initialStatus('cod'),
    paymentMethod: 'cod',
    totalAmount,
    currency: 'UAH',
  };
  let status = placed.status;
  const history = steps.map(({ event, actor, at, note }) => {
    const result = transition({ ...placed, status }, { type: event, actor });
    if (!result.ok) throw new Error(`An order in ${status} refused ${event}`);
    status = result.to;
    const actorId = actor === 'staff' ? staffId : null;
    return {
      fromStatus: result.from,
      toStatus: result.to,
      event,
      actorType: actor,
      actorId,
      note,
      createdAt: at,
    };
  });

  const [row] = await tx
    .insert(orders)
    .values({
      userId,
      accessTokenHash: userId === null ? hashSecretToken(newSecretToken()) : null,
      status: placed.status,
      statusChangedAt: placedAt,
      paymentMethod: 'cod',
      customerEmail: customer.email,
      customerPhone: customer.phone,
      customerLastName: customer.lastName,
      customerFirstName: customer.firstName,
      customerPaternalName: customer.paternalName ?? null,
      pickupPointId: point.id,
      deliverySnapshot: point.snapshot,
      customerNote: plan.customerNote ?? null,
      currency: placed.currency,
      subtotalAmount,
      discountAmount,
      totalAmount,
      createdAt: placedAt,
    })
    .returning({ id: orders.id, number: orders.number });
  if (row === undefined) throw new Error('Order insert returned no row');
  const orderId = row.id;

  await tx.insert(orderItems).values(
    lines.map(({ attributes, ...line }) => ({
      ...line,
      orderId,
      variantAttributes: attributes,
      lineTotalAmount: line.unitPriceAmount * line.quantity,
      createdAt: placedAt,
    })),
  );
  // One step after the other: the database allows no other way, and notes the time of each itself.
  for (const { toStatus } of history)
    await tx.update(orders).set({ status: toStatus }).where(eq(orders.id, orderId));
  const last = steps.at(-1);
  if (last !== undefined)
    await tx.update(orders).set({ statusChangedAt: last.at }).where(eq(orders.id, orderId));
  await tx.insert(orderStatusHistory).values([
    {
      orderId,
      toStatus: placed.status,
      event: ORDER_PLACED_EVENT,
      actorType: 'customer',
      actorId: userId,
      createdAt: placedAt,
    },
    ...history.map((step) => ({ ...step, orderId })),
  ]);
  if (plan.staffNote !== undefined)
    await tx.insert(orderStaffNotes).values({
      orderId,
      text: plan.staffNote,
      authorId: staffId,
      createdAt: steps[0]?.at ?? placedAt,
    });
  await writeParcel({ orderId, number: row.number, totalAmount, order }, tx);
  return orderId;
}

async function writeParcel(
  {
    orderId,
    number,
    totalAmount,
    order,
  }: { orderId: string; number: number; totalAmount: number; order: OrderToWrite },
  tx: Transaction,
): Promise<void> {
  const [packed] = order.plan.steps;
  const last = order.plan.steps.at(-1);
  const known = last === undefined ? undefined : PARCELS[last.event];
  if (known === undefined || packed === undefined) return;
  // Some of those on their way wait at the branch already.
  const status = known === 'in_transit' && number % 2 === 0 ? 'arrived' : known;
  // No real parcel's number begins with these zeros, so nobody's is ever tracked by mistake.
  const waybill = (kind: number) =>
    `${String(kind).padStart(6, '0')}${String(number).padStart(8, '0')}`;
  await tx.insert(shipments).values({
    orderId,
    pickupPointId: order.point.id,
    carrier: order.point.snapshot.carrier,
    status,
    waybillNumber: waybill(1),
    returnWaybillNumber: status === 'returned' ? waybill(2) : null,
    deliveryCostAmount: 8_000,
    weightGrams: 1_000,
    lengthCm: 30,
    widthCm: 25,
    heightCm: 10,
    declaredValueAmount: totalAmount,
    codAmount: totalAmount,
    requestedBy: order.staffId,
    createdAt: packed.at,
  });
}
