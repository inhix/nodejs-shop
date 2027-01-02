import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import type { OpeningHours } from '@shop/contracts';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseConfig } from '../src/config/config.js';
import { createFakeTelegram } from '../src/dev/fake-telegram.js';
import { EMAIL_SENDER } from '../src/notifications/email-sender.js';
import type { EmailMessage } from '../src/notifications/email-sender.js';
import { emailMessages } from '../src/notifications/notifications.schema.js';
import { staffMessenger } from '../src/notifications/notifications.module.js';
import { envelopeOf, outboxEvents } from '../src/platform/outbox/outbox.schema.js';
import type { JobHandler } from '../src/platform/queue/job-handler.js';
import { OpeningHoursService } from '../src/settings/opening-hours.service.js';
import { shopSettings } from '../src/settings/settings.schema.js';
import { SupportAlertsService } from '../src/support/support-alerts.service.js';
import { SupportMessagesService } from '../src/support/support-messages.service.js';
import { supportRequestReceived, supportRequestsWaiting } from '../src/support/support.events.js';
import { supportMessages, supportRequests } from '../src/support/support.schema.js';
import { JOB_HANDLERS, WorkerModule } from '../src/worker/worker.module.js';
import { UNUSED_STORAGE } from './support/config.js';
import { createTestDatabase } from './support/postgres.js';
import type { MigratedDatabase } from './support/postgres.js';

const MINUTE_MS = 60 * 1000;
const CHAT = -1001234567890;
const MESSAGE = {
  name: 'Олена Коваль',
  email: 'olena@example.com',
  message: 'Чи є цей льон у синьому кольорі?',
  orderNumber: 100_123,
  locale: 'uk' as const,
};
// Wednesday, 10:00 to 18:00 in Kyiv, which is two hours ahead in winter.
const DAY = { opens: '10:00', closes: '18:00' };
const WEEK: OpeningHours['week'] = {
  mon: DAY,
  tue: DAY,
  wed: DAY,
  thu: DAY,
  fri: DAY,
  sat: null,
  sun: null,
};
const inKyiv = (time: string) => new Date(`2027-01-13T${time}:00+02:00`);

describe('alerts about requests to staff (#820; the worker wiring, real Postgres)', () => {
  let database: MigratedDatabase;
  let worker: TestingModule;
  let telegram: Server;
  const fake = createFakeTelegram({ chatId: CHAT });
  const emails: EmailMessage[] = [];

  const settings = (telegramUrl: string, url = database.url) => ({
    ...UNUSED_STORAGE,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: url,
    REDIS_URL: 'redis://127.0.0.1:1',
    EMAIL_SENDER: 'mailpit',
    MAILPIT_URL: 'http://127.0.0.1:1',
    EMAIL_FROM: 'no-reply@shop.example',
    SUPPORT_EMAIL: 'help@shop.example',
    STOREFRONT_URL: 'https://shop.example',
    ADMIN_URL: 'https://admin.shop.example/',
    TELEGRAM_API_URL: telegramUrl,
    TELEGRAM_BOT_TOKEN: '1:fake',
    TELEGRAM_STAFF_CHAT_ID: String(CHAT),
  });

  beforeAll(async () => {
    database = await createTestDatabase();
    telegram = createServer((request, response) => void fake.handler(request, response));
    await new Promise<void>((resolve) => telegram.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${String((telegram.address() as AddressInfo).port)}`;
    worker = await Test.createTestingModule({
      imports: [WorkerModule.forRoot(parseConfig(settings(url)))],
    })
      .overrideProvider(EMAIL_SENDER)
      .useValue({
        send: (message: EmailMessage) => {
          emails.push(message);
          return Promise.resolve({ messageId: randomUUID() });
        },
      })
      .compile();
  });

  afterAll(async () => {
    await worker.close();
    telegram.close();
    await database.stop();
  });

  beforeEach(async () => {
    await database.db.delete(supportMessages);
    await database.db.delete(shopSettings);
    await database.db.delete(emailMessages);
    await database.db.delete(outboxEvents);
    fake.messages.length = 0;
    fake.calls.length = 0;
    emails.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A message from the contact form; its request's ID. */
  async function receive(since?: Date): Promise<string> {
    const before = new Set((await requests()).map(({ id }) => id));
    await worker.get(SupportMessagesService).receive(MESSAGE);
    const id = (await requests()).map((request) => request.id).find((one) => !before.has(one));
    if (id === undefined) throw new Error('No request was stored');
    if (since !== undefined) {
      await database.db
        .update(supportRequests)
        .set({ createdAt: since, updatedAt: since })
        .where(eq(supportRequests.id, id));
    }
    return id;
  }
  const requests = () =>
    database.db.select().from(supportRequests).orderBy(asc(supportRequests.id));
  const take = (id: string) =>
    database.db
      .update(supportRequests)
      .set({ status: 'done', doneAt: sql`now()` })
      .where(eq(supportRequests.id, id));
  const open = (week: OpeningHours['week'], daysOff: OpeningHours['daysOff'] = []) =>
    worker
      .get(OpeningHoursService)
      .save({ version: 1, hours: { week, daysOff } }, { actorId: null, requestId: 'test' });
  const remind = (at: Date) => worker.get(SupportAlertsService).remind(at);

  /** Runs every job that consumes the events of these types, as the relay would. */
  async function runJobs(...types: string[]): Promise<void> {
    const handlers = worker.get<JobHandler[]>(JOB_HANDLERS);
    const events = await database.db
      .select()
      .from(outboxEvents)
      .where(inArray(outboxEvents.eventType, types));
    for (const event of events.map(envelopeOf)) {
      for (const job of handlers.filter(({ consumes }) => consumes?.type === event.type)) {
        await job.handle(job.schema.parse(event), { jobId: '', attempt: 1 });
      }
    }
  }

  it('tells the group at once, with a button and nothing about the customer', async () => {
    const id = await receive();

    await runJobs(supportRequestReceived.type);

    expect(fake.messages).toEqual([
      {
        chat_id: CHAT,
        text: 'Нове повідомлення з сайту.\nЗамовлення №100123 (номер вписав покупець)',
        disable_notification: false,
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: 'Відкрити в адмін-панелі',
                url: `https://admin.shop.example/requests/${id}`,
              },
            ],
          ],
        },
      },
    ]);
    const all = JSON.stringify(fake.messages);
    for (const secret of ['Олена', 'olena@example.com', 'льон']) expect(all).not.toContain(secret);
  });

  it('says nothing about a request somebody has answered meanwhile', async () => {
    await take(await receive());
    await runJobs(supportRequestReceived.type);
    expect(fake.calls).toEqual([]);
  });

  it('arrives without a sound while the shop is closed', async () => {
    await open({ ...WEEK, mon: null, tue: null, wed: null, thu: null, fri: null });
    await receive();
    await runJobs(supportRequestReceived.type);
    expect(fake.messages.map(({ disable_notification: silent }) => silent)).toEqual([true]);
  });

  it('reminds once, ten minutes after nobody took it, in the group and by email', async () => {
    await open(WEEK);
    const id = await receive(inKyiv('12:00'));

    expect(await remind(inKyiv('12:09'))).toBe(0);
    expect(await remind(inKyiv('12:10'))).toBe(1);
    expect(await remind(inKyiv('12:11'))).toBe(0);
    await runJobs(supportRequestsWaiting.type);

    expect(fake.messages.map(({ text }) => text)).toEqual([
      'Ніхто ще не взяв повідомлення з сайту.\nЗамовлення №100123 (номер вписав покупець)',
    ]);
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({
      to: 'help@shop.example',
      subject: '[Магазин] Покупці чекають на відповідь',
    });
    expect(emails[0]?.text).toContain(`https://admin.shop.example/requests/${id}`);
    expect(emails[0]?.text).not.toContain('Олена');
  });

  it('waits for the morning, then reminds of all at once', async () => {
    await open(WEEK);
    await receive(new Date('2027-01-12T22:00:00+02:00'));
    await receive(new Date('2027-01-13T07:00:00+02:00'));

    for (const time of ['03:00', '09:59', '10:09', '18:00', '23:00']) {
      expect(await remind(inKyiv(time))).toBe(0);
    }
    expect(await remind(inKyiv('10:10'))).toBe(2);
    await runJobs(supportRequestsWaiting.type);

    expect(fake.messages.map(({ text }) => text)).toEqual(['Звернень, які ще ніхто не взяв: 2.']);
    expect(fake.messages[0]?.reply_markup?.inline_keyboard[0]?.[0]?.url).toBe(
      'https://admin.shop.example/requests',
    );
    expect(emails).toHaveLength(1);
  });

  it('does not remind on a day off, and does at any time without opening hours', async () => {
    await open(WEEK, [{ from: '2027-01-13', to: '2027-01-13' }]);
    await receive(inKyiv('12:00'));
    expect(await remind(inKyiv('12:30'))).toBe(0);

    await database.db.delete(shopSettings);
    expect(await remind(inKyiv('23:30'))).toBe(1);
  });

  it('reminds of nothing that was answered before the job ran', async () => {
    const id = await receive(new Date(Date.now() - 11 * MINUTE_MS));
    expect(await remind(new Date())).toBe(1);
    await take(id);
    await runJobs(supportRequestsWaiting.type);
    expect(fake.calls).toEqual([]);
    expect(emails).toEqual([]);
  });

  it('emails the reminder also when Telegram refuses the alert for good', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockReturnValue();
    await receive(new Date(Date.now() - 11 * MINUTE_MS));
    await remind(new Date());
    fake.refusals.push({ status: 403, description: 'Forbidden: bot was kicked' });

    await runJobs(supportRequestsWaiting.type);

    expect(emails).toHaveLength(1);
    expect(error.mock.calls).toEqual([
      [
        { reason: 'Telegram answered 403: Forbidden: bot was kicked', requests: 1 },
        'Alert to the staff group refused',
      ],
    ]);
  });

  it('leaves an alert to the queue’s next try when Telegram is down', async () => {
    await receive();
    fake.refusals.push({ status: 502, description: 'Bad Gateway' });
    await expect(runJobs(supportRequestReceived.type)).rejects.toThrow('502');
    await runJobs(supportRequestReceived.type);
    expect(fake.messages).toHaveLength(1);
  });

  it('is off without the settings, and says so when only the group is missing', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue();
    const config = (change: object) =>
      parseConfig({ ...settings('http://127.0.0.1:1'), ...change });

    expect(
      staffMessenger(config({ TELEGRAM_BOT_TOKEN: '', TELEGRAM_STAFF_CHAT_ID: '' })),
    ).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    expect(staffMessenger(config({ TELEGRAM_STAFF_CHAT_ID: '' }))).toBeUndefined();
    expect(warn.mock.calls).toEqual([
      ['Telegram alerts are off: TELEGRAM_STAFF_CHAT_ID is not set'],
    ]);
    expect(staffMessenger(config({}))).toBeDefined();
  });
});
