import type { Editor } from '@tiptap/react';
import { useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';

interface FloatingBoxProps {
  editor: Editor;
  /** Room for the box with its hints and an error, in pixels. */
  height: number;
  /** Enter in one of its fields. */
  onEnter: () => void;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Right under the selected words, or over them near the bottom of the window. It floats, so the
 * text and the page stay where they are (owner).
 */
function besideSelection({ view, state }: Editor, height: number): CSSProperties {
  const frame = view.dom.closest('[data-rich-text]')?.getBoundingClientRect();
  if (frame === undefined) return {};
  // Words scrolled out of a long text: at the text's edge.
  const within = (y: number) => Math.min(Math.max(y, frame.top), frame.bottom);
  const under = within(view.coordsAtPos(state.selection.to).bottom);
  if (under + height <= window.innerHeight) return { top: under - frame.top + 6 };
  return { bottom: frame.bottom - within(view.coordsAtPos(state.selection.from).top) + 6 };
}

/** The box of a tool that asks something. Not a form of its own: it is inside one. */
export function FloatingBox({ editor, height, onEnter, onClose, children }: FloatingBoxProps) {
  const [place] = useState(() => besideSelection(editor, height));
  return (
    <div
      style={place}
      className="absolute inset-x-2 z-10 flex flex-col gap-2 border border-foreground bg-background p-2.5 shadow-md"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
        // Enter in a field saves the whole form. On a file field it opens the choice of files.
        if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
        if (event.target.type === 'file') return;
        event.preventDefault();
        if (!event.nativeEvent.isComposing) onEnter();
      }}
    >
      {children}
    </div>
  );
}
