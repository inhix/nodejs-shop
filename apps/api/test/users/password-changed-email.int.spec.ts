import { randomUUID } from 'node:crypto';

import type { Locale } from '@shop/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { EmailMessage, EmailSender } from '../../src/notifications/email-sender.js';
import { EmailService } from '../../src/notifications/email.service.js';
import { PasswordChangedEmailJob } from '../../src/notifications/password-changed-email.job.js';
import { AccountContactReader } from '../../src/users/account-contact.reader.js';
import { users } from '../../src/users/users.schema.js';
import { TEST_FRAMES } from '../support/email-frame.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

describe('the email about a changed password (real Postgres)', () => {
  let database: MigratedDatabase;
  let sent: EmailMessage[];
  let job: PasswordChangedEmailJob;

  beforeAll(async () => {
    database = await createTestDatabase();
  });

  afterAll(async () => {
    await database.stop();
  });

  beforeEach(() => {
    sent = [];
    const sender: EmailSender = {
      send: (message) => {
        sent.push(message);
        return Promise.resolve({ messageId: `msg-${String(sent.length)}` });
      },
    };
    job = new PasswordChangedEmailJob(
      new EmailService(
        database.db,
        sender,
        {
          from: { address: 'no-reply@shop.example.ua', name: null },
          shopName: 'Магазин',
          replyTo: 'help@shop.example.ua',
          storefrontUrl: 'https://shop.example.ua',
          staffAlertEmail: null,
        },
        TEST_FRAMES,
      ),
      new AccountContactReader(database.db),
    );
  });

  async function customer(locale: Locale, verified = true): Promise<{ id: string; email: string }> {
    const email = `customer-${randomUUID()}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({
        email,
        passwordHash: 'not used',
        firstName: 'Олена',
        lastName: 'Коваль',
        role: 'customer',
        emailVerifiedAt: verified ? new Date() : null,
        locale,
      })
      .returning({ id: users.id });
    if (user === undefined) throw new Error('No user inserted');
    return { id: user.id, email };
  }

  function event(userId: string) {
    return job.schema.parse({
      eventId: randomUUID(),
      type: 'user.password_changed',
      aggregateType: 'user',
      aggregateId: userId,
      occurredAt: '2026-12-24T16:30:00.000Z',
      payload: { userId, change: 'changed' },
    });
  }

  it('goes once to the person, in their language, however often the job runs', async () => {
    const person = await customer('en');
    const changed = event(person.id);
    await job.handle(changed);
    await job.handle(changed);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: person.email,
      subject: 'Your password was changed',
      tags: { template: 'password_changed' },
    });
    expect(sent[0]?.text).toContain('24/12/2026, 18:30');
    // The storefront's English page: its reset form opens without a token.
    expect(sent[0]?.text).toContain('https://shop.example.ua/en/reset-password');
  });

  it('uses the name only once the address is confirmed (#476 U4)', async () => {
    await job.handle(event((await customer('uk')).id));
    await job.handle(event((await customer('uk', false)).id));
    expect(sent.map(({ text }) => text.split('\n')[0])).toEqual(['Вітаємо, Олена!', 'Вітаємо!']);
  });

  it('goes to nobody when the account is gone', async () => {
    await job.handle(event(randomUUID()));
    expect(sent).toEqual([]);
  });
});
