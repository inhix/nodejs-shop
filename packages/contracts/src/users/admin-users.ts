import { z } from 'zod';

import { paginatedSchema, paginationQuerySchema } from '../common/pagination.js';
import { emailSchema, ROLES, roleSchema, userSchema } from './users.js';

/** A user as staff see it in the admin app. */
export const adminUserSchema = userSchema
  // Personal details staff do not need to manage accounts (#400).
  .omit({ paternalName: true, phone: true })
  .extend({
    /** Whether a second factor is on (ADR 0037); customers never have one. */
    secondFactor: z.boolean(),
    createdAt: z.iso.datetime(),
    /** When the account was deleted: what is left then names nobody (#597). */
    deletedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'AdminUser' });

export type AdminUser = z.infer<typeof adminUserSchema>;

/** `role=staff,admin`: one or more roles, comma-separated. */
const roleListSchema = z
  .string()
  .max(100)
  .transform((value, context) => {
    const parsed = z
      .array(roleSchema)
      .min(1)
      .safeParse(value.split(',').map((part) => part.trim()));
    if (!parsed.success) {
      context.addIssue({ code: 'custom', message: `Roles: ${ROLES.join(', ')}` });
      return z.NEVER;
    }
    return [...new Set(parsed.data)];
  });

/** `GET /admin/users`: newest first. */
export const adminUserListQuerySchema = paginationQuerySchema.extend({
  role: roleListSchema.optional(),
  /** Every word must be in the email, the first name or the last name (#481). */
  q: z.string().trim().min(1).max(254).optional(),
});

export type AdminUserListQuery = z.infer<typeof adminUserListQuerySchema>;

export const adminUserListSchema = paginatedSchema(adminUserSchema).meta({ id: 'AdminUserList' });

export type AdminUserList = z.infer<typeof adminUserListSchema>;

export const changeRoleRequestSchema = z
  .strictObject({ role: roleSchema })
  .meta({ id: 'ChangeRoleRequest', description: "Ends the user's sessions (ADR 0012)." });

export type ChangeRoleRequest = z.infer<typeof changeRoleRequestSchema>;

/** `POST /admin/users/{id}/deletion`: the customer's email, typed to confirm (#597). */
export const deleteUserRequestSchema = z.strictObject({ email: emailSchema }).meta({
  id: 'DeleteUserRequest',
  description: "The customer's email, as a check that this is the right account.",
});

export type DeleteUserRequest = z.infer<typeof deleteUserRequestSchema>;

/** At `/email` when it is not the account's. */
export const EMAIL_MISMATCH = 'email_mismatch';
