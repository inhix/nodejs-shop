import { PRODUCT_STATUSES, uuidInputSchema } from '@shop/contracts';
import type { ProductStatus } from '@shop/contracts';

export const PAGE_SIZE = 40;

/** What the products page shows, as its address says. */
export interface ProductsView {
  /** Part of the Ukrainian name or of a SKU. */
  readonly q?: string;
  /** A category's ID; its subcategories are included. */
  readonly category?: string;
  readonly status?: ProductStatus;
  readonly cursor?: string;
}

type SearchParams = Readonly<Record<string, string | string[] | undefined>>;

/** Reads the page's address. As on the orders page, what makes no sense is left out. */
export function parseProductsView(params: SearchParams): ProductsView {
  const text = (name: string): string | undefined => {
    const value = params[name];
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed === '' ? undefined : trimmed;
  };
  const typed = text('q');
  const category = uuidInputSchema.safeParse(text('category'));
  const status = PRODUCT_STATUSES.find((option) => option === text('status'));
  const cursor = text('cursor');
  return {
    ...(typed !== undefined && typed.length <= 100 && { q: typed }),
    ...(category.success && { category: category.data }),
    ...(status !== undefined && { status }),
    ...(cursor !== undefined && /^[A-Za-z0-9_-]{1,512}$/.test(cursor) && { cursor }),
  };
}

/** Whether staff narrowed the list, so an empty one means "nothing found". */
export function isFiltered({ q, category, status }: ProductsView): boolean {
  return [q, category, status].some((value) => value !== undefined);
}

/** `GET /admin/products`' query for the view. */
export function toApiQuery({ category, ...rest }: ProductsView) {
  return {
    limit: PAGE_SIZE,
    ...rest,
    ...(category !== undefined && { categoryId: category }),
  };
}

/** The page's address for a view; `parseProductsView` reads it back. */
export function productsHref(view: ProductsView): string {
  const query = new URLSearchParams({ ...view }).toString();
  return query === '' ? '/products' : `/products?${query}`;
}
