import { z } from 'zod';

import { defineEvent } from '../platform/outbox/outbox-event.js';
import { SETTING_KEYS } from './settings.schema.js';

const payloadSchema = z.strictObject({ key: z.enum([...SETTING_KEYS, 'page_texts']) });

export type SettingsChanged = z.infer<typeof payloadSchema>;

/** An administrator changed something customers see (#685): a setting, or a page's texts (#734). About its row. */
export const settingsChanged = defineEvent('settings.changed', payloadSchema);
