import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';

import type { AppConfig } from '../config/config.js';
import { AdminAssistantController } from './admin-assistant.controller.js';
import { AssistantService } from './assistant.service.js';
import { ClaudeAssistant } from './claude.assistant.js';
import { TEXT_ASSISTANT } from './text-assistant.js';
import type { TextAssistant } from './text-assistant.js';

/** Claude, or undefined without an API key: the helper is then off and the admin hides it. */
function textAssistant(config: AppConfig): TextAssistant | undefined {
  return config.ANTHROPIC_API_KEY === undefined
    ? undefined
    : new ClaudeAssistant({ apiKey: config.ANTHROPIC_API_KEY, baseUrl: config.ANTHROPIC_API_URL });
}

/** The staff's helper (#549, ADR 0038). It owns no tables. */
@Module({})
export class AssistantModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AssistantModule,
      controllers: [AdminAssistantController],
      providers: [AssistantService, { provide: TEXT_ASSISTANT, useValue: textAssistant(config) }],
    };
  }
}
