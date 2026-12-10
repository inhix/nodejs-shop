import { Controller, Headers, HttpCode, HttpStatus, Inject, Post, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import {
  liqpayCallbackSchema,
  MONOBANK_SIGNATURE_HEADER,
  monobankWebhookSchema,
  webhookAckSchema,
} from '@shop/contracts';
import type { LiqpayCallback, MonobankWebhook, WebhookAck } from '@shop/contracts';
import type { FastifyRequest } from 'fastify';

import { Public } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { liqpayCallbackUpdate } from './liqpay/liqpay-update.js';
import { monobankUpdate } from './monobank/monobank-update.js';
import { PaymentsService } from './payments.service.js';

/**
 * Provider webhooks (ADR 0019, #171). Public: the provider has no session; the signature over
 * the raw body is what proves who sent it. Fast: verify, record, write outbox events, answer.
 */
@Controller('webhooks')
@Public()
export class WebhooksController {
  constructor(@Inject(PaymentsService) private readonly service: PaymentsService) {}

  @Post('monobank')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(webhookAckSchema)
  async monobank(
    @Req() request: RawBodyRequest<FastifyRequest>,
    @Headers(MONOBANK_SIGNATURE_HEADER) signature: string | undefined,
    @ValidBody(monobankWebhookSchema) body: MonobankWebhook,
  ): Promise<WebhookAck> {
    await this.service.handleWebhook('monobank', request.rawBody, signature, () =>
      monobankUpdate(body),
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
