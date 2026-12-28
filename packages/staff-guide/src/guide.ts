import type { GuideArticle } from './article.js';
import { account } from './articles/account.js';
import { attention } from './articles/attention.js';
import { categories } from './articles/categories.js';
import { discounts } from './articles/discounts.js';
import { money } from './articles/money.js';
import { orders } from './articles/orders.js';
import { pages } from './articles/pages.js';
import { products } from './articles/products.js';
import { reports } from './articles/reports.js';
import { searches } from './articles/searches.js';
import { settings } from './articles/settings.js';
import { start } from './articles/start.js';
import { stock } from './articles/stock.js';
import { users } from './articles/users.js';
import { waybills } from './articles/waybills.js';

/** The staff guide, in reading order (#550). */
export const STAFF_GUIDE: readonly GuideArticle[] = [
  start,
  orders,
  money,
  waybills,
  attention,
  products,
  stock,
  categories,
  discounts,
  searches,
  account,
  reports,
  users,
  pages,
  settings,
];
