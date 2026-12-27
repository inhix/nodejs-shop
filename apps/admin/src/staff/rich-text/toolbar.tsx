import { Button, cn, FormField } from '@shop/ui';
import { useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/react';
import {
  Bold,
  Heading2,
  Heading3,
  Italic,
  Link,
  List,
  ListOrdered,
  Redo2,
  Undo2,
  Unlink,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';

import { linkHref } from './link-href';

const TOOLS = [
  'heading',
  'subheading',
  'bold',
  'italic',
  'bullets',
  'numbers',
  'link',
  'unlink',
  'undo',
  'redo',
] as const;
type Tool = (typeof TOOLS)[number];

const ICONS: Readonly<Record<Tool, LucideIcon>> = {
  heading: Heading2,
  subheading: Heading3,
  bold: Bold,
  italic: Italic,
  bullets: List,
  numbers: ListOrdered,
  link: Link,
  unlink: Unlink,
  undo: Undo2,
  redo: Redo2,
};

/** The tools that are on or off where the cursor is. */
const PRESSED: Partial<Record<Tool, (editor: Editor) => boolean>> = {
  heading: (editor) => editor.isActive('heading', { level: 2 }),
  subheading: (editor) => editor.isActive('heading', { level: 3 }),
  bold: (editor) => editor.isActive('bold'),
  italic: (editor) => editor.isActive('italic'),
  bullets: (editor) => editor.isActive('bulletList'),
  numbers: (editor) => editor.isActive('orderedList'),
};

const RUN: Readonly<Record<Exclude<Tool, 'link'>, (editor: Editor) => void>> = {
  heading: (editor) => editor.chain().toggleHeading({ level: 2 }).run(),
  subheading: (editor) => editor.chain().toggleHeading({ level: 3 }).run(),
  bold: (editor) => editor.chain().toggleBold().run(),
  italic: (editor) => editor.chain().toggleItalic().run(),
  bullets: (editor) => editor.chain().toggleBulletList().run(),
  numbers: (editor) => editor.chain().toggleOrderedList().run(),
  unlink: (editor) => editor.chain().extendMarkRange('link').unsetLink().run(),
  undo: (editor) => editor.chain().undo().run(),
  redo: (editor) => editor.chain().redo().run(),
};

interface ToolbarProps {
  /** `null` until the browser has started it. */
  editor: Editor | null;
  /** The field's label, so two editors on a page are told apart. */
  label: string;
  /** The text's id. */
  controls: string;
  disabled: boolean;
}

/** The buttons over a formatted text (#636): one stop for Tab, then the arrow keys. */
export function Toolbar({ editor, label, controls, disabled }: ToolbarProps) {
  const t = useTranslations('RichText');
  const [stop, setStop] = useState<Tool>('heading');
  const [linking, setLinking] = useState(false);
  const state = useEditorState({
    editor,
    selector: ({ editor: now }) =>
      now === null
        ? null
        : {
            pressed: TOOLS.filter((tool) => PRESSED[tool]?.(now) === true),
            off: TOOLS.filter(
              (tool) =>
                (tool === 'undo' && !now.can().undo()) ||
                (tool === 'redo' && !now.can().redo()) ||
                (tool === 'unlink' && !now.isActive('link')) ||
                (tool === 'link' && now.state.selection.empty && !now.isActive('link')),
            ),
          },
  });

  const closeLink = () => {
    setLinking(false);
    editor?.view.focus();
  };
  // Back in the text, the box would only cover it.
  useEffect(() => {
    if (!linking || editor === null) return;
    const close = () => {
      setLinking(false);
    };
    editor.on('focus', close);
    return () => {
      editor.off('focus', close);
    };
  }, [linking, editor]);

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = TOOLS.indexOf(stop);
    const next = {
      ArrowRight: (at + 1) % TOOLS.length,
      ArrowLeft: (at + TOOLS.length - 1) % TOOLS.length,
      Home: 0,
      End: TOOLS.length - 1,
    }[event.key];
    const tool = next === undefined ? undefined : TOOLS[next];
    if (tool === undefined) return;
    event.preventDefault();
    setStop(tool);
    event.currentTarget.querySelector<HTMLElement>(`[data-tool="${tool}"]`)?.focus();
  };

  return (
    <div className="border-b border-input">
      <div
        role="toolbar"
        aria-label={t('toolbar', { label })}
        aria-controls={controls}
        className="flex flex-wrap gap-0.5 p-1"
        onKeyDown={move}
      >
        {TOOLS.map((tool) => {
          const Icon = ICONS[tool];
          // Not `disabled`: the button would lose the focus and leave the arrow keys' row.
          const off = disabled || (state?.off.includes(tool) ?? true);
          const pressed = state?.pressed.includes(tool) ?? false;
          return (
            <Button
              key={tool}
              type="button"
              variant="ghost"
              size="icon"
              data-tool={tool}
              title={t(tool)}
              aria-label={t(tool)}
              aria-pressed={tool in PRESSED ? pressed : undefined}
              aria-expanded={tool === 'link' ? linking : undefined}
              aria-disabled={off}
              tabIndex={tool === stop ? 0 : -1}
              className={cn(
                'aria-disabled:opacity-50',
                pressed &&
                  'bg-foreground text-background hover:bg-foreground hover:text-background',
              )}
              // The text keeps the focus and what is selected in it.
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={() => {
                setStop(tool);
                if (editor === null || off) return;
                if (tool === 'link' && !linking) setLinking(true);
                else if (tool === 'link') closeLink();
                else {
                  RUN[tool](editor);
                  // Tiptap's own `focus()` waits a frame, and the first letters would be lost.
                  editor.view.focus();
                }
              }}
            >
              <Icon aria-hidden="true" />
            </Button>
          );
        })}
      </div>
      {linking && !disabled && editor !== null && (
        <LinkBox editor={editor} controls={controls} onClose={closeLink} />
      )}
    </div>
  );
}

interface LinkBoxProps {
  editor: Editor;
  controls: string;
  onClose: () => void;
}

/** Room for the box with its hint and an error, in pixels. */
const LINK_BOX_HEIGHT = 190;

/**
 * Right under the selected words, or over them near the bottom of the window. It floats, so the
 * text and the page stay where they are (owner).
 */
function besideSelection({ view, state }: Editor): CSSProperties {
  const frame = view.dom.closest('[data-rich-text]')?.getBoundingClientRect();
  if (frame === undefined) return {};
  // Words scrolled out of a long text: at the text's edge.
  const within = (y: number) => Math.min(Math.max(y, frame.top), frame.bottom);
  const under = within(view.coordsAtPos(state.selection.to).bottom);
  if (under + LINK_BOX_HEIGHT <= window.innerHeight) return { top: under - frame.top + 6 };
  return { bottom: frame.bottom - within(view.coordsAtPos(state.selection.from).top) + 6 };
}

/** Where the selected words lead. Not a form of its own: it is inside one. */
function LinkBox({ editor, controls, onClose }: LinkBoxProps) {
  const t = useTranslations('RichText');
  const { href } = editor.getAttributes('link');
  const [typed, setTyped] = useState(typeof href === 'string' ? href : '');
  const [wrong, setWrong] = useState(false);
  const [place] = useState(() => besideSelection(editor));
  const address = useRef<HTMLInputElement>(null);
  useEffect(() => {
    address.current?.focus({ preventScroll: true });
  }, []);
  const save = () => {
    const to = linkHref(typed);
    if (to === undefined) {
      setWrong(true);
      return;
    }
    editor.chain().extendMarkRange('link').setLink({ href: to }).run();
    onClose();
  };
  return (
    <div
      style={place}
      className="absolute inset-x-2 z-10 flex flex-col gap-2 border border-foreground bg-background p-2.5 shadow-md"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
        // Enter in a field saves the whole form.
        if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
        event.preventDefault();
        if (!event.nativeEvent.isComposing) save();
      }}
    >
      <FormField
        name={`${controls}-link`}
        label={t('address')}
        hint={t('addressHint')}
        error={wrong ? t('addressWrong') : undefined}
        value={typed}
        autoComplete="off"
        ref={address}
        onChange={(event) => {
          setTyped(event.target.value);
          setWrong(false);
        }}
      />
      <div className="flex gap-2">
        <Button type="button" onClick={save}>
          {t('addLink')}
        </Button>
        <Button type="button" variant="outline" onClick={onClose}>
          {t('cancel')}
        </Button>
      </div>
    </div>
  );
}
