import { randomUUID } from 'node:crypto';

import type { PickupPointKind } from '@shop/contracts';

import { searchKey } from '../../src/shipping/search-key.js';
import { deliveryCities, pickupPoints } from '../../src/shipping/shipping.schema.js';
import type { MigratedDatabase } from './postgres.js';

export interface TestPickupPoint {
  readonly id: string;
  readonly cityId: string;
}

/**
 * An active Nova Poshta city with one pickup point, as the nightly sync would store them
 * (#242): checkout needs one for every order (#245).
 */
export async function addPickupPoint(
  db: MigratedDatabase['db'],
  options: { kind?: PickupPointKind; active?: boolean; number?: string } = {},
): Promise<TestPickupPoint> {
  const kind = options.kind ?? 'branch';
  const [city] = await db
    .insert(deliveryCities)
    .values({
      carrier: 'nova_poshta',
      providerRef: randomUUID(),
      name: 'Київ',
      region: 'Київська',
      searchKey: searchKey('Київ'),
      isActive: true,
      lastSeenAt: new Date(),
    })
    .returning({ id: deliveryCities.id });
  if (city === undefined) throw new Error('city not inserted');
  const number = options.number ?? '1';
  const address = 'Київ, вул. Пирогівський шлях, 135';
  const [point] = await db
    .insert(pickupPoints)
    .values({
      cityId: city.id,
      carrier: 'nova_poshta',
      providerRef: randomUUID(),
      kind,
      number,
      name: `${kind === 'locker' ? 'Поштомат' : 'Відділення'} №${number}: вул. Пирогівський шлях, 135`,
      shortAddress: address,
      searchKey: searchKey(`${number} ${address}`),
      providerType: 'test-type',
      providerCategory: kind === 'locker' ? 'Postomat' : 'Branch',
      providerStatus: 'Working',
      isActive: options.active ?? true,
      lastSeenAt: new Date(),
    })
    .returning({ id: pickupPoints.id });
  if (point === undefined) throw new Error('point not inserted');
  return { id: point.id, cityId: city.id };
}
