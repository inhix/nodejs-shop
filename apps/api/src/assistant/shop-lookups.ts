import { Inject, Injectable } from '@nestjs/common';
import type { AdminProduct, AdminVariant, OverviewVariant, User } from '@shop/contracts';
import { ADMIN_NAMES, guideLanguage } from '@shop/staff-guide';
import type { AdminNames } from '@shop/staff-guide';
import { z } from 'zod';

import { AdminProductsService } from '../catalog/admin-products.service.js';
import { AdminAttentionService } from '../checkout/admin-attention.service.js';
import { AdminOrdersService } from '../checkout/admin-orders.service.js';
import { AdminOverviewService } from '../checkout/admin-overview.service.js';
import { formatKyivTime, formatMoney } from '../notifications/templates/format.js';
import { hasPermission } from '../users/permissions.js';
import type { Permission } from '../users/permissions.js';
import { ORDER_PAGE, THIS_ORDER } from './guide-prompt.js';
import { orderAddress, orderFacts, quantity } from './order-facts.js';
import type { AssistantLookup } from './text-assistant.js';

const PRODUCTS_SHOWN = 5;
const VARIANTS_SHOWN = 20;
const ATTENTION_SHOWN = 20;

/**
 * What the helper can look up in the shop (ADR 0038): a fixed list, only reading, each through the
 * service behind the matching admin page and with that page's permission. The answers are written
 * out by hand, so a new field of an order never reaches Claude by itself.
 */
@Injectable()
export class ShopLookups {
  constructor(
    @Inject(AdminOrdersService) private readonly orders: AdminOrdersService,
    @Inject(AdminAttentionService) private readonly attention: AdminAttentionService,
    @Inject(AdminOverviewService) private readonly overview: AdminOverviewService,
    @Inject(AdminProductsService) private readonly products: AdminProductsService,
  ) {}

  for(user: User, page: string): AssistantLookup[] {
    const lookups: (AssistantLookup & { readonly needs: Permission })[] = [
      {
        needs: 'orders:read',
        name: 'look_up_order',
        description: `Shows one order as it is now: status, payment, refunds, receipts, waybill, products, history, what is wrong with it, and which buttons its page has. \`number\` is the order's number, or "${THIS_ORDER}" for the order on the person's screen.`,
        argument: { name: 'number', schema: z.string().regex(/^(?:this|\d{1,10})$/) },
        run: (number) => this.order(number, page, user),
      },
      {
        needs: 'orders:read',
        name: 'what_needs_attention',
        description:
          'Shows what there is to do now: how many orders wait to be packed or for a waybill, and every order with a problem.',
        run: () => this.toDo(user),
      },
      {
        needs: 'catalog:read',
        name: 'find_products',
        description: `Finds products by a part of their Ukrainian name or of a SKU, with each variant's price and stock. At most ${String(PRODUCTS_SHOWN)}.`,
        argument: { name: 'search', schema: z.string().trim().min(1).max(100) },
        run: (search) => this.findProducts(search, user),
      },
      {
        needs: 'inventory:read',
        name: 'low_stock',
        description: 'Shows the products on sale that are sold out, and the fabrics running out.',
        run: () => this.lowStock(user),
      },
    ];
    return lookups.filter(({ needs }) => hasPermission(user.role, needs));
  }

  private async order(number: string, page: string, user: User): Promise<string> {
    const id = number === THIS_ORDER ? ORDER_PAGE.exec(page)?.[1] : await this.idOf(Number(number));
    if (id === undefined) return 'Такого замовлення немає.';
    return orderFacts(await this.orders.get(id), guideLanguage(user.locale));
  }

  /** The list also finds orders by phone, and digits can be one: that is not the order asked for. */
  private async idOf(number: number): Promise<string | undefined> {
    const [found] = (await this.orders.list({ q: String(number), limit: 1 })).items;
    return found?.number === number ? found.id : undefined;
  }

  private async toDo(user: User): Promise<string> {
    const [{ orders, waybills, problems }, waiting] = await Promise.all([
      this.overview.overview(user),
      this.attention.list({ limit: ATTENTION_SHOWN }),
    ]);
    return [
      `Чекають на збирання: ${String(orders.paid + orders.confirmed)} (сторінка /orders)`,
      `Збираються, накладної ще немає: ${String(waybills.none)} (сторінка /waybills)`,
      `Готові до відправлення: ${String(waybills.ready)} (сторінка /waybills)`,
      `Зайва оплата, яку ще не повернули: ${String(problems.excess_payment)}`,
      waiting.items.length === 0
        ? 'Потребують уваги: нічого'
        : 'Потребують уваги (сторінка /attention):',
      ...waiting.items.map(
        ({ kind, since, order }) =>
          `- Замовлення №${String(order.number)} (${orderAddress(order.number)}): «${namesFor(user).attention[kind]}», чекає з ${formatKyivTime(since, 'uk')}`,
      ),
      waiting.nextCursor !== null && '- є ще інші, усі на сторінці /attention',
    ]
      .filter((line) => line !== false)
      .join('\n');
  }

  private async findProducts(search: string, user: User): Promise<string> {
    const { items, nextCursor } = await this.products.list({ q: search, limit: PRODUCTS_SHOWN });
    if (items.length === 0) return 'Таких товарів не знайдено.';
    const found = await Promise.all(items.map(({ id }) => this.products.get(id)));
    return [
      ...found.map((product) => productFacts(product, namesFor(user))),
      ...(nextCursor === null ? [] : ['Є ще інші товари: уточніть пошук.']),
    ].join('\n\n');
  }

  private async lowStock(user: User): Promise<string> {
    const { stock } = await this.overview.overview(user);
    const list = (title: string, { count, items }: typeof stock.low) => [
      `${title}: ${String(count)}`,
      ...items.map(stockFacts),
      ...(count > items.length ? ['- є ще інші'] : []),
    ];
    return [
      ...list('Закінчилися', stock.soldOut),
      ...list('Тканини, яких менше ніж 3 метри', stock.low),
    ].join('\n');
  }
}

function namesFor({ locale }: User): AdminNames {
  return ADMIN_NAMES[guideLanguage(locale)];
}

function productFacts({ id, name, status, variants }: AdminProduct, names: AdminNames): string {
  return [
    `${name.uk}, сторінка: /products/${id}`,
    `Статус: «${names.productStatus[status]}»`,
    ...variants.slice(0, VARIANTS_SHOWN).map((variant) => {
      const { amount, currency } = variant.pricePerMetre ?? variant.price;
      const price = formatMoney(amount, currency, 'uk');
      const left = (steps: number) => quantity(variant.measure, steps);
      return `- ${variantName(variant)}: ${price}${variant.measure === 'length' ? ' за метр' : ''}${saleFacts(variant)}, можна продати ${left(variant.stock.available)}, у замовленнях ${left(variant.stock.reserved)}`;
    }),
    ...(variants.length > VARIANTS_SHOWN ? ['- є ще інші варіанти'] : []),
  ].join('\n');
}

const SALE_STATE = { planned: 'запланована', active: 'діє', ended: 'закінчилась' } as const;

function saleFacts({ sale }: AdminVariant): string {
  if (sale === null) return '';
  const { amount, currency } = sale.pricePerMetre ?? sale.price;
  return `, знижка ${SALE_STATE[sale.state]}: ${formatMoney(amount, currency, 'uk')} з ${sale.startsOn} до ${sale.endsOn} включно`;
}

function stockFacts(variant: OverviewVariant): string {
  const left = quantity(variant.measure, variant.available);
  return `- ${variant.productName}, ${variantName(variant)}: ${left}, сторінка: /products/${variant.productId}`;
}

function variantName({ sku, attributes }: Pick<OverviewVariant, 'sku' | 'attributes'>): string {
  const details = Object.values(attributes).join(', ');
  return details === '' ? sku : `${sku} (${details})`;
}
