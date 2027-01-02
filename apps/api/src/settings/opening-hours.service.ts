import { Inject, Injectable } from '@nestjs/common';
import { openingHoursSchema } from '@shop/contracts';
import type { AdminOpeningHours, SaveOpeningHoursRequest } from '@shop/contracts';
import { z } from 'zod';

import type { AuditContext } from '../platform/audit/audit.service.js';
import { openSince } from './opening-times.js';
import { SettingsStore } from './settings-store.js';
import type { Setting } from './settings-store.js';

/** In an object: a setting's value is never null. */
const storedSchema = z.strictObject({ hours: openingHoursSchema.nullable() });

const OPENING_HOURS: Setting<z.infer<typeof storedSchema>> = {
  key: 'opening_hours',
  schema: storedSchema,
  initial: { hours: null },
  what: 'opening hours',
  action: 'settings.opening_hours_changed',
  field: 'openingHours',
};

/** When staff answer customers (#820). */
@Injectable()
export class OpeningHoursService {
  constructor(@Inject(SettingsStore) private readonly store: SettingsStore) {}

  async forStaff(): Promise<AdminOpeningHours> {
    const { value, version } = await this.store.read(OPENING_HOURS);
    return { hours: value.hours, version };
  }

  async save(
    { version: seen, hours }: SaveOpeningHoursRequest,
    context: AuditContext,
  ): Promise<AdminOpeningHours> {
    const { value, version } = await this.store.save(
      OPENING_HOURS,
      { value: { hours }, version: seen },
      context,
    );
    return { hours: value.hours, version };
  }

  /**
   * When the shop opened today, if it is open at `at`; `null` while it is closed. A shop that has not
   * set its hours counts as always open, so that nothing waits for hours nobody gave.
   */
  async openSince(at: Date): Promise<Date | null> {
    const { hours } = (await this.store.read(OPENING_HOURS)).value;
    return hours === null ? new Date(0) : openSince(hours, at);
  }
}
