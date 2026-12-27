import { Module } from '@nestjs/common';

import {
  AdminContactLinksController,
  StoreContactLinksController,
} from './contact-links.controller.js';
import { ContactLinksService } from './contact-links.service.js';

/** What an administrator sets for the whole shop (ADR 0048): the social media and messenger links. */
@Module({
  controllers: [AdminContactLinksController, StoreContactLinksController],
  providers: [ContactLinksService],
})
export class SettingsModule {}
