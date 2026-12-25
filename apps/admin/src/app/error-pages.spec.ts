import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import CategoryNotFoundPage from './(staff)/categories/[id]/not-found';
import DiscountNotFoundPage from './(staff)/discounts/[id]/not-found';
import StaffErrorPage from './(staff)/error';
import OrderNotFoundPage from './(staff)/orders/[id]/not-found';
import ProductNotFoundPage from './(staff)/products/[id]/not-found';
import UserNotFoundPage from './(staff)/users/[id]/not-found';
import ErrorPage from './error';
import GlobalErrorPage from './global-error';
import NotFoundPage from './not-found';

vi.mock('./fonts', () => ({ fontVariables: '' }));

const html = (children: ReactElement) =>
  renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: 'uk', messages, children }),
  ).replaceAll('&#x27;', "'");
const retry = () => undefined;

describe('the error and not-found pages (#477 V2)', () => {
  it.each([
    ['in the staff frame', StaffErrorPage],
    ['without it', ErrorPage],
  ])('an error %s: the action may have worked, what to check, how to go on', (_where, Page) => {
    const page = html(createElement(Page, { retry }));
    const words = messages.Error;
    for (const text of [words.mayHaveWorked, words.retry]) expect(page).toContain(text);
    expect(page).toContain('href="/"');
  });

  it('an error in the root layout needs no messages', () => {
    const page = renderToStaticMarkup(createElement(GlobalErrorPage, { retry }));
    expect(page).toContain('<html lang="uk"');
    expect(page).toContain('дія могла спрацювати');
    expect(page).toContain('Оновити сторінку</button>');
  });

  it.each([
    ['order', OrderNotFoundPage, '/orders'],
    ['product', ProductNotFoundPage, '/products'],
    ['category', CategoryNotFoundPage, '/categories'],
    ['discount', DiscountNotFoundPage, '/discounts'],
    ['user', UserNotFoundPage, '/users'],
  ] as const)('an unknown %s: says so and leads to the list', (record, Page, list) => {
    const page = html(createElement(Page));
    const words = messages.NotFound[record];
    for (const text of Object.values(words)) expect(page).toContain(text);
    expect(page).toContain(`href="${list}"`);
  });

  it('an unknown address leads to the overview', () => {
    const page = html(createElement(NotFoundPage));
    expect(page).toContain(messages.NotFound.page.title);
    expect(page).toContain('href="/"');
  });
});
