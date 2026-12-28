import { Module } from '@nestjs/common';

import {
  AdminContactLinksController,
  StoreContactLinksController,
} from './contact-links.controller.js';
import { ContactLinksService } from './contact-links.service.js';
import { AdminLanguagesController, StoreLanguagesController } from './languages.controller.js';
import { LanguagesService } from './languages.service.js';
import { SettingsStore } from './settings-store.js';

/** What an administrator sets for the whole shop (ADR 0048): its links and its languages. */
@Module({
  controllers: [
    AdminContactLinksController,
    StoreContactLinksController,
    AdminLanguagesController,
    StoreLanguagesController,
  ],
  providers: [SettingsStore, ContactLinksService, LanguagesService],
})
export class SettingsModule {}
