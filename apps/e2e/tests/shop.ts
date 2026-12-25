import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

import AxeBuilder from '@axe-core/playwright';
import { expect, test as base } from '@playwright/test';
import type { Locator, Page, TestInfo } from '@playwright/test';

import { docker } from '../stack/processes.js';
import { CONTAINERS, MAILPIT, STATE_FILE } from '../stack/stack-config.js';
import type { StackState } from '../stack/stack-config.js';

export { expect };

/** The data the global setup seeded. */
export function stack(): StackState {
  return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as StackState;
}

/**
 * Every test starts with the per-IP limits cleared (guest carts, checkout): the tests all come
 * from 127.0.0.1 and would otherwise run into limits meant for one customer. Only those keys:
 * the worker's queues and schedules are in the same Redis (#433 R4).
 */
export const test = base.extend<{ freshLimits: undefined }>({
  freshLimits: [
    // Playwright reads a fixture's dependencies from this pattern: it must be an object, here empty.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const redis = (...args: string[]) => docker(['exec', CONTAINERS.redis, 'redis-cli', ...args]);
      const limits = redis('--scan', '--pattern', 'ratelimit:*').split('\n').filter(Boolean);
      if (limits.length > 0) redis('DEL', ...limits);
      await use(undefined);
    },
    { auto: true },
  ],
});

/** A Ukrainian mobile number no other test uses (cash on delivery is limited per phone). */
export function uniquePhone(): string {
  return `093 ${String(1_000_000 + Math.floor(Math.random() * 8_999_999))}`;
}

/**
 * Waits until React has attached to an element: a click on server-rendered HTML before
 * hydration does nothing, and Playwright only waits for the element to be visible.
 */
export async function hydrated(locator: Locator): Promise<void> {
  await expect
    .poll(() =>
      locator.evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith('__reactProps')),
      ),
    )
    .toBe(true);
}

export async function addToCart(page: Page, slug: string): Promise<void> {
  await page.goto(`/product/${slug}`);
  const button = page.getByRole('button', { name: 'Додати в кошик' });
  await hydrated(button);
  await button.click();
  await expect(page.getByText('Додано в кошик')).toBeVisible();
}

/**
 * The text of the email with this subject to this address, once the worker has sent it: the order,
 * the outbox, the queue and the worker all have to work for it to arrive.
 */
export async function emailText(to: string, subject: string): Promise<string> {
  const read = async <T>(path: string): Promise<T> =>
    (await (await fetch(`${MAILPIT}/api/v1/${path}`)).json()) as T;
  const query = encodeURIComponent(`to:"${to}" subject:"${subject}"`);
  let id: string | undefined;
  await expect
    .poll(
      async () => {
        const found = await read<{ messages: { ID: string }[] }>(`search?query=${query}`);
        id = found.messages[0]?.ID;
        return id;
      },
      { message: `the email "${subject}" to ${to}`, timeout: 30_000 },
    )
    .toBeDefined();
  return (await read<{ Text: string }>(`message/${String(id)}`)).Text;
}

/** The link to a path of the shop in an email's text. */
export function linkIn(text: string, path: RegExp): string {
  const link = text.match(/https?:\/\/\S+/g)?.find((url) => path.test(new URL(url).pathname));
  if (link === undefined) throw new Error(`No link to ${String(path)} in: ${text}`);
  return link;
}

/** An address no other test uses, to find its emails by. */
export function uniqueEmail(): string {
  return `e2e-${randomBytes(4).toString('hex')}@example.com`;
}

export interface Contacts {
  readonly lastName?: string;
  readonly firstName?: string;
  readonly email?: string;
  readonly phone: string;
}

/** Fills checkout's contacts and picks Тестоград's branch №1 (or the locker). */
export async function fillCheckout(
  page: Page,
  contacts: Contacts,
  point: 'branch' | 'locker' = 'branch',
): Promise<void> {
  await page.goto('/checkout');
  const city = page.getByRole('combobox', { name: 'Місто' });
  await hydrated(city);
  if (contacts.lastName !== undefined) await page.getByLabel('Прізвище').fill(contacts.lastName);
  if (contacts.firstName !== undefined)
    await page.getByLabel("Ім'я", { exact: true }).fill(contacts.firstName);
  if (contacts.email !== undefined) await page.getByLabel('Електронна пошта').fill(contacts.email);
  await page.getByLabel('Телефон').fill(contacts.phone);
  await city.fill('Тест');
  await page.getByRole('option', { name: /Тестоград/ }).click();
  await page
    .getByRole('radio', { name: point === 'branch' ? /Відділення №1/ : /Поштомат №20001/ })
    .check();
}

export async function placeOrder(page: Page, payment: RegExp): Promise<void> {
  await page.getByRole('radio', { name: payment }).check();
  await page.getByRole('button', { name: 'Підтвердити замовлення' }).click();
}

/** WCAG 2.1 A and AA (#342, decision 4). */
const STANDARDS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/**
 * Checks the page with axe: serious and critical violations fail the test; moderate and minor
 * ones are attached to the report, to be fixed without blocking.
 */
export async function checkAccessibility(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  // Next streams the title in after the page's content; a page with none still fails here.
  await expect(page).toHaveTitle(/\S/);
  const { violations } = await new AxeBuilder({ page }).withTags(STANDARDS).analyze();
  const summary = violations.map((v) => ({
    impact: v.impact,
    rule: v.id,
    help: v.help,
    targets: v.nodes.slice(0, 5).map((node) => node.target.join(' ')),
  }));
  if (summary.length > 0) {
    await testInfo.attach(`axe ${name}`, {
      body: JSON.stringify(summary, null, 2),
      contentType: 'application/json',
    });
  }
  expect(
    summary.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    `serious or critical accessibility problems on ${name}`,
  ).toEqual([]);
}
