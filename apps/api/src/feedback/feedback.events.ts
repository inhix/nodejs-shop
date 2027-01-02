import { z } from 'zod';

import { defineEvent } from '../platform/outbox/outbox-event.js';

/** A review came with photos: the worker draws them anew. */
export const reviewPhotosSent = defineEvent(
  'feedback.review_photos_sent',
  z.strictObject({ reviewId: z.uuid() }),
);

/**
 * Photos were published, hidden or dropped with their review. Carries file names, not what
 * happened: the job makes the files match what the database says by then.
 */
export const reviewPhotosChanged = defineEvent(
  'feedback.review_photos_changed',
  z.strictObject({ keys: z.array(z.string()).min(1) }),
);
