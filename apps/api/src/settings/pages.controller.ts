import { Controller, Get, HttpCode, HttpStatus, Inject, Post, Put } from '@nestjs/common';
import {
  adminHomePageSchema,
  adminTextPageSchema,
  DEFAULT_LOCALE,
  editedPageParamsSchema,
  LOCALES,
  pageVersionDetailSchema,
  pageVersionListSchema,
  pageVersionParamsSchema,
  restoredPageSchema,
  restorePageRequestSchema,
  saveHomePageRequestSchema,
  saveTextPageRequestSchema,
  storeHomePageSchema,
  storeLocaleQuerySchema,
  storeTextPageSchema,
  textPageParamsSchema,
} from '@shop/contracts';
import type {
  AdminHomePage,
  AdminTextPage,
  EditedPageParams,
  HomeContent,
  Locale,
  PageContent,
  PageVersionDetail,
  PageVersionList,
  PageVersionParams,
  RestoredPage,
  RestorePageRequest,
  SaveHomePageRequest,
  SaveTextPageRequest,
  StoreHomePage,
  StoreLocaleQuery,
  StoreTextPage,
  TextPageParams,
  User,
} from '@shop/contracts';

import { CurrentUser, Public, RequestId, RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody, ValidParams, ValidQuery } from '../http/validation.js';
import { HOME_PAGE, PageVersionsService, textPage } from './page-versions.service.js';
import type { CurrentPage } from './page-versions.service.js';

/** The front page and the footer's pages as administrators edit them (#734), with `settings:write`. */
@Controller('admin')
export class AdminPagesController {
  constructor(@Inject(PageVersionsService) private readonly pages: PageVersionsService) {}

  @Get('home-page')
  @RequirePermission('settings:write')
  @ResponseSchema(adminHomePageSchema)
  async home(): Promise<AdminHomePage> {
    return forStaff(await this.pages.current(HOME_PAGE));
  }

  @Put('home-page')
  @RequirePermission('settings:write')
  @ResponseSchema(adminHomePageSchema)
  async saveHome(
    @ValidBody(saveHomePageRequestSchema)
    { version, checked, ...content }: SaveHomePageRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminHomePage> {
    const context = { actorId: user.id, requestId };
    return forStaff(await this.pages.save(HOME_PAGE, { content, version, checked }, context));
  }

  @Get('pages/:page')
  @RequirePermission('settings:write')
  @ResponseSchema(adminTextPageSchema)
  async page(@ValidParams(textPageParamsSchema) { page }: TextPageParams): Promise<AdminTextPage> {
    return forStaff(await this.pages.current(textPage(page)));
  }

  @Put('pages/:page')
  @RequirePermission('settings:write')
  @ResponseSchema(adminTextPageSchema)
  async savePage(
    @ValidParams(textPageParamsSchema) { page }: TextPageParams,
    @ValidBody(saveTextPageRequestSchema)
    { version, checked, ...content }: SaveTextPageRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<AdminTextPage> {
    const context = { actorId: user.id, requestId };
    return forStaff(await this.pages.save(textPage(page), { content, version, checked }, context));
  }

  @Get('page-versions/:page')
  @RequirePermission('settings:write')
  @ResponseSchema(pageVersionListSchema)
  versions(
    @ValidParams(editedPageParamsSchema) { page }: EditedPageParams,
  ): Promise<PageVersionList> {
    return this.pages.list(page);
  }

  @Get('page-versions/:page/:version')
  @RequirePermission('settings:write')
  @ResponseSchema(pageVersionDetailSchema)
  version(
    @ValidParams(pageVersionParamsSchema) { page, version }: PageVersionParams,
  ): Promise<PageVersionDetail> {
    return this.pages.one(page, version);
  }

  @Post('page-versions/:page/restore')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('settings:write')
  @ResponseSchema(restoredPageSchema)
  async restore(
    @ValidParams(editedPageParamsSchema) { page }: EditedPageParams,
    @ValidBody(restorePageRequestSchema) body: RestorePageRequest,
    @CurrentUser() user: User,
    @RequestId() requestId: string,
  ): Promise<RestoredPage> {
    const version = await this.pages.restore(page, body, { actorId: user.id, requestId });
    return { version };
  }
}

/** The same as customers see it; `null` where the storefront's start texts still count. */
@Controller('store')
@Public()
export class StorePagesController {
  constructor(@Inject(PageVersionsService) private readonly pages: PageVersionsService) {}

  @Get('home-page')
  @ResponseSchema(storeHomePageSchema)
  async home(
    @ValidQuery(storeLocaleQuerySchema) { locale }: StoreLocaleQuery,
  ): Promise<StoreHomePage> {
    const saved = await this.pages.saved(HOME_PAGE);
    if (saved === undefined) return { page: null };
    const { texts, printing } = saved.content;
    const language = shownLanguage(texts, locale);
    const text = texts[language] ?? texts[DEFAULT_LOCALE];
    return { page: { language, languages: languagesOf(texts), text, printing } };
  }

  @Get('pages/:page')
  @ResponseSchema(storeTextPageSchema)
  async page(
    @ValidParams(textPageParamsSchema) { page }: TextPageParams,
    @ValidQuery(storeLocaleQuerySchema) { locale }: StoreLocaleQuery,
  ): Promise<StoreTextPage> {
    const saved = await this.pages.saved(textPage(page));
    if (saved === undefined) return { page: null };
    const { texts } = saved.content;
    const language = shownLanguage(texts, locale);
    const text = texts[language] ?? texts[DEFAULT_LOCALE];
    return { page: { language, languages: languagesOf(texts), text } };
  }
}

function forStaff<C extends HomeContent | PageContent>(current: CurrentPage<C>) {
  const { content, outdated, version, savedAt } = current;
  return {
    ...content,
    outdated: [...outdated],
    version,
    savedAt: savedAt?.toISOString() ?? null,
  };
}

type Texts = (HomeContent | PageContent)['texts'];

function shownLanguage(texts: Texts, asked: Locale): Locale {
  return texts[asked] === undefined ? DEFAULT_LOCALE : asked;
}

function languagesOf(texts: Texts): Locale[] {
  return LOCALES.filter((locale) => texts[locale] !== undefined);
}
