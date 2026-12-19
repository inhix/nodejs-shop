import { cn } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { Link } from '../i18n/navigation';
import type { CategoryNode } from './category-tree';

function MenuLink({ href, active, label }: { href: string; active: boolean; label: string }) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'block rounded-md px-2 py-1 hover:bg-muted',
        active && 'bg-muted font-semibold',
      )}
    >
      {label}
    </Link>
  );
}

function Level({ nodes, activeSlug }: { nodes: CategoryNode[]; activeSlug?: string }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {nodes.map((node) => (
        <li key={node.id}>
          <MenuLink
            href={`/catalog/${node.slug}`}
            active={node.slug === activeSlug}
            label={node.name}
          />
          {node.children.length > 0 && (
            <div className="ml-3 border-l pl-2">
              <Level nodes={node.children} activeSlug={activeSlug} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * The category menu. `tree` is `null` when the categories could not be loaded: "All products"
 * still works, and a short note says the rest is missing instead of the menu vanishing.
 */
export function CategoryMenu({
  tree,
  activeSlug,
}: {
  tree: CategoryNode[] | null;
  activeSlug?: string;
}) {
  const t = useTranslations('Catalog');
  return (
    <nav aria-label={t('categories')} className="flex flex-col gap-0.5 text-sm">
      <MenuLink href="/catalog" active={activeSlug === undefined} label={t('allProducts')} />
      {tree === null ? (
        <p role="status" className="px-2 py-1 text-muted-foreground">
          {t('categoriesUnavailable')}
        </p>
      ) : (
        <Level nodes={tree} activeSlug={activeSlug} />
      )}
    </nav>
  );
}
