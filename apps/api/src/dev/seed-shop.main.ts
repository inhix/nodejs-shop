/**
 * `pnpm seed:shop` (docs/runbooks/test-shop.md, #781): fills an empty test shop with made-up
 * products, for development only. Never imported by the app.
 */
import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module.js';
import { AdminCategoriesService } from '../catalog/admin-categories.service.js';
import { AdminProductsService } from '../catalog/admin-products.service.js';
import { shopDay } from '../catalog/sale-price.js';
import { parseConfig } from '../config/config.js';
import { describeError } from '../logging/error-serializer.js';
import { productCount, USAGE } from './seed-shop.js';
import { fillShop, ShopNotEmptyError } from './test-shop/fill-shop.js';
import { makeShop } from './test-shop/make-shop.js';

const out = (line: string) => process.stdout.write(`${line}\n`);
const fail = (line: string) => {
  process.stderr.write(`${line}\n`);
  process.exitCode = 1;
};

async function main(): Promise<void> {
  const count = productCount(process.argv.slice(2));
  if (count === null) {
    fail(USAGE);
    return;
  }
  // Before the config is read: a production one that is not complete would only confuse.
  if (process.env.NODE_ENV === 'production') {
    fail('Not in production: these products are made up.');
    return;
  }
  const config = parseConfig(process.env);
  const { hostname, pathname } = new URL(config.DATABASE_URL);
  out(`Filling the database "${pathname.slice(1)}" on ${hostname}: ${String(count)} products.`);
  const app = await NestFactory.createApplicationContext(
    AppModule.forRoot(config),
    // Nest types these options as a class, so a plain object literal trips this rule.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- plain options object
    { logger: ['error', 'warn'], abortOnError: false },
  );
  try {
    const shop = makeShop({ count, today: shopDay() });
    await fillShop(
      shop,
      {
        categories: app.get(AdminCategoriesService, { strict: false }),
        products: app.get(AdminProductsService, { strict: false }),
      },
      (done) => {
        if (done % 100 === 0 || done === count) out(`${String(done)} of ${String(count)}`);
      },
    );
    out(`Done: ${String(shop.categories.length)} categories, ${String(count)} products.`);
  } finally {
    await app.close();
  }
}

await main().catch((error: unknown) => {
  // A failed query's own error would print the values it was sent.
  fail(error instanceof ShopNotEmptyError ? error.message : `Failed: ${describeError(error)}`);
});
