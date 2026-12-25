import type { Readable } from 'node:stream';

import { Controller, Get, Header, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import {
  assistantAnswerSchema,
  assistantQuestionSchema,
  assistantStatusSchema,
  productTextRequestSchema,
  productTextSchema,
  sendRequestSchema,
  sentRequestSchema,
} from '@shop/contracts';
import type {
  AssistantQuestion,
  AssistantStatus,
  ProductText,
  ProductTextRequest,
  SendRequest,
  SentRequest,
  User,
} from '@shop/contracts';

import { CurrentUser, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { AssistantService } from './assistant.service.js';
import { ProductTextsService } from './product-texts.service.js';
import { RequestsService } from './requests.service.js';

/** The staff's helper in the admin panel (#549). */
@Controller('admin/assistant')
export class AdminAssistantController {
  constructor(
    @Inject(AssistantService) private readonly assistant: AssistantService,
    @Inject(RequestsService) private readonly requests: RequestsService,
    @Inject(ProductTextsService) private readonly productTexts: ProductTextsService,
  ) {}

  @Get()
  @RequirePermission('assistant:use')
  @ResponseSchema(assistantStatusSchema)
  status(@CurrentUser() user: User): AssistantStatus {
    return this.assistant.status(user);
  }

  /** Streams the answer. Once it has begun, a failure is its last line, not a status code. */
  @Post('questions')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('assistant:use')
  @Header('content-type', 'application/x-ndjson; charset=utf-8')
  @Header('cache-control', 'no-store, no-transform')
  @ResponseSchema(assistantAnswerSchema)
  ask(
    @CurrentUser() user: User,
    @ValidBody(assistantQuestionSchema) question: AssistantQuestion,
  ): Promise<Readable> {
    return this.assistant.ask(question, user);
  }

  /** Suggests a text for the product form. It reads and saves nothing. */
  @Post('product-texts')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('catalog:write')
  @ResponseSchema(productTextSchema)
  suggestProductText(
    @CurrentUser() user: User,
    @ValidBody(productTextRequestSchema) request: ProductTextRequest,
  ): Promise<ProductText> {
    return this.productTexts.suggest(request, user);
  }

  /** Sends a request to the developer, once the administrator has checked the draft. */
  @Post('requests')
  @RequirePermission('requests:send')
  @ResponseSchema(sentRequestSchema)
  sendRequest(
    @CurrentUser() user: User,
    @RequestId() requestId: string,
    @ValidBody(sendRequestSchema) request: SendRequest,
  ): Promise<SentRequest> {
    return this.requests.send(request, user, requestId);
  }
}
