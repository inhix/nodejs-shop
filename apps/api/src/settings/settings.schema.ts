import { sql } from 'drizzle-orm';
import { check, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';

import { id, oneOf, positive, timestamps, version } from '../database/columns.js';

/** The settings an administrator edits (ADR 0048), each one row. */
export const SETTING_KEYS = ['contact_links', 'languages_off'] as const;

export type SettingKey = (typeof SETTING_KEYS)[number];

export const shopSettings = pgTable(
  'shop_settings',
  {
    id: id(),
    key: text({ enum: SETTING_KEYS }).notNull(),
    /** Checked with the setting's own schema when written and when read. */
    value: jsonb().notNull(),
    version: version(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('shop_settings_key_key').on(table.key),
    oneOf('shop_settings_key_valid', table.key, SETTING_KEYS),
    check('shop_settings_value_present', sql`jsonb_typeof(${table.value}) <> 'null'`),
    positive('shop_settings_version_positive', table.version),
  ],
);
