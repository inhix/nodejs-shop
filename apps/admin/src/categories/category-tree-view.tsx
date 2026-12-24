'use client';

import type { AdminCategoryListItem } from '@shop/contracts';
import { Alert, AlertDescription, Button } from '@shop/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';

import { SmallImage } from '../images/small-image';
import { WHOLE_ROW } from '../staff/whole-row';
import { moveCategory } from './category-order-actions';
import type { CategoryOrderState } from './category-order-state';
import { categoryTree, MOVES } from './category-tree';
import type { CategoryNode } from './category-tree';

/** Every category with its subcategories under it, and buttons that change their order (#442). */
export function CategoryTreeView({ items }: { items: readonly AdminCategoryListItem[] }) {
  const t = useTranslations('Categories');
  const [state, run, pending] = useActionState(moveCategory, {});
  return (
    <div className="flex flex-col gap-4">
      {/* Always there, so a screen reader hears the result when it appears. */}
      <div aria-live="polite" className="empty:hidden">
        <OrderResult state={state} />
      </div>
      <form action={run} aria-label={t('tree')}>
        <CategoryLevel nodes={categoryTree(items)} pending={pending} top />
      </form>
    </div>
  );
}

function CategoryLevel({
  nodes,
  pending,
  top = false,
}: {
  nodes: readonly CategoryNode[];
  pending: boolean;
  top?: boolean;
}) {
  return (
    <ul className={top ? 'divide-y border-y' : 'ml-4 border-l pl-4 sm:ml-6'}>
      {nodes.map((node) => (
        <li key={node.category.id} className="py-1">
          <CategoryRow
            node={node}
            pending={pending}
            first={node === nodes[0]}
            last={node === nodes.at(-1)}
          />
          {node.children.length > 0 && <CategoryLevel nodes={node.children} pending={pending} />}
        </li>
      ))}
    </ul>
  );
}

interface CategoryRowProps {
  node: CategoryNode;
  pending: boolean;
  first: boolean;
  last: boolean;
}

function CategoryRow({ node, pending, first, last }: CategoryRowProps) {
  const t = useTranslations('Categories');
  const { id, name, imageUrl } = node.category;
  const atEdge = { up: first, down: last };
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2 ${WHOLE_ROW.row}`}
    >
      <div className="flex min-w-0 items-center gap-3">
        <SmallImage src={imageUrl} className="size-10" />
        <div className="min-w-0 text-sm">
          <Link
            href={`/categories/${id}`}
            className={`font-medium text-primary underline-offset-4 hover:underline ${WHOLE_ROW.link}`}
          >
            {name.uk}
          </Link>
          <div className="text-muted-foreground">
            {name.en === undefined ? <em>{t('noEnglish')}</em> : <span lang="en">{name.en}</span>} ·{' '}
            {t('products', { count: node.totalProducts })}
          </div>
        </div>
      </div>
      {/* An only child has nowhere to go. */}
      {!(first && last) && (
        <div className={`flex gap-2 ${WHOLE_ROW.above}`}>
          {MOVES.map((move) => (
            <Button
              key={move}
              type="submit"
              name="move"
              value={`${move}:${id}`}
              variant="outline"
              // Not `disabled`: that would drop the keyboard's place when a category reaches the edge.
              aria-disabled={atEdge[move] || pending}
              aria-label={t(`${move}Name`, { name: name.uk })}
              className="aria-disabled:opacity-50"
              onClick={(event) => {
                if (atEdge[move] || pending) event.preventDefault();
              }}
            >
              {t(move)}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function OrderResult({ state }: { state: CategoryOrderState }) {
  const t = useTranslations('Categories');
  const { problem, moved, edge } = state;
  if (problem !== undefined) {
    return (
      <Alert role="note" variant="destructive">
        <AlertDescription>{t(`problems.${problem}`)}</AlertDescription>
      </Alert>
    );
  }
  if (moved === undefined && edge === undefined) return null;
  return (
    <Alert role="note">
      <AlertDescription>
        {moved === undefined ? t('edge', { name: edge ?? '' }) : t('moved', { ...moved })}
      </AlertDescription>
    </Alert>
  );
}
