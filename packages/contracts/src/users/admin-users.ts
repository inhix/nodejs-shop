import { z } from 'zod';

import { paginatedSchema, paginationQuerySchema } from '../common/pagination.js';
import { roleSchema, userSchema } from './users.js';

/** A user as staff see it in the admin app. */
export const adminUserSchema = userSchema
  // Personal details staff do not need to manage accounts (#400).
  .omit({ paternalName: true, phone: true })
  .extend({ createdAt: z.iso.datetime() })
  .meta({ id: 'AdminUser' });

export type AdminUser = z.infer<typeof adminUserSchema>;

/** `GET /admin/users`: newest first; `email` matches any part of the address. */
export const adminUserListQuerySchema = paginationQuerySchema.extend({
  email: z.string().trim().toLowerCase().min(1).max(254).optional(),
});

export type AdminUserListQuery = z.infer<typeof adminUserListQuerySchema>;

export const adminUserListSchema = paginatedSchema(adminUserSchema).meta({ id: 'AdminUserList' });

export type AdminUserList = z.infer<typeof adminUserListSchema>;

export const changeRoleRequestSchema = z
  .strictObject({ role: roleSchema })
  .meta({ id: 'ChangeRoleRequest', description: "Ends the user's sessions (ADR 0012)." });

export type ChangeRoleRequest = z.infer<typeof changeRoleRequestSchema>;
