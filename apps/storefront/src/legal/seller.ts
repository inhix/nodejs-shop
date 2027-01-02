import 'server-only';
import { DEFAULT_LOCALE, storeContactDetailsSchema } from '@shop/contracts';
import type { ContactDetails, Locale } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';

import { getConfig } from '../config';
import { getKeptApiClient } from '../kept-api-client';
import type { SellerDetails } from './legal-text';

type Contacts = Pick<SellerDetails, 'sellerPhone' | 'sellerEmail' | 'sellerHours'>;

/** The phone, email and hours from the storefront's settings, until an administrator saves them. */
export function settingsContacts(): Contacts {
  const config = getConfig();
  return {
    ...(config.SELLER_PHONE === undefined ? {} : { sellerPhone: config.SELLER_PHONE }),
    ...(config.SELLER_EMAIL === undefined ? {} : { sellerEmail: config.SELLER_EMAIL }),
    ...(config.SELLER_HOURS === undefined ? {} : { sellerHours: config.SELLER_HOURS }),
  };
}

/** The same as the admin saves them, empty where the settings have nothing. */
export function settingsContactDetails(): ContactDetails {
  const { sellerPhone = '', sellerEmail = '', sellerHours = '' } = settingsContacts();
  return { phone: sellerPhone, email: sellerEmail, hours: { uk: sellerHours } };
}

/**
 * The seller's details: who it is from the storefront's settings (#340), how to reach the shop from
 * the admin once it is saved there (#734).
 */
export async function sellerDetails(locale: Locale): Promise<SellerDetails> {
  const config = getConfig();
  const loaded = await load(storeContactDetailsSchema, () =>
    getKeptApiClient().GET('/store/contact-details'),
  );
  const saved = loaded.ok ? loaded.data.details : null;
  return {
    shopUrl: config.STOREFRONT_URL,
    ...(config.SELLER_NAME === undefined ? {} : { sellerName: config.SELLER_NAME }),
    ...(config.SELLER_TAX_ID === undefined ? {} : { sellerTaxId: config.SELLER_TAX_ID }),
    ...(config.SELLER_ADDRESS === undefined ? {} : { sellerAddress: config.SELLER_ADDRESS }),
    ...(saved === null
      ? settingsContacts()
      : {
          sellerPhone: saved.phone,
          sellerEmail: saved.email,
          sellerHours: saved.hours[locale] ?? saved.hours[DEFAULT_LOCALE],
        }),
  };
}
