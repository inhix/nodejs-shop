import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';

import { BackInStockService } from '../catalog/back-in-stock.service.js';
import { backInStock } from '../catalog/catalog.events.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { storefrontLink } from '../platform/storefront-link.js';
import { EmailService } from './email.service.js';
import { renderBackInStock } from './templates/back-in-stock.js';

type Payload = Readonly<z.infer<typeof backInStock.schema>>;

/** "It is back in stock" (#751, ADR 0055), once per request; then the address is deleted. */
@Injectable()
export class BackInStockEmailJob implements JobHandler<EventEnvelope<Payload>> {
  readonly queue = 'notifications';
  readonly name = 'notifications.back_in_stock';
  readonly consumes = backInStock;
  readonly schema = envelopeSchema(backInStock);

  constructor(
    @Inject(EmailService) private readonly emails: EmailService,
    @Inject(BackInStockService) private readonly requests: BackInStockService,
  ) {}

  async handle(data: EventEnvelope<Payload>): Promise<void> {
    const storefront = this.emails.storefrontUrl;
    if (storefront === undefined) return;
    const { requestId } = data.payload;
    const notice = await this.requests.noticeFor(requestId);
    if (notice === undefined) return;
    const { email, locale, productSlug, variantId } = notice;
    // Sent, sent before, or refused for good; anything else throws and is tried again.
    await this.emails.sendOnce({
      dedupKey: `${data.eventId}.back_in_stock`,
      template: 'back_in_stock',
      locale,
      to: email,
      render: () =>
        renderBackInStock({
          ...notice,
          productUrl: storefrontLink(
            storefront,
            locale,
            `/product/${productSlug}?variant=${variantId}`,
          ),
          // After `#`, so the token never reaches a server log.
          stopUrl: storefrontLink(
            storefront,
            locale,
            `/stop-notifications#token=${encodeURIComponent(this.requests.stopToken(email))}`,
          ),
        }),
    });
    await this.requests.forget(requestId);
  }
}
