import { startStack } from './global-setup.ts';

/** The stack for the admin's tests (#542): the storefront's, with the admin and what it needs. */
export default async function adminSetup(): Promise<void> {
  await startStack({ withAdmin: true });
}
