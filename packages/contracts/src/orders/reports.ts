import { z } from 'zod';

import { moneySchema } from '../catalog/catalog.js';
import { measureSchema } from '../catalog/measure.js';
import { salesSchema } from './overview.js';

/** How many of the last days a report covers, today included (#494). */
export const REPORT_PERIODS = ['7', '30', '90'] as const;

export type ReportPeriod = (typeof REPORT_PERIODS)[number];

/** How many products the report names. */
export const REPORT_PRODUCTS = 20;

/** `GET /admin/reports/sales`. */
export const salesReportQuerySchema = z.strictObject({
  days: z
    .enum(REPORT_PERIODS)
    .default('30')
    .meta({ description: 'The last days to cover, today in Kyiv included.' }),
});

export type SalesReportQuery = z.infer<typeof salesReportQuerySchema>;

const daySalesSchema = salesSchema
  .extend({ day: z.iso.date().meta({ description: 'The Kyiv day the orders were placed.' }) })
  .meta({ id: 'DaySales' });

export type DaySales = z.infer<typeof daySalesSchema>;

const productSalesSchema = z
  .object({
    /** Null once the product is deleted: its page is gone. */
    productId: z.uuid().nullable(),
    /** Its Ukrainian name today. */
    name: z.string(),
    measure: measureSchema,
    /** Pieces, or 10 cm steps of fabric. */
    quantity: z.int().min(1),
    /** At the prices paid, before discount codes: a code is for the whole order. */
    amount: moneySchema,
  })
  .meta({ id: 'ProductSales' });

export type ProductSales = z.infer<typeof productSalesSchema>;

export const salesReportSchema = z
  .object({
    total: salesSchema,
    /** Every day of the period, the oldest first; quiet days are zeros. */
    days: z.array(daySalesSchema),
    /** The best-selling products by money, without samples. */
    products: z.array(productSalesSchema).max(REPORT_PRODUCTS),
  })
  .meta({ id: 'SalesReport' });

export type SalesReport = z.infer<typeof salesReportSchema>;
