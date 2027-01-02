import { EDITED_PAGES } from '@shop/contracts';
import type { HomeContent, OptionalLocale, PageContent } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { id, oneOf, positive, timestamps, version } from '../database/columns.js';
import { users } from '../users/users.schema.js';

/** The settings an administrator edits (ADR 0048), each one row. */
export const SETTING_KEYS = [
  'contact_links',
  'languages_off',
  'contact_details',
  'info_line',
  'opening_hours',
] as const;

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

/**
 * Every saved version of the front page and the footer's pages (#734, ADR 0053). Rows are only added:
 * customers see the latest, and an earlier offer tells what was agreed when somebody ordered.
 */
export const pageVersions = pgTable(
  'page_versions',
  {
    id: id(),
    page: text({ enum: EDITED_PAGES }).notNull(),
    version: integer().notNull(),
    /** Checked with the page's schema when written and when read. */
    content: jsonb().$type<HomeContent | PageContent>().notNull(),
    /** Translations from before the Ukrainian text changed. */
    outdated: text().array().$type<OptionalLocale[]>().notNull(),
    /** Null for the start texts, which the first save keeps as version 1. */
    authorId: uuid().references(() => users.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('page_versions_page_version_key').on(table.page, table.version),
    index('page_versions_author_id_idx').on(table.authorId),
    oneOf('page_versions_page_valid', table.page, EDITED_PAGES),
    positive('page_versions_version_positive', table.version),
  ],
);
