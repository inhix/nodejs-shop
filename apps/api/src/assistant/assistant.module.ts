import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';

import { CatalogModule } from '../catalog/catalog.module.js';
import type { AppConfig } from '../config/config.js';
import { AdminAssistantController } from './admin-assistant.controller.js';
import { AssistantService } from './assistant.service.js';
import { ClaudeAssistant } from './claude.assistant.js';
import { GithubRequestTracker } from './github-request-tracker.js';
import { ProductTextsService } from './product-texts.service.js';
import { REQUEST_TRACKER } from './request-tracker.js';
import type { RequestTracker } from './request-tracker.js';
import { RequestsService } from './requests.service.js';
import { ShopLookups } from './shop-lookups.js';
import { TEXT_ASSISTANT } from './text-assistant.js';
import type { TextAssistant } from './text-assistant.js';

/** Claude, or undefined without an API key: the helper is then off and the admin hides it. */
function textAssistant(config: AppConfig): TextAssistant | undefined {
  return config.ANTHROPIC_API_KEY === undefined
    ? undefined
    : new ClaudeAssistant({ apiKey: config.ANTHROPIC_API_KEY, baseUrl: config.ANTHROPIC_API_URL });
}

/** GitHub, or undefined without a repository and its token: nobody can send requests then. */
function requestTracker(config: AppConfig): RequestTracker | undefined {
  const { GITHUB_API_URL, REQUESTS_GITHUB_REPOSITORY, REQUESTS_GITHUB_TOKEN } = config;
  if (REQUESTS_GITHUB_REPOSITORY === undefined || REQUESTS_GITHUB_TOKEN === undefined) {
    return undefined;
  }
  return new GithubRequestTracker({
    baseUrl: GITHUB_API_URL,
    repository: REQUESTS_GITHUB_REPOSITORY,
    token: REQUESTS_GITHUB_TOKEN,
  });
}

/** The staff's helper (#549, ADR 0038). It owns no tables. */
@Module({})
export class AssistantModule {
  /** `checkout`: the app's own instance, whose services the lookups read through. */
  static forRoot(config: AppConfig, checkout: DynamicModule): DynamicModule {
    return {
      module: AssistantModule,
      imports: [CatalogModule, checkout],
      controllers: [AdminAssistantController],
      providers: [
        AssistantService,
        RequestsService,
        ProductTextsService,
        ShopLookups,
        { provide: TEXT_ASSISTANT, useValue: textAssistant(config) },
        { provide: REQUEST_TRACKER, useValue: requestTracker(config) },
      ],
    };
  }
}
