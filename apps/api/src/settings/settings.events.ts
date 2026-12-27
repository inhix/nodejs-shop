import { z } from 'zod';

import { defineEvent } from '../platform/outbox/outbox-event.js';

const payloadSchema = z.strictObject({ key: z.literal('contact_links') });

export type SettingsChanged = z.infer<typeof payloadSchema>;

/** An administrator changed something customers see on every page (#685). About the setting's row. */
export const settingsChanged = defineEvent('settings.changed', payloadSchema);
