import type { GuideArticle, GuideLanguage } from './article.js';
import { account } from './articles/account.js';
import { attention } from './articles/attention.js';
import { categories } from './articles/categories.js';
import { discounts } from './articles/discounts.js';
import { money } from './articles/money.js';
import { orders } from './articles/orders.js';
import { pages } from './articles/pages.js';
import { products } from './articles/products.js';
import { reports } from './articles/reports.js';
import { requests } from './articles/requests.js';
import { searches } from './articles/searches.js';
import { settings } from './articles/settings.js';
import { start } from './articles/start.js';
import { stock } from './articles/stock.js';
import { users } from './articles/users.js';
import { waybills } from './articles/waybills.js';
import { account as accountRu } from './articles/ru/account.js';
import { attention as attentionRu } from './articles/ru/attention.js';
import { categories as categoriesRu } from './articles/ru/categories.js';
import { discounts as discountsRu } from './articles/ru/discounts.js';
import { money as moneyRu } from './articles/ru/money.js';
import { orders as ordersRu } from './articles/ru/orders.js';
import { pages as pagesRu } from './articles/ru/pages.js';
import { products as productsRu } from './articles/ru/products.js';
import { reports as reportsRu } from './articles/ru/reports.js';
import { requests as requestsRu } from './articles/ru/requests.js';
import { searches as searchesRu } from './articles/ru/searches.js';
import { settings as settingsRu } from './articles/ru/settings.js';
import { start as startRu } from './articles/ru/start.js';
import { stock as stockRu } from './articles/ru/stock.js';
import { users as usersRu } from './articles/ru/users.js';
import { waybills as waybillsRu } from './articles/ru/waybills.js';

/**
 * The staff guide, in reading order (#550), the same topics and questions in each language: a link to
 * an answer opens it in the reader's.
 */
export const STAFF_GUIDE: Readonly<Record<GuideLanguage, readonly GuideArticle[]>> = {
  uk: [
    start,
    orders,
    money,
    waybills,
    attention,
    requests,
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
  ],
  ru: [
    startRu,
    ordersRu,
    moneyRu,
    waybillsRu,
    attentionRu,
    requestsRu,
    productsRu,
    stockRu,
    categoriesRu,
    discountsRu,
    searchesRu,
    accountRu,
    reportsRu,
    usersRu,
    pagesRu,
    settingsRu,
  ],
};
