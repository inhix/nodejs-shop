import { sql } from 'drizzle-orm';

import { users } from './users.schema.js';

/** The columns a `User` response is built from. */
export const USER_COLUMNS = {
  id: users.id,
  email: users.email,
  firstName: users.firstName,
  lastName: users.lastName,
  paternalName: users.paternalName,
  phone: users.phone,
  role: users.role,
  locale: users.locale,
  emailVerified: sql<boolean>`${users.emailVerifiedAt} IS NOT NULL`,
};
