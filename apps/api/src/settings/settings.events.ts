import { z } from 'zod';

import { defineEvent } from '../platform/outbox/outbox-event.js';
import { SETTING_KEYS } from './settings.schema.js';

const payloadSchema = z.strictObject({ key: z.enum(SETTING_KEYS) });

export type SettingsChanged = z.infer<typeof payloadSchema>;

/** An administrator changed something customers see on every page (#685). About the setting's row. */
export const settingsChanged = defineEvent('settings.changed', payloadSchema);
