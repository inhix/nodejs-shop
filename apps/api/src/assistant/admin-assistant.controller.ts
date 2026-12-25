import type { Readable } from 'node:stream';

import { Controller, Get, Header, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import {
  assistantAnswerSchema,
  assistantQuestionSchema,
  assistantStatusSchema,
} from '@shop/contracts';
import type { AssistantQuestion, AssistantStatus, User } from '@shop/contracts';

import { CurrentUser, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { AssistantService } from './assistant.service.js';

/** The staff's helper in the admin panel (#549). */
@Controller('admin/assistant')
export class AdminAssistantController {
  constructor(@Inject(AssistantService) private readonly assistant: AssistantService) {}

  @Get()
  @RequirePermission('assistant:use')
  @ResponseSchema(assistantStatusSchema)
  status(): AssistantStatus {
    return this.assistant.status();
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
}
