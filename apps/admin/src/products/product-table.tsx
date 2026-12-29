import type { AdminProductSummary, Locale } from '@shop/contracts';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import type { CategoryOption } from '../categories/category-tree';
import { SmallImage } from '../images/small-image';
import { WHOLE_ROW } from '../staff/whole-row';
import { MissingNames } from './missing-names';
import { ProductStatusBadge } from './product-status-badge';
import { useProductWords } from './use-product-words';

const HEADINGS = ['product', 'category', 'price', 'stock', 'status'] as const;
const NUMERIC: ReadonlySet<(typeof HEADINGS)[number]> = new Set(['price', 'stock']);

interface ProductTableProps {
  products: readonly AdminProductSummary[];
  categories: readonly CategoryOption[];
  /** Whose missing names are shown. */
  languages: readonly Locale[];
  /** A checkbox for the product. */
  choice: (product: AdminProductSummary) => ReactNode;
}

/** The products as a table, or as cards where a table does not fit (a phone). */
export function ProductTable({ products, categories, languages, choice }: ProductTableProps) {
  const t = useTranslations('Products');
  const { priceRange } = useProductWords();
  const names = new Map(categories.map(({ id, name }) => [id, name]));
  return (
    <>
      <table className="hidden w-full text-left text-sm lg:table">
        <caption className="sr-only">{t('title')}</caption>
        <thead className="border-b border-foreground text-muted-foreground">
          <tr>
            {HEADINGS.map((heading) => (
              <th
                key={heading}
                scope="col"
                className={`py-2 pr-4 font-medium ${NUMERIC.has(heading) ? 'text-right' : ''}`}
              >
                {t(`columns.${heading}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {products.map((product) => (
            <tr key={product.id} className={WHOLE_ROW.row}>
              <th scope="row" className="py-2 pr-4 font-normal">
                <div className="flex items-center gap-3">
                  <Choice>{choice(product)}</Choice>
                  <SmallImage
                    url={product.imageUrl}
                    copies={product.imageCopies}
                    drawnWidth="48px"
                    className="size-12"
                  />
                  <div className="min-w-0">
                    <ProductLink product={product} />
                    <div className="text-muted-foreground">
                      {t('variants', { count: product.variantCount })}
                    </div>
                    <MissingNames name={product.name} languages={languages} />
                  </div>
                </div>
              </th>
              <td className="py-2 pr-4">{names.get(product.categoryId) ?? '—'}</td>
              <td className="py-2 pr-4 text-right whitespace-nowrap tabular-nums">
                {priceRange(product)}
              </td>
              <td className="py-2 pr-4 text-right tabular-nums">
                <ProductStock product={product} />
              </td>
              <td className="py-2 pr-4">
                <ProductStatusBadge status={product.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="flex flex-col divide-y border-y lg:hidden">
        {products.map((product) => (
          <li key={product.id} className={`flex gap-3 py-3 text-sm ${WHOLE_ROW.row}`}>
            <Choice>{choice(product)}</Choice>
            <SmallImage
              url={product.imageUrl}
              copies={product.imageCopies}
              drawnWidth="64px"
              className="size-16"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <ProductLink product={product} />
              <div className="text-muted-foreground">
                {names.get(product.categoryId) ?? '—'} ·{' '}
                {t('variants', { count: product.variantCount })}
              </div>
              <div className="flex flex-wrap justify-between gap-x-3 tabular-nums">
                {priceRange(product)}
                <div className="text-right">
                  <ProductStock product={product} />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <ProductStatusBadge status={product.status} />
                <MissingNames name={product.name} languages={languages} />
              </div>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Above the row's link, with some room around it: a near miss would open the product. */
function Choice({ children }: { children: ReactNode }) {
  return (
    <label className={`-m-2 flex self-stretch p-2 lg:items-center ${WHOLE_ROW.above}`}>
      {children}
    </label>
  );
}

function ProductLink({ product }: { product: AdminProductSummary }) {
  return (
    <Link
      href={`/products/${product.id}`}
      className={`font-medium break-words text-primary hover:underline ${WHOLE_ROW.link}`}
    >
      {product.name.uk}
    </Link>
  );
}

/** What is left to sell, and under it how many variants have run out. */
function ProductStock({ product }: { product: AdminProductSummary }) {
  const { amount, soldOut } = useProductWords();
  const out = soldOut(product);
  return (
    <>
      {amount(product.measure, product.stock.available)}
      {out !== undefined && <div className="whitespace-nowrap text-destructive">{out}</div>}
    </>
  );
}
