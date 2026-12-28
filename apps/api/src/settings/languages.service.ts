import { Inject, Injectable } from '@nestjs/common';
import { OPTIONAL_LOCALES, SHOP_LOCALES } from '@shop/contracts';
import type {
  AdminLanguages,
  OptionalLocale,
  SaveLanguagesRequest,
  ShopLocale,
  StoreLanguages,
} from '@shop/contracts';
import { z } from 'zod';

import type { AuditContext } from '../platform/audit/audit.service.js';
import { SettingsStore } from './settings-store.js';
import type { Setting } from './settings-store.js';

const LANGUAGES_OFF: Setting<OptionalLocale[]> = {
  key: 'languages_off',
  schema: z.array(z.enum(OPTIONAL_LOCALES)),
  initial: [],
  what: 'list of languages',
  action: 'settings.languages_changed',
  field: 'off',
};

/** Which languages customers can choose (#729). */
@Injectable()
export class LanguagesService {
  constructor(@Inject(SettingsStore) private readonly store: SettingsStore) {}

  async forStaff(): Promise<AdminLanguages> {
    const { value, version } = await this.store.read(LANGUAGES_OFF);
    return { off: value, version };
  }

  async forCustomers(): Promise<StoreLanguages> {
    const off: readonly ShopLocale[] = (await this.store.read(LANGUAGES_OFF)).value;
    return { languages: SHOP_LOCALES.filter((locale) => !off.includes(locale)) };
  }

  async save(
    { version, off }: SaveLanguagesRequest,
    context: AuditContext,
  ): Promise<AdminLanguages> {
    // In one order, so that the same choice is no change.
    const value = OPTIONAL_LOCALES.filter((locale) => off.includes(locale));
    const saved = await this.store.save(LANGUAGES_OFF, { value, version }, context);
    return { off: saved.value, version: saved.version };
  }
}
