'use client';

import {
  closestCenter,
  DndContext,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type {
  Announcements,
  CollisionDetection,
  DragEndEvent,
  DraggableSyntheticListeners,
} from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { cn } from '@shop/ui';
import type { ReactNode } from 'react';

/** A mouse drags after this many pixels; less is a click. */
const MOUSE = { activationConstraint: { distance: 8 } };
/** A finger holds this long first; moving sooner scrolls the page. */
const TOUCH = { activationConstraint: { delay: 250, tolerance: 8 } };

/**
 * dnd-kit's own words are English and about its keyboard mode, which is not used: a list has
 * buttons for that, and its page says what each move came to.
 */
const nothing = () => undefined;
const SILENT = {
  announcements: {
    onDragStart: nothing,
    onDragOver: nothing,
    onDragEnd: nothing,
    onDragCancel: nothing,
  } satisfies Announcements,
  screenReaderInstructions: { draggable: '' },
};

/**
 * The place under the finger or cursor. The middle of what is dragged would need a tall item, such
 * as a category with many subcategories, to go much further than it looks. Beyond the list, the
 * nearest place.
 */
const underPointer: CollisionDetection = (args) => {
  const under = pointerWithin(args);
  return under.length > 0 ? under : closestCenter(args);
};

interface SortableListProps {
  /** Tells lists on one page apart. */
  id: string;
  /** The items' IDs in the order shown. */
  ids: readonly string[];
  /** An item was dropped before another, or last (`null`). */
  onDrop: (id: string, beforeId: string | null) => void;
  /** The list itself, with a `SortableItem` for each ID. */
  children: ReactNode;
}

/** A vertical list whose items are dragged into a new order (#450): with a mouse, or by holding. */
export function SortableList({ id, ids, onDrop, children }: SortableListProps) {
  const sensors = useSensors(useSensor(MouseSensor, MOUSE), useSensor(TouchSensor, TOUCH));
  const drop = ({ active, over }: DragEndEvent) => {
    if (over === null || over.id === active.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    // Moving down, it lands after the item it is over.
    onDrop(String(active.id), (from < to ? ids[to + 1] : ids[to]) ?? null);
  };
  return (
    <DndContext
      id={id}
      sensors={sensors}
      collisionDetection={underPointer}
      modifiers={[({ transform }) => ({ ...transform, x: 0 })]}
      accessibility={SILENT}
      onDragStart={ignoreClicks}
      onDragEnd={(event) => {
        heedClicks();
        drop(event);
      }}
      onDragCancel={heedClicks}
    >
      <SortableContext items={[...ids]} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  );
}

interface SortableItemProps {
  id: string;
  disabled: boolean;
  className?: string;
  /** Draws the item; `handle` goes on the part that is held. */
  children: (handle: DraggableSyntheticListeners) => ReactNode;
}

export function SortableItem({ id, disabled, className, children }: SortableItemProps) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled,
  });
  return (
    <li
      ref={setNodeRef}
      style={{
        transform: transform === null ? undefined : `translate3d(0, ${String(transform.y)}px, 0)`,
        transition,
      }}
      className={cn(
        className,
        'motion-reduce:transition-none!',
        isDragging && 'relative z-20 bg-background shadow-lg',
      )}
    >
      {children(listeners)}
    </li>
  );
}

/** For the held part: no text selection, and no link menu when a finger rests on it. */
export const HELD = 'touch-manipulation select-none [-webkit-touch-callout:none]';

/** Letting go over the row's link is a click for the browser: it must not open the page. */
const stop = (event: Event) => {
  event.preventDefault();
};
function ignoreClicks() {
  window.addEventListener('click', stop, { capture: true });
}
function heedClicks() {
  // The click comes right after the drop.
  setTimeout(() => {
    window.removeEventListener('click', stop, { capture: true });
  }, 50);
}
