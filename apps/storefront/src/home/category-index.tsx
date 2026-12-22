import type { Category } from '@shop/contracts';
import { ArrowRight } from 'lucide-react';

import { Link } from '../i18n/navigation';

/**
 * The top-level categories as E1's index (#353): name rows under an ink rule, two columns from
 * 768 px. Swatches, counts and prices join when the data exists (#344).
 */
export function CategoryIndex({ categories }: { categories: Category[] }) {
  return (
    <ul className="grid border-t border-foreground md:grid-cols-2 md:gap-x-10">
      {categories.map((category) => (
        <li key={category.id} className="border-b">
          <Link
            href={`/catalog/${category.slug}`}
            className="group flex items-center justify-between gap-4 py-4 text-lg font-semibold"
          >
            <span className="group-hover:underline group-hover:underline-offset-4">
              {category.name}
            </span>
            <ArrowRight
              aria-hidden="true"
              className="size-5 text-muted-foreground transition-transform group-hover:translate-x-1 group-hover:text-foreground"
            />
          </Link>
        </li>
      ))}
    </ul>
  );
}
