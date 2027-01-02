import type { EmailFrameParts } from '@shop/contracts';

import { settingsContactDetails } from '../../../legal/seller';
import { shopPictures } from '../../../shop-files/shop-files';
import { shopName } from '../../../site/shop-name';

// From the settings and the shop's own files, which the build does not have.
export const dynamic = 'force-dynamic';

/**
 * The worker's question what surrounds its emails (`EMAIL_FRAME_PATH`, ADR 0062). All of it is on
 * the shop's pages anyway, so it asks for no secret.
 */
export async function GET(): Promise<Response> {
  const [uk, en, ru] = await Promise.all([shopName('uk'), shopName('en'), shopName('ru')]);
  const logo = shopPictures()['email-logo'];
  const parts: EmailFrameParts = {
    names: { uk, en, ru },
    logo: logo === undefined ? null : { path: logo.path, width: logo.width, height: logo.height },
    contactDetails: settingsContactDetails(),
  };
  return Response.json(parts);
}
