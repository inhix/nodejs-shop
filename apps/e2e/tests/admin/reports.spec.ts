import { ANALYTICS_SITE_ID } from '../../stack/stack-config.js';
import { checkAccessibility, expect } from '../shop.js';
import { test } from './admin.js';

test('an administrator finds the visits and the steps to an order in the reports (#676)', async ({
  browser,
  administrator,
}, testInfo) => {
  const context = await browser.newContext({ storageState: administrator });
  const page = await context.newPage();
  await page.goto('/reports');
  const site = `https://visits.shop.example/websites/${ANALYTICS_SITE_ID}`;
  await expect(page.getByRole('link', { name: 'Відвідувачі та сторінки' })).toHaveAttribute(
    'href',
    site,
  );
  await expect(page.getByRole('link', { name: 'Кроки до замовлення' })).toHaveAttribute(
    'href',
    `${site}/funnels`,
  );
  await checkAccessibility(page, testInfo, '/reports');
  await context.close();
});
