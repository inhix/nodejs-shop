import { Controller, Headers, HttpCode, HttpStatus, Inject, Post, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import {
  liqpayCallbackSchema,
  MONOBANK_SIGNATURE_HEADER,
  monobankWebhookBodySchema,
  webhookAckSchema,
} from '@shop/contracts';
import type { LiqpayCallback, WebhookAck } from '@shop/contracts';
import type { FastifyRequest } from 'fastify';

import { Public } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { liqpayCallbackUpdate } from './liqpay/liqpay-update.js';
import { monobankWebhookUpdate } from './monobank/monobank-update.js';
import { PaymentsService } from './payments.service.js';

/**
 * Provider webhooks (ADR 0019, #171). Public: the provider has no session; the signature over
 * the raw body is what proves who sent it. Fast: verify, record, write outbox events, answer.
 */
@Controller('webhooks')
@Public()
export class WebhooksController {
  constructor(@Inject(PaymentsService) private readonly service: PaymentsService) {}

  /**
   * The signature is checked before the body's shape (#181 G8): an unsigned body is refused as
   * unsigned (401), and a signed one we cannot read is recorded, not bounced (ADR 0019).
   */
  @Post('monobank')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(webhookAckSchema)
  async monobank(
    @Req() request: RawBodyRequest<FastifyRequest>,
    @Headers(MONOBANK_SIGNATURE_HEADER) signature: string | undefined,
    @ValidBody(monobankWebhookBodySchema) body: Record<string, unknown>,
  ): Promise<WebhookAck> {
    const raw = request.rawBody;
    await this.service.handleWebhook('monobank', raw, signature, () =>
      monobankWebhookUpdate(body, raw ?? Buffer.alloc(0)),
    );
    return { received: true };
  }

  /**
   * LiqPay posts a form (#177): `signature` covers the `data` string, so that is what is
   * verified, before `data` is decoded at all.
   */
  @Post('liqpay')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(webhookAckSchema)
  async liqpay(@ValidBody(liqpayCallbackSchema) body: LiqpayCallback): Promise<WebhookAck> {
    await this.service.handleWebhook('liqpay', Buffer.from(body.data), body.signature, () =>
      liqpayCallbackUpdate(body.data),
    );
    return { received: true };
  }
}
