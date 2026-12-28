import { createHmac } from 'node:crypto';

import type { Browser, BrowserContextOptions, Locator, Page } from '@playwright/test';

import { runSql } from '../../stack/containers.js';
import { ADMIN, CONTAINERS } from '../../stack/stack-config.js';
import { expect, hydrated, newCustomer, test as base } from '../shop.js';
import type { Account } from '../shop.js';

/** A browser's cookies: signed in, second factor passed. */
export type SignedIn = Exclude<BrowserContextOptions['storageState'], string | undefined>;

/** A new account. Registration makes customers; the role is then given in the database. */
export async function account(role: 'customer' | 'staff' | 'admin'): Promise<Account> {
  const { email, password } = await newCustomer();
  runSql(CONTAINERS.postgres, `UPDATE users SET role = '${role}' WHERE email = '${email}';`);
  return { email, password };
}

/** Opens a staff page signed out, and signs in with the password on the page that comes instead. */
export async function enterPassword(
  page: Page,
  { email, password }: Account,
  path = '/',
): Promise<void> {
  await page.goto(path);
  await expect(page).toHaveURL(/\/login/);
  await hydrated(page.getByRole('button', { name: 'Увійти' }));
  await page.getByLabel('Електронна пошта').fill(email);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Увійти' }).click();
}

/**
 * The code an authenticator app shows for this key (RFC 6238), written again here instead of
 * taken from the API: a mistake there must not cancel out. A code works once; `ahead: 1` gives
 * the next one without waiting 30 seconds, which the API accepts for clocks that run fast.
 */
export function authenticatorCode(key: string, { ahead = 0 } = {}): string {
  const bits = (key.match(/\S/g) ?? [])
    .map((char) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5, '0'))
    .join('');
  const secret = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + ahead));
  const digest = createHmac('sha1', secret).update(counter).digest();
  const offset = digest.readUInt8(digest.length - 1) & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** The first sign-in of a staff member, to the overview. Returns the authenticator app's key. */
export async function setUpSecondFactor(page: Page, password: string): Promise<string> {
  await expect(page).toHaveURL(/\/second-factor\/set-up/);
  const start = page.getByRole('button', { name: 'Почати налаштування' });
  await hydrated(start);
  await start.click();
  await page.getByLabel('Ваш пароль').fill(password);
  await page.getByRole('button', { name: 'Далі' }).click();
  await expect(page.getByRole('heading', { name: 'Додайте магазин у застосунок' })).toBeVisible();
  const key = await page.getByText(/^[A-Z2-7]{4}( [A-Z2-7]{1,4})+$/).textContent();
  if (key === null) throw new Error('No key for the authenticator app');
  await page.getByLabel('Код із застосунку').fill(authenticatorCode(key));
  await page.getByRole('button', { name: 'Підтвердити' }).click();
  await page.getByRole('button', { name: 'Коди збережено' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Огляд' })).toBeVisible();
  return key;
}

async function signedIn(browser: Browser, role: 'staff' | 'admin'): Promise<SignedIn> {
  const context = await browser.newContext({ baseURL: ADMIN, locale: 'uk-UA' });
  try {
    const page = await context.newPage();
    const member = await account(role);
    await enterPassword(page, member);
    await setUpSecondFactor(page, member.password);
    return await context.storageState();
  } finally {
    await context.close();
  }
}

/** Signs one staff member and one administrator in through the pages, once for the whole run. */
export const test = base.extend<object, { staff: SignedIn; administrator: SignedIn }>({
  staff: [
    async ({ browser }, use) => {
      await use(await signedIn(browser, 'staff'));
    },
    { scope: 'worker' },
  ],
  administrator: [
    async ({ browser }, use) => {
      await use(await signedIn(browser, 'admin'));
    },
    { scope: 'worker' },
  ],
});

/** Chooses from a list the admin draws itself (#747). */
export async function choose(list: Locator, option: string): Promise<void> {
  await hydrated(list);
  await list.click();
  await list.page().getByRole('option', { name: option, exact: true }).click();
  await expect(list).toHaveText(option);
}

export function idOf(sql: string): string {
  const id = runSql(CONTAINERS.postgres, sql).trim();
  if (id === '') throw new Error(`Nothing found: ${sql}`);
  return id;
}
