import 'server-only';
import { secretTokenSchema } from '@shop/contracts';
import { cookies } from 'next/headers';

import { CART_COOKIE } from './cart-cookie';

/**
 * The guest cart token of the request being handled, or `undefined`. A cookie that does not
 * look like a token (43 base64url characters) counts as none, as the API treats it.
 */
export async function getCartToken(): Promise<string | undefined> {
  const parsed = secretTokenSchema.safeParse((await cookies()).get(CART_COOKIE)?.value);
  return parsed.success ? parsed.data : undefined;
}
