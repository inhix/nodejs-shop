import { Inject, Injectable } from '@nestjs/common';
import { infoLineSchema } from '@shop/contracts';
import type { AdminInfoLine, InfoLine, SaveInfoLineRequest, StoreInfoLine } from '@shop/contracts';

import { ValidationProblemException } from '../http/validation.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { SettingsStore } from './settings-store.js';
import type { Setting } from './settings-store.js';
import { shopPath } from './shop-path.js';

/** The shop's public address; undefined when it is not set up. */
export const SHOP_URL = Symbol('SHOP_URL');

const INFO_LINE: Setting<InfoLine> = {
  key: 'info_line',
  schema: infoLineSchema,
  initial: { shown: false, text: null, link: null },
  what: 'line of information',
  action: 'settings.info_line_changed',
  field: 'infoLine',
};

/** The line of information above the shop's header (#735). */
@Injectable()
export class InfoLineService {
  constructor(
    @Inject(SettingsStore) private readonly store: SettingsStore,
    @Inject(SHOP_URL) private readonly shopUrl: string | undefined,
  ) {}

  async forStaff(): Promise<AdminInfoLine> {
    const { value, version } = await this.store.read(INFO_LINE);
    return { ...value, version };
  }

  async forCustomers(): Promise<StoreInfoLine> {
    const { shown, text, link } = (await this.store.read(INFO_LINE)).value;
    return { line: shown && text !== null ? { text, link } : null };
  }

  async save(
    { version: seen, shown, text, link }: SaveInfoLineRequest,
    context: AuditContext,
  ): Promise<AdminInfoLine> {
    const line: InfoLine = { shown, text, link: link === null ? null : this.page(link) };
    const { value, version } = await this.store.save(
      INFO_LINE,
      { value: line, version: seen },
      context,
    );
    return { ...value, version };
  }

  private page(typed: string): string {
    const path = shopPath(typed, this.shopUrl);
    if (path === undefined) {
      throw new ValidationProblemException([
        {
          in: 'body',
          pointer: '/link',
          code: 'not_shop_page',
          detail: 'Not the address of a page of this shop.',
        },
      ]);
    }
    return path;
  }
}
