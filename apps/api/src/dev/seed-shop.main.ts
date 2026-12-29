/**
 * `pnpm seed:shop` (docs/runbooks/test-shop.md, #781): fills an empty test shop with made-up
 * products, for development only. Never imported by the app.
 */
import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module.js';
import { AdminCategoriesService } from '../catalog/admin-categories.service.js';
import { AdminImagesService } from '../catalog/admin-images.service.js';
import { AdminProductsService } from '../catalog/admin-products.service.js';
import { shopDay } from '../catalog/sale-price.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { ShippingService } from '../shipping/shipping.service.js';
import { AdminDiscountCodesService } from '../checkout/admin-discount-codes.service.js';
import { DiscountsService } from '../checkout/discounts.service.js';
import { parseConfig } from '../config/config.js';
import { describeError } from '../logging/error-serializer.js';
import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { OBJECT_STORAGE } from '../platform/storage/object-storage.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { ContactDetailsService } from '../settings/contact-details.service.js';
import { ContactLinksService } from '../settings/contact-links.service.js';
import { InfoLineService } from '../settings/info-line.service.js';
import { seedOptions, USAGE } from './seed-shop.js';
import { fillPeopleAndOrders, fillSettings } from './test-shop/fill-people.js';
import { fillShop, SeedRefusedError } from './test-shop/fill-shop.js';
import { makeOrders } from './test-shop/make-orders.js';
import { makeShop } from './test-shop/make-shop.js';
import { CUSTOMERS, STAFF_MEMBER } from './test-shop/shop-texts.js';

const out = (line: string) => process.stdout.write(`${line}\n`);
const fail = (line: string) => {
  process.stderr.write(`${line}\n`);
  process.exitCode = 1;
};

async function main(): Promise<void> {
  const options = seedOptions(process.argv.slice(2));
  if (options === null) {
    fail(USAGE);
    return;
  }
  // Before the config is read: a production one that is not complete would only confuse.
  if (process.env.NODE_ENV === 'production') {
    fail('Not in production: these products are made up.');
    return;
  }
  const config = parseConfig(process.env);
  const { products: count, photos, orders } = options;
  const { hostname, pathname } = new URL(config.DATABASE_URL);
  out(
    `Filling the database "${pathname.slice(1)}" on ${hostname}: ${String(count)} products${photos ? ` with photos in "${config.S3_BUCKET}"` : ''}.`,
  );
  const app = await NestFactory.createApplicationContext(
    AppModule.forRoot(config),
    // Nest types these options as a class, so a plain object literal trips this rule.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- plain options object
    { logger: ['error', 'warn'], abortOnError: false },
  );
  try {
    const db = app.get<Database>(DRIZZLE, { strict: false });
    const shop = makeShop({ count, today: shopDay() });
    const variantIds = await fillShop(
      shop,
      {
        categories: app.get(AdminCategoriesService, { strict: false }),
        products: app.get(AdminProductsService, { strict: false }),
        ...(photos && {
          photos: {
            images: app.get(AdminImagesService, { strict: false }),
            storage: app.get<ObjectStorage>(OBJECT_STORAGE, { strict: false }),
          },
        }),
      },
      (done) => {
        if (done % 100 === 0 || done === count) out(`${String(done)} of ${String(count)}`);
      },
    );
    await fillSettings({
      infoLine: app.get(InfoLineService, { strict: false }),
      contactLinks: app.get(ContactLinksService, { strict: false }),
      contactDetails: app.get(ContactDetailsService, { strict: false }),
    });
    out(`Done: ${String(shop.categories.length)} categories, ${String(count)} products.`);
    if (!orders) return;
    const now = new Date();
    const made = await fillPeopleAndOrders(
      makeOrders(shop, now),
      {
        db,
        codes: app.get(AdminDiscountCodesService, { strict: false }),
        catalog: app.get(CatalogService, { strict: false }),
        inventory: app.get(InventoryService, { strict: false }),
        shipping: app.get(ShippingService, { strict: false }),
        discounts: app.get(DiscountsService, { strict: false }),
      },
      { variantIds, now },
    );
    out(`Also ${String(made.orders)} orders, discount codes and users.`);
    out(`Customer: ${CUSTOMERS[0]?.email ?? ''}, staff: ${STAFF_MEMBER.email}`);
    out(`Password of every made-up user, shown only now: ${made.password}`);
  } finally {
    await app.close();
  }
}

await main().catch((error: unknown) => {
  // A failed query's own error would print the values it was sent.
  fail(error instanceof SeedRefusedError ? error.message : `Failed: ${describeError(error)}`);
});
