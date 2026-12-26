export const USER_ACTIONS = ['role', 'sessions', 'secondFactor', 'delete'] as const;

export type UserAction = (typeof USER_ACTIONS)[number];

/** The API's refusals an administrator can do something about; any other is `generic`. */
const REFUSALS = [
  'own_role',
  'own_second_factor',
  'last_admin',
  'email_not_verified',
  'not_a_customer',
  'orders_in_progress',
  'email_mismatch',
  'forbidden',
  'not_found',
  'unavailable',
] as const;

export type UserRefusal = (typeof REFUSALS)[number] | 'generic';

export function userRefusalOf(code: string): UserRefusal {
  return REFUSALS.find((known) => known === code) ?? 'generic';
}

/** What the last action came to: message keys, translated by the form. */
export interface UserState {
  readonly action?: UserAction;
  readonly result?: 'done' | UserRefusal;
}
