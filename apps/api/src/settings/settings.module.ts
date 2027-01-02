import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';

import type { AppConfig } from '../config/config.js';
import { UsersModule } from '../users/users.module.js';
import {
  AdminContactDetailsController,
  StoreContactDetailsController,
} from './contact-details.controller.js';
import { ContactDetailsService } from './contact-details.service.js';
import {
  AdminContactLinksController,
  StoreContactLinksController,
} from './contact-links.controller.js';
import { ContactLinksService } from './contact-links.service.js';
import { AdminInfoLineController, StoreInfoLineController } from './info-line.controller.js';
import { InfoLineService, SHOP_URL } from './info-line.service.js';
import { AdminLanguagesController, StoreLanguagesController } from './languages.controller.js';
import { LanguagesService } from './languages.service.js';
import { PageVersionsService } from './page-versions.service.js';
import { AdminPagesController, StorePagesController } from './pages.controller.js';
import { SettingsStore } from './settings-store.js';
import { START_TEXTS_SOURCE, StartTextsReader } from './start-texts.reader.js';

/** What an administrator sets for the whole shop (ADR 0048): its links, languages, line of information and pages. */
@Module({})
export class SettingsModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: SettingsModule,
      imports: [UsersModule],
      controllers: [
        AdminContactLinksController,
        StoreContactLinksController,
        AdminLanguagesController,
        StoreLanguagesController,
        AdminContactDetailsController,
        StoreContactDetailsController,
        AdminInfoLineController,
        StoreInfoLineController,
        AdminPagesController,
        StorePagesController,
      ],
      providers: [
        SettingsStore,
        ContactLinksService,
        LanguagesService,
        ContactDetailsService,
        InfoLineService,
        PageVersionsService,
        StartTextsReader,
        { provide: SHOP_URL, useValue: config.STOREFRONT_URL },
        { provide: START_TEXTS_SOURCE, useValue: config.STOREFRONT_URL },
      ],
    };
  }
}

/** For the worker: the shop's contacts, under its emails (ADR 0062). */
@Module({})
export class SettingsJobsModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: SettingsJobsModule,
      providers: [
        SettingsStore,
        ContactDetailsService,
        StartTextsReader,
        { provide: START_TEXTS_SOURCE, useValue: config.STOREFRONT_URL },
      ],
      exports: [ContactDetailsService],
    };
  }
}
