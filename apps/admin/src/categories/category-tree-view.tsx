'use client';

import type { DraggableSyntheticListeners } from '@dnd-kit/core';
import type { AdminCategoryListItem } from '@shop/contracts';
import { Alert, AlertDescription, Button } from '@shop/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Fragment, startTransition, useActionState, useOptimistic } from 'react';

import { SmallImage } from '../images/small-image';
import { TRANSLATIONS } from '../staff/languages';
import { MOVES, pressOf, withDrop } from '../staff/list-order';
import { HELD, SortableItem, SortableList } from '../staff/sortable-list';
import { WHOLE_ROW } from '../staff/whole-row';
import { moveCategory } from './category-order-actions';
import type { CategoryOrderState } from './category-order-state';
import { categoryTree } from './category-tree';
import type { CategoryNode } from './category-tree';

/** Every category with its subcategories under it; dragging or buttons change the order (#442). */
export function CategoryTreeView({ items }: { items: readonly AdminCategoryListItem[] }) {
  const t = useTranslations('Categories');
  const [state, run, pending] = useActionState(moveCategory, {});
  const [shown, showDrop] = useOptimistic(items, withDrop<AdminCategoryListItem>);
  const drop = (id: string, beforeId: string | null) => {
    const form = new FormData();
    form.set('move', pressOf({ id, beforeId }));
    startTransition(() => {
      showDrop({ id, beforeId });
      run(form);
    });
  };
  return (
    <div className="flex flex-col gap-4">
      {/* Always there, so a screen reader hears the result when it appears. */}
      <div aria-live="polite" className="empty:hidden">
        <OrderResult state={state} />
      </div>
      <form action={run} aria-label={t('tree')}>
        <CategoryLevel nodes={categoryTree(shown)} pending={pending} onDrop={drop} />
      </form>
    </div>
  );
}

interface CategoryLevelProps {
  nodes: readonly CategoryNode[];
  /** The parent; the top level without it. */
  parentId?: string;
  pending: boolean;
  onDrop: (id: string, beforeId: string | null) => void;
}

/** The subcategories of one parent: a list of its own, so nothing is dropped into another one. */
function CategoryLevel({ nodes, parentId, pending, onDrop }: CategoryLevelProps) {
  return (
    <SortableList
      id={parentId ?? 'top'}
      ids={nodes.map((node) => node.category.id)}
      onDrop={onDrop}
    >
      <ul className={parentId === undefined ? 'divide-y border-y' : 'ml-4 border-l pl-4 sm:ml-6'}>
        {nodes.map((node) => (
          <SortableItem
            key={node.category.id}
            id={node.category.id}
            disabled={pending || nodes.length === 1}
            className="py-1"
          >
            {(handle) => (
              <>
                <CategoryRow
                  node={node}
                  pending={pending}
                  first={node === nodes[0]}
                  last={node === nodes.at(-1)}
                  handle={handle}
                />
                {node.children.length > 0 && (
                  <CategoryLevel
                    nodes={node.children}
                    parentId={node.category.id}
                    pending={pending}
                    onDrop={onDrop}
                  />
                )}
              </>
            )}
          </SortableItem>
        ))}
      </ul>
    </SortableList>
  );
}

interface CategoryRowProps {
  node: CategoryNode;
  pending: boolean;
  first: boolean;
  last: boolean;
  /** What makes the row the part that is held to drag. */
  handle: DraggableSyntheticListeners;
}

function CategoryRow({ node, pending, first, last, handle }: CategoryRowProps) {
  const t = useTranslations('Categories');
  const { id, name, imageUrl, imageCopies } = node.category;
  const atEdge = { up: first, down: last };
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2 ${WHOLE_ROW.row} ${HELD}`}
      {...handle}
    >
      <div className="flex min-w-0 items-center gap-3">
        <SmallImage url={imageUrl} copies={imageCopies} drawnWidth="40px" className="size-10" />
        <div className="min-w-0 text-sm">
          <Link
            href={`/categories/${id}`}
            // The browser's own dragging of links would get in the way.
            draggable={false}
            className={`font-medium text-primary underline-offset-4 hover:underline ${WHOLE_ROW.link}`}
          >
            {name.uk}
          </Link>
          <div className="text-muted-foreground">
            {TRANSLATIONS.map((language) => (
              <Fragment key={language}>
                {name[language] === undefined ? (
                  <em>{t(`noName.${language}`)}</em>
                ) : (
                  <span lang={language}>{name[language]}</span>
                )}{' '}
                ·{' '}
              </Fragment>
            ))}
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
