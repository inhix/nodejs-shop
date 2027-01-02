import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { sessionSchema, uploadedReviewPhotoSchema } from '@shop/contracts';
import type { LineKind, OrderStatus, Role } from '@shop/contracts';
import { asc, eq } from 'drizzle-orm';
import sharp from 'sharp';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { reviewPhotosChanged, reviewPhotosSent } from '../../src/feedback/feedback.events.js';
import { productReviews, reviewPhotos } from '../../src/feedback/feedback.schema.js';
import {
  RedrawReviewPhotosJob,
  SettleReviewPhotosJob,
} from '../../src/feedback/review-photos.job.js';
import { orderItems, orders } from '../../src/orders/orders.schema.js';
import { envelopeOf, outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { hashSecretToken, newSecretToken } from '../../src/platform/secret-token.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { WorkerModule } from '../../src/worker/worker.module.js';
import { reachablePositions } from './order-states.js';
import { createTestDatabase } from './postgres.js';
import type { MigratedDatabase } from './postgres.js';
import { pastSecondFactor } from './second-factor.js';
import { startStorage } from './storage.js';
import type { TestStorage } from './storage.js';

const PASSWORD = 'correct horse battery staple';

export interface TestAccount {
  readonly id: string;
  readonly email: string;
  readonly token: string;
}

export interface TestProduct {
  readonly id: string;
  readonly slug: string;
  readonly variantId: string;
}

interface NewTestOrder {
  readonly status?: OrderStatus;
  readonly kind?: LineKind;
  readonly userId?: string;
  readonly email?: string;
}

/** A shop with an API, a worker, storage, products, accounts and orders, for the review tests. */
export class ReviewShop {
  private passwordHash = '';
  private categoryId = '';
  private lastIp = 0;

  private constructor(
    readonly database: MigratedDatabase,
    readonly storage: TestStorage,
    readonly app: NestFastifyApplication,
    readonly worker: TestingModule,
  ) {}

  static async open(): Promise<ReviewShop> {
    const [database, storage] = await Promise.all([createTestDatabase(), startStorage()]);
    const config = parseConfig({
      ...storage.settings,
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: database.url,
      REDIS_URL: 'redis://127.0.0.1:1',
    });
    const app = await createApp(config);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const worker = await Test.createTestingModule({
      imports: [WorkerModule.forRoot(config)],
    }).compile();
    const shop = new ReviewShop(database, storage, app, worker);
    shop.passwordHash = await hashPassword(PASSWORD);
    const [category] = await database.db
      .insert(categories)
      .values({ slug: 'fabric', name: { uk: 'Тканини' } })
      .returning({ id: categories.id });
    shop.categoryId = category?.id ?? '';
    return shop;
  }

  async close(): Promise<void> {
    await this.worker.close();
    await this.app.close();
    await this.storage.stop();
    await this.database.stop();
  }

  get db() {
    return this.database.db;
  }

  /** A new address for every request, so that the limits per IP stay out of the way. */
  nextIp(): string {
    this.lastIp += 1;
    return `198.51.${String(Math.floor(this.lastIp / 250))}.${String((this.lastIp % 250) + 1)}`;
  }

  call(
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    options: {
      readonly token?: string;
      readonly body?: object;
      readonly ip?: string;
      readonly headers?: Record<string, string>;
    } = {},
  ) {
    return this.app.inject({
      method,
      url,
      remoteAddress: options.ip ?? this.nextIp(),
      headers: {
        ...options.headers,
        ...(options.token !== undefined && { authorization: `Bearer ${options.token}` }),
      },
      ...(options.body !== undefined && { payload: options.body }),
    });
  }

  async account(
    options: { readonly role?: Role; readonly verified?: boolean; readonly email?: string } = {},
  ): Promise<TestAccount> {
    const { role = 'customer', verified = true } = options;
    const email = options.email ?? `${role}-${randomUUID()}@example.com`;
    const [user] = await this.db
      .insert(users)
      .values({
        email,
        passwordHash: this.passwordHash,
        firstName: 'Олена',
        lastName: 'Коваль',
        role,
        emailVerifiedAt: verified ? new Date() : null,
      })
      .returning({ id: users.id });
    if (user === undefined) throw new Error('No user inserted');
    const signedIn = await this.call('POST', '/auth/login', {
      body: { email, password: PASSWORD },
    });
    const { token } = sessionSchema.parse(signedIn.json());
    return { id: user.id, email, token: await pastSecondFactor(this.db, token) };
  }

  async product(status: 'active' | 'draft' = 'active'): Promise<TestProduct> {
    const slug = `linen-${randomUUID()}`;
    const [product] = await this.db
      .insert(products)
      .values({ categoryId: this.categoryId, slug, name: { uk: 'Льон' }, status })
      .returning({ id: products.id });
    const [variant] = await this.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: slug, priceAmount: 9_000 })
      .returning({ id: productVariants.id });
    return { id: product?.id ?? '', slug, variantId: variant?.id ?? '' };
  }

  /** An order of this product; a guest's comes with its token. */
  async order(
    product: TestProduct,
    { status = 'delivered', kind = 'product', userId, email }: NewTestOrder = {},
  ): Promise<{ id: string; token: string }> {
    const way = reachablePositions().get(`card:${status}`);
    if (way === undefined) throw new Error(`No card order can be ${status}`);
    const token = newSecretToken();
    const [order] = await this.db
      .insert(orders)
      .values({
        ...way.start,
        userId: userId ?? null,
        paymentDueAt: new Date(),
        customerEmail: email ?? 'guest@example.com',
        customerPhone: '+380501234567',
        customerLastName: 'Коваль',
        customerFirstName: 'Олена',
        subtotalAmount: 9_000,
        totalAmount: 9_000,
        accessTokenHash: userId === undefined ? hashSecretToken(token) : null,
      })
      .returning({ id: orders.id });
    const id = order?.id ?? '';
    await this.db.insert(orderItems).values({
      orderId: id,
      variantId: product.variantId,
      productName: { uk: 'Льон' },
      sku: 'SKU',
      variantAttributes: {},
      unitPriceAmount: 9_000,
      quantity: 1,
      lineTotalAmount: 9_000,
      kind,
    });
    for (const step of way.steps) {
      await this.db.update(orders).set({ status: step.status }).where(eq(orders.id, id));
    }
    return { id, token };
  }

  review(
    product: TestProduct,
    change: object = {},
    options: { readonly token?: string; readonly ip?: string } = {},
  ) {
    return this.call('POST', `/store/products/${product.slug}/reviews`, {
      ...options,
      body: {
        rating: 5,
        text: 'Гарний льон, м’який після прання.',
        name: 'Олена',
        locale: 'uk',
        ...change,
      },
    });
  }

  reviewsOf(product: TestProduct) {
    return this.db
      .select()
      .from(productReviews)
      .where(eq(productReviews.productId, product.id))
      .orderBy(asc(productReviews.id));
  }

  photosOf(reviewId: string) {
    return this.db
      .select()
      .from(reviewPhotos)
      .where(eq(reviewPhotos.reviewId, reviewId))
      .orderBy(asc(reviewPhotos.sortOrder));
  }

  jpeg(): Promise<Buffer> {
    return sharp({ create: { width: 600, height: 300, channels: 3, background: '#a33' } })
      .withExifMerge({ IFD0: { Artist: 'Secret Person' } })
      .jpeg()
      .toBuffer();
  }

  sendPhoto(file: Buffer, type = 'image/jpeg', ip = this.nextIp()) {
    return this.app.inject({
      method: 'POST',
      url: '/store/review-photos',
      remoteAddress: ip,
      headers: { 'content-type': type },
      payload: file,
    });
  }

  /** A photo sent by a browser; its key. */
  async photo(): Promise<string> {
    const answer = await this.sendPhoto(await this.jpeg());
    return uploadedReviewPhotoSchema.parse(answer.json()).key;
  }

  /** What the worker does with the reviews' events; each of them is used up. */
  async runPhotoJobs(): Promise<void> {
    const redraw = this.worker.get(RedrawReviewPhotosJob);
    const settle = this.worker.get(SettleReviewPhotosJob);
    const events = await this.db.select().from(outboxEvents).orderBy(asc(outboxEvents.id));
    for (const event of events) {
      if (event.eventType === reviewPhotosSent.type) {
        await redraw.handle(redraw.schema.parse(envelopeOf(event)));
      } else if (event.eventType === reviewPhotosChanged.type) {
        await settle.handle(settle.schema.parse(envelopeOf(event)));
      } else continue;
      await this.db.delete(outboxEvents).where(eq(outboxEvents.id, event.id));
    }
  }

  /** Whether anybody on the internet can open the file. */
  async isPublic(key: string): Promise<boolean> {
    return (await fetch(`${this.storage.settings.ASSETS_BASE_URL}/${key}`)).status === 200;
  }
}
