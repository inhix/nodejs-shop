import { randomUUID } from 'node:crypto';

import type { INestApplicationContext } from '@nestjs/common';

import { HandReceiptsService } from '../../src/fiscalization/hand-receipts.service.js';
import { users } from '../../src/users/users.schema.js';
import type { MigratedDatabase } from './postgres.js';

/** Staff record a failed receipt as issued by hand (#433 R3); answers the outcome. */
export async function recordByHand(
  app: INestApplicationContext,
  db: MigratedDatabase['db'],
  receipt: { id: string; orderId: string } | undefined,
  fiscalCode = `FN-${randomUUID()}`,
) {
  if (receipt === undefined) throw new Error('No receipt to record');
  const [staff] = await db
    .insert(users)
    .values({
      email: `staff-${randomUUID()}@example.com`,
      passwordHash: 'unused',
      firstName: 'Test',
      lastName: 'Staff',
      role: 'staff',
    })
    .returning({ id: users.id });
  const recorded = { receiptId: receipt.id, fiscalCode, actorId: staff?.id ?? '' };
  return db.transaction((tx) => app.get(HandReceiptsService).record(receipt.orderId, recorded, tx));
}
