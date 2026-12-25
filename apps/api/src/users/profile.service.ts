import { Inject, Injectable } from '@nestjs/common';
import { isPersonName } from '@shop/contracts';
import type { UpdateProfileRequest, User } from '@shop/contracts';
import { eq } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { ValidationProblemException } from '../http/validation.js';
import { ukrainianPhone } from '../platform/phone.js';
import { USER_COLUMNS } from './user-columns.js';
import { users } from './users.schema.js';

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
function checkNames(user: User, names: Omit<UpdateProfileRequest, 'phone'>): void {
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
 * The signed-in user's own name and phone (#400). They only fill in checkout: orders keep the
 * contacts they were placed with, and the phone is unconfirmed, so nothing may trust it.
 */
@Injectable()
export class ProfileService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /** Fields left out stay as they are; `null` removes an optional one. */
  async update(user: User, { phone: typed, ...names }: UpdateProfileRequest): Promise<User> {
    checkNames(user, names);
    const phone = typeof typed === 'string' ? ukrainianPhone(typed) : typed;
    if (typeof typed === 'string' && phone === undefined) throw invalidPhone();
    const changes = { ...names, phone };
    if (Object.values(changes).every((value) => value === undefined)) return user;
    const [updated] = await this.db
      .update(users)
      .set(changes)
      .where(eq(users.id, user.id))
      .returning(USER_COLUMNS);
    if (updated === undefined) throw new Error('The signed-in user no longer exists');
    return updated;
  }
}
