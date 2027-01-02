import { randomUUID } from 'node:crypto';

import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import type { OrderStatus } from '@shop/contracts';
import { eq, like, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { EmailFrames } from '../../src/notifications/email-frames.service.js';
import { EMAIL_SENDER, EmailSendError } from '../../src/notifications/email-sender.js';
import type { EmailMessage, EmailSender } from '../../src/notifications/email-sender.js';
import {
  EmailInProgressError,
  EmailService,
  LATE_AFTER_MS,
} from '../../src/notifications/email.service.js';
import {
  EMAIL_JOBS,
  LateEmailsJob,
  STOP_AFTER_FAILURES,
} from '../../src/notifications/late-emails.job.js';
import { emailMessages } from '../../src/notifications/notifications.schema.js';
import { ORDER_STATUS_EVENTS, orderPlaced } from '../../src/orders/orders.events.js';
import { orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import type { JobHandler } from '../../src/platform/queue/job-handler.js';
import { jobFailed } from '../../src/platform/queue/queue.events.js';
import { TokenSealer } from '../../src/platform/sealed-token.js';
import { newSecretToken } from '../../src/platform/secret-token.js';
import { PasswordResetService } from '../../src/users/password-reset.service.js';
import {
  userPasswordResetRequested,
  userSecondFactorLimitReached,
  userStaffPasswordGuessed,
  userVerificationRequested,
} from '../../src/users/users.events.js';
import { users } from '../../src/users/users.schema.js';
import { WorkerModule } from '../../src/worker/worker.module.js';
import { TEST_FRAMES } from '../support/email-frame.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const ORDER_TOKEN_KEY = Buffer.alloc(32, 7).toString('base64');
const DOWN = new EmailSendError('paused', { code: 'SendingPausedException', retryable: true });

class FakeSender implements EmailSender {
  readonly sent: EmailMessage[] = [];
  attempts = 0;
  /** What to throw for a message, if anything. */
  failure: (message: EmailMessage) => EmailSendError | undefined = () => undefined;

  send(message: EmailMessage): Promise<{ messageId: string }> {
    this.attempts += 1;
    const failure = this.failure(message);
    if (failure !== undefined) return Promise.reject(failure);
    this.sent.push(message);
    return Promise.resolve({ messageId: randomUUID() });
  }
}

describe('emails SES did not take (#476 U2; the worker wiring, real Postgres, fake sender)', () => {
  let database: MigratedDatabase;
  let app: TestingModule;
  const sender = new FakeSender();

  beforeAll(async () => {
    database = await createTestDatabase();
    const config = parseConfig({
      ...UNUSED_STORAGE,
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: database.url,
      REDIS_URL: 'redis://127.0.0.1:1',
      EMAIL_SENDER: 'mailpit',
      MAILPIT_URL: 'http://127.0.0.1:1',
      EMAIL_FROM: 'no-reply@shop.example.ua',
      SUPPORT_EMAIL: 'help@shop.example.ua',
      STOREFRONT_URL: 'https://shop.example.ua',
      STAFF_ALERT_EMAIL: 'staff@shop.example.ua',
      ORDER_TOKEN_KEY,
    });
    app = await Test.createTestingModule({ imports: [WorkerModule.forRoot(config)] })
      .overrideProvider(EmailFrames)
      .useValue(TEST_FRAMES)
      .overrideProvider(EMAIL_SENDER)
      .useValue(sender)
      .compile();
  });

  beforeEach(async () => {
    await database.db.delete(emailMessages);
    sender.sent.length = 0;
    sender.attempts = 0;
    sender.failure = () => undefined;
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  const hourly = () => app.get(LateEmailsJob).handle();

  /** The event's own job, as BullMQ runs it. */
  async function ownJob(eventId: string): Promise<void> {
    const event = await app.get(OutboxService).find(eventId);
    for (const job of app.get<JobHandler[]>(EMAIL_JOBS)) {
      if (job.consumes?.type !== event?.type) continue;
      await job.handle(job.schema.parse(event), { jobId: 'x', attempt: 1 });
    }
  }

  /** Runs the event's own job while SES is down, then lets `ageMs` pass. */
  async function unsent(eventId: string, ageMs = LATE_AFTER_MS + 60_000): Promise<string> {
    sender.failure = () => DOWN;
    await expect(ownJob(eventId)).rejects.toBe(DOWN);
    sender.failure = () => undefined;
    sender.attempts = 0;
    const then = sql`now() - ${ageMs} * interval '1 millisecond'`;
    await database.db
      .update(emailMessages)
      .set({ createdAt: then, updatedAt: then })
      .where(like(emailMessages.dedupKey, `${eventId}.%`));
    await database.db
      .update(outboxEvents)
      .set({ createdAt: then })
      .where(eq(outboxEvents.id, eventId));
    return eventId;
  }

  async function row(eventId: string) {
    const [found] = await database.db
      .select({ status: emailMessages.status, reason: emailMessages.failureReason })
      .from(emailMessages)
      .where(like(emailMessages.dedupKey, `${eventId}.%`));
    return found;
  }

  async function order(token = newSecretToken()): Promise<string> {
    const checkoutKey = `guest:${randomUUID()}`;
    const [category] = await database.db
      .insert(categories)
      .values({ slug: `c-${randomUUID()}`, name: { uk: 'Тканини' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({ categoryId: category?.id ?? '', slug: `p-${randomUUID()}`, name: { uk: 'Льон' } })
      .returning();
    const [variant] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: randomUUID(), priceAmount: 45_000 })
      .returning();
    const placed = await database.db.transaction((tx) =>
      app.get(OrdersService).placeOrder(
        {
          userId: null,
          paymentMethod: 'cod',
          customer: {
            email: 'olena@example.com',
            phone: '+380501234567',
            lastName: 'Коваль',
            firstName: 'Олена',
            paternalName: null,
          },
          locale: 'uk',
          lines: [
            {
              variantId: variant?.id ?? '',
              productName: { uk: 'Льон' },
              sku: 'LEN',
              attributes: {},
              unitPriceAmount: 45_000,
              quantity: 1,
            },
          ],
          discountAmount: 0,
          shippingAmount: 0,
          paymentDueAt: null,
          checkoutKey,
          checkoutFingerprint: randomUUID(),
          accessToken: {
            token,
            sealed: TokenSealer.fromBase64(ORDER_TOKEN_KEY).seal(token, checkoutKey),
          },
        },
        tx,
      ),
    );
    return placed.id;
  }

  /** `order.placed`, or the event of a status the order moved to. */
  function orderEvent(
    orderId: string,
    status: Exclude<OrderStatus, 'pending_payment'> | 'placed' = 'placed',
  ): Promise<string> {
    return app.get(OutboxService).write(
      status === 'placed' ? orderPlaced : ORDER_STATUS_EVENTS[status],
      {
        aggregateType: 'order',
        aggregateId: orderId,
        payload: {
          orderId,
          status: status === 'placed' ? 'confirmed' : status,
          previousStatus: null,
          paymentMethod: 'cod',
        },
      },
      database.db,
    );
  }

  async function moveTo(orderId: string, status: OrderStatus): Promise<void> {
    await database.db.update(orders).set({ status }).where(eq(orders.id, orderId));
  }

  async function user(): Promise<string> {
    const [created] = await database.db
      .insert(users)
      .values({
        email: `user-${randomUUID()}@example.com`,
        passwordHash: 'not a real hash',
        firstName: 'Олена',
        lastName: 'Коваль',
        role: 'customer',
      })
      .returning();
    return created?.id ?? '';
  }

  const requested = (
    event:
      | typeof userPasswordResetRequested
      | typeof userVerificationRequested
      | typeof userStaffPasswordGuessed,
    userId: string,
  ) =>
    app
      .get(OutboxService)
      .write(
        event,
        { aggregateType: 'user', aggregateId: userId, payload: { userId } },
        database.db,
      );

  const resetTokens = () =>
    sender.sent.map(({ text }) =>
      decodeURIComponent(/reset-password#token=(\S+)/.exec(text)?.[1] ?? ''),
    );

  it('sends a waiting email once its own job has given up, and only once', async () => {
    const token = newSecretToken();
    const eventId = await unsent(await orderEvent(await order(token)));
    expect(await row(eventId)).toEqual({ status: 'pending', reason: null });

    await hourly();
    await hourly();
    await ownJob(eventId);

    expect(sender.sent.map(({ to }) => to)).toEqual(['olena@example.com']);
    expect(sender.sent[0]?.subject).toMatch(/^Замовлення №\d+ прийнято$/);
    // The worker opens the guest's token with its own key (#476 TU3).
    expect(sender.sent[0]?.text).toContain(`#token=${encodeURIComponent(token)}`);
    expect(await row(eventId)).toEqual({ status: 'sent', reason: null });
  });

  it('leaves an email alone while its own job still retries', async () => {
    const eventId = await unsent(await orderEvent(await order()), LATE_AFTER_MS - 60_000);
    await hourly();
    expect(sender.attempts).toBe(0);
    expect((await row(eventId))?.status).toBe('pending');
  });

  it('leaves an email that another run took over when its own send fails late (TO7 of #427)', async () => {
    const eventId = await orderEvent(await order());
    const mine = like(emailMessages.dedupKey, `${eventId}.%`);
    // This run hung past its lease; another one has claimed the email and is sending it.
    const send = vi.spyOn(sender, 'send').mockImplementationOnce(async () => {
      await database.db
        .update(emailMessages)
        .set({ updatedAt: sql`clock_timestamp() + interval '1 second'` })
        .where(mine);
      throw DOWN;
    });
    try {
      await expect(ownJob(eventId)).rejects.toBe(DOWN);
      // Freed, a third run would send it a second time.
      await expect(ownJob(eventId)).rejects.toBeInstanceOf(EmailInProgressError);
      expect(sender.sent).toEqual([]);
    } finally {
      send.mockRestore();
    }
  });

  it('tries for 3 days, then closes the email and never sends it', async () => {
    const inTime = await unsent(await orderEvent(await order()), 3 * DAY_MS - 60_000);
    const tooLate = await unsent(await orderEvent(await order()), 3 * DAY_MS + 60_000);
    const sentBefore = await unsent(await orderEvent(await order()), 3 * DAY_MS + 60_000);
    await ownJob(sentBefore);
    // Sent 3 days ago, not just now.
    await database.db
      .update(emailMessages)
      .set({ updatedAt: sql`${emailMessages.createdAt} + interval '1 second'` })
      .where(eq(emailMessages.status, 'sent'));

    await hourly();
    await ownJob(tooLate);

    expect(sender.sent).toHaveLength(2);
    expect((await row(inTime))?.status).toBe('sent');
    expect((await row(sentBefore))?.status).toBe('sent');
    expect(await row(tooLate)).toEqual({ status: 'failed', reason: 'gave_up' });
  });

  it('closes an order email that is no longer true, and sends the one that is', async () => {
    const orderId = await order();
    const placed = await unsent(await orderEvent(orderId));
    await moveTo(orderId, 'cancelled');
    const cancelled = await unsent(await orderEvent(orderId, 'cancelled'));

    await hourly();

    expect(sender.sent.map(({ subject }) => subject.replace(/\d+/, 'N'))).toEqual([
      'Замовлення №N скасовано',
    ]);
    expect(await row(placed)).toEqual({ status: 'failed', reason: 'outdated' });
    expect((await row(cancelled))?.status).toBe('sent');
  });

  it('sends a late staff alert that has no order', async () => {
    const eventId = await app.get(OutboxService).write(
      jobFailed,
      {
        aggregateType: 'job',
        aggregateId: randomUUID(),
        payload: {
          queue: 'payments',
          jobName: 'payments.refund',
          jobId: null,
          attempts: 8,
          errorClass: 'Error',
        },
      },
      database.db,
    );
    await unsent(eventId);

    await hourly();

    expect(sender.sent.map(({ to }) => to)).toEqual(['staff@shop.example.ua']);
    expect(sender.sent[0]?.text).toContain('payments.refund');
    // The worker's own settings, not a test's (#476 U3).
    expect(sender.sent[0]?.replyTo).toBe('help@shop.example.ua');
  });

  it('tells the shop once, also late, whose second factor somebody is guessing (#477 V5)', async () => {
    const userId = await user();
    const [{ email } = { email: '' }] = await database.db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, userId));
    const eventId = await unsent(
      await app
        .get(OutboxService)
        .write(
          userSecondFactorLimitReached,
          { aggregateType: 'user', aggregateId: userId, payload: { userId } },
          database.db,
        ),
    );

    await hourly();
    await ownJob(eventId);

    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]).toMatchObject({
      to: 'staff@shop.example.ua',
      subject: '[Магазин] Хтось не може пройти двоетапний вхід',
    });
    expect(sender.sent[0]?.text).toContain(`Працівник: ${email}`);
    expect(sender.sent[0]?.text).toContain('https://shop.example.ua/reset-password');
  });

  it('tells the shop whose password somebody is guessing (#678)', async () => {
    const userId = await user();
    const [{ email } = { email: '' }] = await database.db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, userId));
    await ownJob(await requested(userStaffPasswordGuessed, userId));

    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]).toMatchObject({
      to: 'staff@shop.example.ua',
      subject: '[Магазин] Хтось підбирає пароль працівника',
    });
    expect(sender.sent[0]?.text).toContain(`Працівник: ${email}`);
    expect(sender.sent[0]?.text).toContain('Неправильних паролів за годину: 50');
    expect(sender.sent[0]?.text).toContain('https://shop.example.ua/reset-password');
  });

  it('sends a late password reset with a working link, stored only as a hash', async () => {
    const eventId = await unsent(await requested(userPasswordResetRequested, await user()));

    await hourly();

    const [token = ''] = resetTokens();
    expect(await app.get(PasswordResetService).isLive(token)).toBe(true);
    const stored = await database.db
      .select()
      .from(emailMessages)
      .where(like(emailMessages.dedupKey, `${eventId}.%`));
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  it('sends only the newest of several waiting resets', async () => {
    const userId = await user();
    const older = await unsent(await requested(userPasswordResetRequested, userId), 50 * 60_000);
    const newer = await unsent(await requested(userPasswordResetRequested, userId), 40 * 60_000);

    await hourly();

    expect(sender.sent).toHaveLength(1);
    expect(await row(older)).toEqual({ status: 'failed', reason: 'outdated' });
    expect((await row(newer))?.status).toBe('sent');
  });

  it('never replaces the link of a newer reset, also when the older job retries itself', async () => {
    const userId = await user();
    const older = await unsent(await requested(userPasswordResetRequested, userId), 5 * 60_000);
    await ownJob(await requested(userPasswordResetRequested, userId));

    await ownJob(older);

    const tokens = resetTokens();
    expect(tokens).toHaveLength(1);
    expect(await app.get(PasswordResetService).isLive(tokens[0] ?? '')).toBe(true);
  });

  it.each([
    ['password reset', userPasswordResetRequested],
    ['confirmation', userVerificationRequested],
  ] as const)(
    'sends no %s email whose first run comes after a newer request was served (#427 O3)',
    async (_name, event) => {
      const userId = await user();
      const older = await requested(event, userId);
      const newer = await requested(event, userId);
      await ownJob(newer);

      await ownJob(older);

      expect(sender.sent).toHaveLength(1);
      expect((await row(newer))?.status).toBe('sent');
      expect((await row(older))?.status).toBe('pending');
    },
  );

  it.each([
    ['password reset', userPasswordResetRequested, 1],
    ['confirmation', userVerificationRequested, 24],
  ] as const)('sends no %s email later than its link would live', async (_name, event, hours) => {
    const useful = await unsent(await requested(event, await user()), hours * HOUR_MS - 60_000);
    const late = await unsent(await requested(event, await user()), hours * HOUR_MS + 60_000);

    await hourly();

    expect(sender.sent).toHaveLength(1);
    expect((await row(useful))?.status).toBe('sent');
    expect(await row(late)).toEqual({ status: 'failed', reason: 'outdated' });
  });

  it('goes on after an email that fails alone, but stops while email itself is down', async () => {
    const events: string[] = [];
    for (let made = 0; made < 2 * STOP_AFTER_FAILURES + 1; made += 1) {
      events.push(await unsent(await orderEvent(await order())));
    }
    sender.failure = () => DOWN;
    await hourly();
    expect(sender.attempts).toBe(STOP_AFTER_FAILURES);

    // One event is gone and every second email fails: the others still go out.
    await database.db.delete(outboxEvents).where(eq(outboxEvents.id, events[0] ?? ''));
    sender.attempts = 0;
    sender.failure = () => (sender.attempts % 2 === 1 ? DOWN : undefined);
    await hourly();
    expect(sender.sent).toHaveLength(STOP_AFTER_FAILURES);
    expect((await row(events[1] ?? ''))?.status).toBe('pending');
  });

  it('closes nothing while email is off', async () => {
    const eventId = await unsent(await orderEvent(await order()), 3 * DAY_MS + 60_000);
    const off = new EmailService(database.db, undefined, undefined, TEST_FRAMES);

    await new LateEmailsJob(off, app.get(OutboxService), app.get(EMAIL_JOBS)).handle();

    expect((await row(eventId))?.status).toBe('pending');
  });

  it('knows how to build again the email of every event', () => {
    const jobs = app.get<JobHandler[]>(EMAIL_JOBS);
    expect(Object.fromEntries(jobs.map((job) => [job.name, job.consumes?.type]))).toEqual({
      'notifications.order_placed': 'order.placed',
      'notifications.order_paid': 'order.paid',
      'notifications.order_switched_to_cod': 'order.confirmed',
      'notifications.order_shipped': 'order.shipped',
      'notifications.order_cancelled': 'order.cancelled',
      'notifications.order_refund_pending': 'order.refund_pending',
      'notifications.order_refunded': 'order.refunded',
      'notifications.alert_fiscal_receipts_overdue': 'fiscal_receipt.overdue',
      'notifications.alert_parcel_lost': 'shipment.lost',
      'notifications.alert_tracking_stopped': 'shipment.tracking_stopped',
      'notifications.payment_excess': 'payment.excess',
      'notifications.alert_excess_payment': 'payment.excess',
      'notifications.alert_manual_refund': 'refund.succeeded',
      'notifications.alert_partly_refunded': 'payment.partly_refunded',
      'notifications.alert_refund_failed': 'refund.failed',
      'notifications.alert_returned_to_card': 'refund.returned_to_card',
      'notifications.alert_refund_waiting': 'refund.waiting_for_income',
      'notifications.alert_fiscal_receipt_failed': 'fiscal_receipt.failed',
      'notifications.alert_shipment_needs_check': 'shipment.needs_check',
      'notifications.alert_shipment_failed': 'shipment.failed',
      'notifications.alert_job_failed': 'job.failed',
      'notifications.alert_payout_mismatch': 'payment.payout_mismatch',
      'notifications.email_verification': 'user.verification_requested',
      'notifications.password_changed': 'user.password_changed',
      'notifications.password_reset': 'user.password_reset_requested',
      'notifications.second_factor_changed': 'user.second_factor_changed',
      'notifications.alert_second_factor_limit': 'user.second_factor_limit_reached',
      'notifications.alert_staff_password_guessing': 'user.staff_password_guessed',
      'notifications.back_in_stock': 'catalog.back_in_stock',
      'notifications.email_support_message': 'support.message_received',
    });
  });
});
