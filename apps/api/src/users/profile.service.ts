import { Inject, Injectable } from '@nestjs/common';
import { isPersonName } from '@shop/contracts';
import type { UpdateProfileRequest, User } from '@shop/contracts';
import { and, eq, isNull } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { ValidationProblemException } from '../http/validation.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { ukrainianPhone } from '../platform/phone.js';
import { sessionEnded } from './session-ended.js';
import { USER_COLUMNS } from './user-columns.js';
import { users } from './users.schema.js';

const NAME_FIELDS = ['firstName', 'lastName', 'paternalName'] as const;

function invalidPhone(): ValidationProblemException {
  return new ValidationProblemException([
    {
      in: 'body',
      pointer: '/phone',
      code: 'invalid_phone',
      detail: 'A Ukrainian mobile number, e.g. 050 123 45 67.',
    },
  ]);
}

/**
 * Refuses a new name that is not one (#476 U4), with the code registration answers. A name the
 * account already has passes: older ones must not keep their owner from saving a phone.
 */
function checkNames(user: User, names: Omit<UpdateProfileRequest, 'phone' | 'locale'>): void {
  const refused = (['firstName', 'lastName', 'paternalName'] as const).filter((field) => {
    const name = names[field];
    return typeof name === 'string' && name !== user[field] && !isPersonName(name);
  });
  if (refused.length === 0) return;
  throw new ValidationProblemException(
    refused.map((field) => ({
      in: 'body',
      pointer: `/${field}`,
      code: 'custom',
      detail: 'Only letters, apostrophes, hyphens and spaces.',
    })),
  );
}

/**
 * The signed-in user's own name, phone (#400) and language. Name and phone only fill in checkout: orders keep the
 * contacts they were placed with, and the phone is unconfirmed, so nothing may trust it.
 */
@Injectable()
export class ProfileService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Fields left out stay as they are; `null` removes an optional one. */
  async update(
    user: User,
    { phone: typed, locale, ...names }: UpdateProfileRequest,
    requestId: string,
  ): Promise<User> {
    checkNames(user, names);
    const phone = typeof typed === 'string' ? ukrainianPhone(typed) : typed;
    if (typeof typed === 'string' && phone === undefined) throw invalidPhone();
    const changes = { ...names, phone, locale };
    if (Object.values(changes).every((value) => value === undefined)) return user;
    return this.db.transaction(async (tx) => {
      const [before] = await tx
        .select(USER_COLUMNS)
        .from(users)
        .where(and(eq(users.id, user.id), isNull(users.deletedAt)))
        .for('no key update');
      // Deleted while this ran (#597): nothing may be written back.
      if (before === undefined) throw sessionEnded();
      const [updated] = await tx
        .update(users)
        .set(changes)
        .where(eq(users.id, user.id))
        .returning(USER_COLUMNS);
      if (updated === undefined) throw new Error('User update returned no row');
      await this.recordRename(before, updated, requestId, tx);
      return updated;
    });
  }

  /** Orders' histories show the name staff have now, so a change of it must leave a trace. */
  private async recordRename(
    before: User,
    after: User,
    requestId: string,
    tx: Transaction,
  ): Promise<void> {
    if (after.role === 'customer') return;
    const renamed = NAME_FIELDS.filter((field) => before[field] !== after[field]);
    if (renamed.length === 0) return;
    await this.audit.record(
      {
        action: 'user.renamed',
        entityType: 'user',
        entityId: after.id,
        changes: Object.fromEntries(
          renamed.map((field) => [field, { from: before[field], to: after[field] }]),
        ),
      },
      { actorId: after.id, requestId },
      tx,
    );
  }
}
