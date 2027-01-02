import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { EMAIL_FRAME_PATH } from '@shop/contracts';
import type { EmailFrameParts } from '@shop/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { parseConfig } from '../../src/config/config.js';
import { EmailFrames } from '../../src/notifications/email-frames.service.js';
import { shopSettings } from '../../src/settings/settings.schema.js';
import { WorkerModule } from '../../src/worker/worker.module.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const PARTS: EmailFrameParts = {
  names: { uk: 'Тканини', en: 'Fabrics', ru: 'Ткани' },
  logo: { path: '/shop-files/email-logo.png?v=0a1b2c3d4e5f', width: 480, height: 96 },
  contactDetails: { phone: '+380440000000', email: 'start@example.com', hours: { uk: 'Пн–Пт' } },
};

let database: MigratedDatabase;
let storefront: Server;
let worker: TestingModule;
let shop: string;

beforeAll(async () => {
  storefront = createServer((request, response) => {
    const found = request.url === EMAIL_FRAME_PATH;
    response.writeHead(found ? 200 : 404).end(found ? JSON.stringify(PARTS) : undefined);
  });
  await new Promise<void>((resolve) => storefront.listen(0, '127.0.0.1', resolve));
  shop = `http://127.0.0.1:${String((storefront.address() as AddressInfo).port)}`;
  database = await createTestDatabase();
  const config = parseConfig({
    ...UNUSED_STORAGE,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: database.url,
    REDIS_URL: 'redis://127.0.0.1:1',
    STOREFRONT_URL: shop,
    ORDER_TOKEN_KEY: randomBytes(32).toString('base64'),
  });
  worker = await Test.createTestingModule({ imports: [WorkerModule.forRoot(config)] }).compile();
});

afterAll(async () => {
  await worker.close();
  storefront.close();
  await database.stop();
});

it('puts the storefront’s logo and the contacts saved in the admin around the worker’s emails', async () => {
  const settings = { shopName: 'Магазин', replyTo: 'help@example.com', storefrontUrl: shop };
  const frames = worker.get(EmailFrames, { strict: false });
  const first = await frames.frameFor('uk', settings);
  expect(first).toMatchObject({
    shopName: 'Тканини',
    logo: { url: `${shop}/shop-files/email-logo.png?v=0a1b2c3d4e5f` },
    contacts: { phone: '+380440000000' },
  });

  const details = { phone: '+380441234567', email: 'saved@example.com', hours: { uk: 'Щодня' } };
  await database.db.insert(shopSettings).values({ key: 'contact_details', value: { details } });
  expect((await frames.frameFor('uk', settings)).contacts).toEqual({
    phone: '+380441234567',
    email: 'saved@example.com',
    hours: 'Щодня',
  });
});
