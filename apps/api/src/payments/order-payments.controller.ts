import { Controller, Headers, HttpCode, HttpStatus, Inject, Post, Req } from '@nestjs/common';
import {
  createPaymentRequestSchema,
  IDEMPOTENCY_KEY_HEADER,
  idempotencyKeySchema,
  ORDER_TOKEN_HEADER,
  orderParamsSchema,
  paymentAttemptSchema,
} from '@shop/contracts';
import type { CreatePaymentRequest, OrderParams, PaymentAttempt } from '@shop/contracts';
import type { FastifyRequest } from 'fastify';

import { Public } from '../http/access.js';
import { ownerOf } from '../orders/orders.service.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams } from '../http/validation.js';
import { secretTokenFrom } from '../platform/secret-token.js';
import { PaymentsService } from './payments.service.js';

/**
 * Paying an order (#169). Public because guests pay too: the order's customer (session) or a
 * guest with the order's token may start a payment; anyone else gets 404.
 */
@Controller('store/orders/:id/payments')
@Public()
export class OrderPaymentsController {
  constructor(@Inject(PaymentsService) private readonly service: PaymentsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseSchema(paymentAttemptSchema)
  create(
    @Req() request: FastifyRequest,
    @ValidParams(orderParamsSchema) params: OrderParams,
    @ValidBody(createPaymentRequestSchema) body: CreatePaymentRequest,
    @Headers(IDEMPOTENCY_KEY_HEADER) idempotencyKey: string | undefined,
    @Headers(ORDER_TOKEN_HEADER) orderToken: string | undefined,
  ): Promise<PaymentAttempt> {
    const key = idempotencyKeySchema.safeParse(idempotencyKey);
    if (!key.success) {
      throw new ProblemException(HttpStatus.BAD_REQUEST, {
        code: 'idempotency_key_required',
        detail:
          'Send a new random Idempotency-Key per payment attempt (8–128 letters, digits, - or _).',
      });
    }
    const token = secretTokenFrom(orderToken);
    return this.service.startCardPayment(
      params.id,
      {
        ...(request.auth === undefined ? {} : ownerOf(request.auth.user)),
        ...(token === undefined ? {} : { orderToken: token }),
      },
      body.provider,
      key.data,
    );
  }
}
