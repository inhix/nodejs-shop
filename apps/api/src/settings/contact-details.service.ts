import { Inject, Injectable } from '@nestjs/common';
import { contactDetailsSchema } from '@shop/contracts';
import type {
  AdminContactDetails,
  ContactDetails,
  SaveContactDetailsRequest,
  StoreContactDetails,
} from '@shop/contracts';
import { z } from 'zod';

import { ValidationProblemException } from '../http/validation.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { SettingsStore } from './settings-store.js';
import type { Setting } from './settings-store.js';
import { StartTextsReader } from './start-texts.reader.js';

/** In an object: a setting's value is never null. */
const storedSchema = z.strictObject({ details: contactDetailsSchema.nullable() });

const CONTACT_DETAILS: Setting<z.infer<typeof storedSchema>> = {
  key: 'contact_details',
  schema: storedSchema,
  initial: { details: null },
  what: 'phone, email and opening hours',
  action: 'settings.contact_details_changed',
  field: 'contactDetails',
};

/** The shop's phone, email and opening hours (#734). Until the first save the storefront's settings count. */
@Injectable()
export class ContactDetailsService {
  constructor(
    @Inject(SettingsStore) private readonly store: SettingsStore,
    @Inject(StartTextsReader) private readonly start: StartTextsReader,
  ) {}

  async forStaff(): Promise<AdminContactDetails> {
    const { value, version } = await this.store.read(CONTACT_DETAILS);
    return { ...(value.details ?? (await this.start.read()).contactDetails), version };
  }

  async forCustomers(): Promise<StoreContactDetails> {
    return (await this.store.read(CONTACT_DETAILS)).value;
  }

  async save(
    { version: seen, phone, email, hours }: SaveContactDetailsRequest,
    context: AuditContext,
  ): Promise<AdminContactDetails> {
    const details: ContactDetails = { phone: shopPhone(phone), email, hours };
    const { version } = await this.store.save(
      CONTACT_DETAILS,
      { value: { details }, version: seen },
      context,
    );
    return { ...details, version };
  }
}

/** In E.164, or 400. Unlike a customer's, it may be a landline: nothing is sent to it. */
function shopPhone(typed: string): string {
  const local = /^(?:\+?38)?(0\d{9})$/.exec(typed.replaceAll(/[\s()-]/g, ''))?.[1];
  if (local === undefined) {
    throw new ValidationProblemException([
      {
        in: 'body',
        pointer: '/phone',
        code: 'invalid_phone',
        detail: 'Not a Ukrainian phone number.',
      },
    ]);
  }
  return `+38${local}`;
}
