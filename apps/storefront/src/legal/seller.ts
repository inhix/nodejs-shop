import 'server-only';

import { getConfig } from '../config';
import type { SellerDetails } from './legal-text';

/** The seller's details from the storefront's settings (#340). */
export function sellerDetails(): SellerDetails {
  const config = getConfig();
  return {
    shopUrl: config.STOREFRONT_URL,
    ...(config.SELLER_NAME === undefined ? {} : { sellerName: config.SELLER_NAME }),
    ...(config.SELLER_TAX_ID === undefined ? {} : { sellerTaxId: config.SELLER_TAX_ID }),
    ...(config.SELLER_ADDRESS === undefined ? {} : { sellerAddress: config.SELLER_ADDRESS }),
    ...(config.SELLER_PHONE === undefined ? {} : { sellerPhone: config.SELLER_PHONE }),
    ...(config.SELLER_EMAIL === undefined ? {} : { sellerEmail: config.SELLER_EMAIL }),
    ...(config.SELLER_HOURS === undefined ? {} : { sellerHours: config.SELLER_HOURS }),
  };
}
