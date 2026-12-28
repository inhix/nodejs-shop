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
import { AdminLanguagesController, StoreLanguagesController } from './languages.controller.js';
import { LanguagesService } from './languages.service.js';
import { PageVersionsService } from './page-versions.service.js';
import { AdminPagesController, StorePagesController } from './pages.controller.js';
import { SettingsStore } from './settings-store.js';
import { START_TEXTS_SOURCE, StartTextsReader } from './start-texts.reader.js';

/** What an administrator sets for the whole shop (ADR 0048): its links, languages and pages. */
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
        AdminPagesController,
        StorePagesController,
      ],
      providers: [
        SettingsStore,
        ContactLinksService,
        LanguagesService,
        ContactDetailsService,
        PageVersionsService,
        StartTextsReader,
        { provide: START_TEXTS_SOURCE, useValue: config.STOREFRONT_URL },
      ],
    };
  }
}
