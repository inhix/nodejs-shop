import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

import AxeBuilder from '@axe-core/playwright';
import { expect, test as base } from '@playwright/test';
import type { Locator, Page, TestInfo } from '@playwright/test';

import { docker } from '../stack/processes.js';
import { API, CONTAINERS, MAILPIT, STATE_FILE } from '../stack/stack-config.js';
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

/** Creates something through the API, as the setup does, for tests that only look at it. */
export function create(path: string, body: unknown): Promise<{ id: string }> {
  return asStaff('POST', path, body);
}

/** What staff would read or change in the admin, through the API. */
export async function asStaff<T = { id: string }>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${stack().adminToken}`,
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${String(response.status)}`);
  return (await response.json()) as T;
}

/** For what a test adds to the menus and the home page, which other tests read (#643). */
export async function removeAsStaff(path: string, version: number): Promise<void> {
  const response = await fetch(`${API}${path}?version=${String(version)}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${stack().adminToken}` },
  });
  if (!response.ok) throw new Error(`DELETE ${path}: ${String(response.status)}`);
}

export interface Account {
  readonly email: string;
  readonly password: string;
}

/** A new customer's account, made through the API. */
export async function newCustomer(): Promise<Account> {
  const email = uniqueEmail();
  const password = randomBytes(16).toString('base64url');
  const response = await fetch(`${API}/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, firstName: 'Ольга', lastName: 'Мельник' }),
  });
  if (!response.ok) throw new Error(`Registration failed: ${String(response.status)}`);
  return { email, password };
}

/** Fills the storefront's sign-in page, which must be open. */
export async function signIn(page: Page, { email, password }: Account): Promise<void> {
  const button = page.getByRole('main').getByRole('button', { name: 'Увійти' });
  await hydrated(button);
  await page.getByLabel('Електронна пошта').fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await button.click();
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
  // Colours halfway through a fade are nobody's: a button enabled again takes 0.15 s to look it.
  await page.evaluate(async () => {
    const ending = document
      .getAnimations()
      .filter(
        ({ playState, effect }) =>
          playState === 'running' && effect?.getComputedTiming().endTime !== Infinity,
      );
    await Promise.allSettled(ending.map(({ finished }) => finished));
  });
  let violations: Awaited<ReturnType<AxeBuilder['analyze']>>['violations'] = [];
  // Next streams the title in after the page's content, and takes it away for 0.3 s when a server
  // action refreshes the page (#582): asked again while it is missing. A page with none still fails.
  await expect(async () => {
    ({ violations } = await new AxeBuilder({ page }).withTags(STANDARDS).analyze());
    expect(
      violations.map((v) => v.id),
      `the page title on ${name}`,
    ).not.toContain('document-title');
  }).toPass({ timeout: 15_000 });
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
