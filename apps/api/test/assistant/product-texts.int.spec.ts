import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { productTextSchema, sessionSchema } from '@shop/contracts';
import type { Role } from '@shop/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { FAKE_TEXT_NOTE } from '../../src/dev/fake-claude-texts.js';
import { withExtras } from '../../src/dev/fake-claude-extras.js';
import { createFakeClaude } from '../../src/dev/fake-claude.js';
import { RATE_LIMITS } from '../../src/http/rate-limit/policies.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';
const URL = '/admin/assistant/product-texts';
const PRODUCT = {
  name: 'Льон',
  composition: [{ fibre: 'linen', percent: 100 }],
  colors: ['синій'],
};
const WRITE = { action: 'write', product: PRODUCT, hint: 'для суконь' };

describe('product texts (#563)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let withoutKey: NestFastifyApplication;
  let people = 0;
  /** What Claude answers instead of the stand-in, as an HTTP status. */
  let outage: number | undefined;
  const fake = withExtras(createFakeClaude());
  const claude = createServer((request, response) => {
    if (outage === undefined) void fake(request, response);
    else response.writeHead(outage).end();
  });

  beforeAll(async () => {
    database = await createTestDatabase();
    await new Promise<void>((resolve) => claude.listen(0, '127.0.0.1', resolve));
    const { port } = claude.address() as AddressInfo;
    app = await start({
      ANTHROPIC_API_KEY: 'fake',
      ANTHROPIC_API_URL: `http://127.0.0.1:${String(port)}`,
    });
    withoutKey = await start({});
  });

  afterAll(async () => {
    await app.close();
    await withoutKey.close();
    await database.stop();
    claude.closeAllConnections();
    claude.close();
  });

  async function start(env: Record<string, string>): Promise<NestFastifyApplication> {
    const started = await createApp(
      parseConfig({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        // Closed: the limit must hold without Redis too.
        REDIS_URL: 'redis://127.0.0.1:1',
        ...UNUSED_STORAGE,
        ...env,
      }),
    );
    await started.init();
    await started.getHttpAdapter().getInstance().ready();
    return started;
  }

  async function signIn(role: Role): Promise<Record<string, string>> {
    const email = `texts-${String(people++)}@example.com`;
    await database.db.insert(users).values({
      email,
      passwordHash: await hashPassword(PASSWORD),
      role,
      firstName: 'Олена',
      lastName: 'Коваль',
    });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    const { token } = sessionSchema.parse(login.json());
    return { authorization: `Bearer ${await pastSecondFactor(database.db, token)}` };
  }

  const suggest = (headers: Record<string, string>, payload: object = WRITE, to = app) =>
    to.inject({ method: 'POST', url: URL, headers, payload });

  it('writes from what the form says', async () => {
    const response = await suggest(await signIn('staff'));
    expect(response.statusCode).toBe(200);
    expect(productTextSchema.parse(response.json())).toEqual({
      description: `Льон. 100% льон. синій. для суконь.\n\n${FAKE_TEXT_NOTE}`,
    });
  });

  it('translates the name, and the description when there is one', async () => {
    const headers = await signIn('staff');
    const translate = { action: 'translate', product: PRODUCT };
    expect((await suggest(headers, translate)).json()).toEqual({ name: 'In English: Льон' });
    const both = await suggest(headers, { ...translate, description: 'Опис.\n\nЩе один.' });
    expect(both.json()).toEqual({
      name: 'In English: Льон',
      description: `In English: Опис.\n\nЩе один.\n\n${FAKE_TEXT_NOTE}`,
    });
    const russian = await suggest(headers, { ...translate, into: 'ru' });
    expect(russian.json()).toEqual({ name: 'По-русски: Льон' });
    expect((await suggest(headers, { ...translate, into: 'uk' })).statusCode).toBe(400);
  });

  it('is for those who may edit products', async () => {
    expect((await suggest({})).statusCode).toBe(401);
    expect((await suggest(await signIn('customer'))).statusCode).toBe(403);
  });

  it('refuses what the form could not have sent', async () => {
    const headers = await signIn('staff');
    for (const payload of [
      { action: 'improve', product: PRODUCT },
      { ...WRITE, product: { ...PRODUCT, name: ' ' } },
      { ...WRITE, product: { ...PRODUCT, composition: [{ fibre: 'linen', percent: 40 }] } },
      { ...WRITE, product: { ...PRODUCT, customer: 'Олена' } },
    ]) {
      expect((await suggest(headers, payload)).statusCode).toBe(400);
    }
  });

  it('says so when Claude is down or not set up', async () => {
    const headers = await signIn('staff');
    outage = 401;
    const down = await suggest(headers);
    outage = undefined;
    expect(down.statusCode).toBe(503);
    expect(down.json()).toMatchObject({ code: 'assistant_unavailable' });
    const off = await suggest(headers, WRITE, withoutKey);
    expect(off.statusCode).toBe(503);
    expect(off.json()).toMatchObject({ code: 'assistant_not_configured' });
  });

  it('has a limit of its own, apart from the questions', async () => {
    const headers = await signIn('staff');
    for (let n = 0; n < RATE_LIMITS.productTextsPerUser.limit; n++) {
      expect((await suggest(headers)).statusCode).toBe(200);
    }
    expect((await suggest(headers)).statusCode).toBe(429);
    const question = await app.inject({
      method: 'POST',
      url: '/admin/assistant/questions',
      headers,
      payload: { page: '/products', messages: [{ role: 'user', text: 'Як додати товар?' }] },
    });
    expect(question.statusCode).toBe(200);
  });
});
