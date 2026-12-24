import 'server-only';
import { currentUserSchema } from '@shop/contracts';
import type { CurrentUser } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { redirect } from 'next/navigation';
import { cache } from 'react';

import { getApiClient } from '../api-client';
import { secondFactorSetUpPath } from './sign-in-state';
import { staffCheck } from './staff-check';
import type { StaffCheck } from './staff-check';

/** One `GET /me` per request, however many layouts and pages ask. */
export const checkStaff = cache(async (): Promise<StaffCheck> => {
  const client = await getApiClient();
  return staffCheck(await load(currentUserSchema, () => client.GET('/me')));
});

/**
 * For every staff page and the layout around them: a page renders only for a staff member
 * who passed their second factor.
 * Layouts are not rendered again on client-side navigation, so each page calls this too; the
 * proxy has already sent requests without a session cookie to `/login`. Returns `null` when the
 * API could not answer.
 */
export async function requireStaff(): Promise<CurrentUser | null> {
  const check = await checkStaff();
  if (check.kind === 'signed-out') redirect('/login?expired=1');
  if (check.kind === 'not-staff') redirect('/no-access');
  // Signed in with the password alone, here or in the storefront (ADR 0037).
  if (check.kind === 'staff' && check.user.secondFactor === 'required') redirect('/second-factor');
  if (check.kind === 'staff' && check.user.secondFactor === 'setup_required') {
    redirect(secondFactorSetUpPath(null));
  }
  return check.kind === 'staff' ? check.user : null;
}
