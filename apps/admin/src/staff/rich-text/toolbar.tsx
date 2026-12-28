import type { PagePlaceholder } from '@shop/contracts';
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  FormField,
} from '@shop/ui';
import { useEditorState } from '@tiptap/react';
import type { Editor } from '@tiptap/react';
import {
  Bold,
  ChevronDown,
  Heading2,
  Heading3,
  ImagePlus,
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
import type { KeyboardEvent } from 'react';

import { FloatingBox } from './floating-box';
import { ImageBox } from './image-box';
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
  'image',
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
  image: ImagePlus,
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

const RUN: Readonly<Record<Exclude<Tool, 'link' | 'image'>, (editor: Editor) => void>> = {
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
  images: boolean;
  details: readonly PagePlaceholder[];
}

/** The buttons over a formatted text (#636): one stop for Tab, then the arrow keys. */
export function Toolbar({ editor, label, controls, disabled, images, details }: ToolbarProps) {
  const t = useTranslations('RichText');
  const tools: readonly Tool[] = images ? TOOLS : TOOLS.filter((tool) => tool !== 'image');
  const inserted = useRef(false);
  const [stop, setStop] = useState<Tool>('heading');
  /** The tool whose box is open. */
  const [asking, setAsking] = useState<'link' | 'image' | null>(null);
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

  const closeBox = () => {
    setAsking(null);
    editor?.view.focus();
  };
  // Back in the text, the link's box would only cover it. A photo's stays: it may be on its way.
  useEffect(() => {
    if (asking !== 'link' || editor === null) return;
    const close = () => {
      setAsking(null);
    };
    editor.on('focus', close);
    return () => {
      editor.off('focus', close);
    };
  }, [asking, editor]);

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = tools.indexOf(stop);
    const next = {
      ArrowRight: (at + 1) % tools.length,
      ArrowLeft: (at + tools.length - 1) % tools.length,
      Home: 0,
      End: tools.length - 1,
    }[event.key];
    const tool = next === undefined ? undefined : tools[next];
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
        {tools.map((tool) => {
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
              aria-expanded={tool === 'link' || tool === 'image' ? asking === tool : undefined}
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
                if (tool === 'link' || tool === 'image') {
                  if (asking === tool) closeBox();
                  else setAsking(tool);
                } else {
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
      {details.length > 0 && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              className="mx-1 mb-1 h-9 max-w-full gap-2 px-2.5 font-normal"
              aria-label={t('detailsLabel', { label })}
              disabled={disabled || editor === null}
            >
              {t('details')}
              <ChevronDown aria-hidden="true" className="text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-auto max-w-(--radix-dropdown-menu-content-available-width) min-w-(--radix-dropdown-menu-trigger-width) border border-foreground shadow-lg ring-0"
            // To the text and the word just put there, not back to the button.
            onCloseAutoFocus={(event) => {
              if (!inserted.current) return;
              inserted.current = false;
              event.preventDefault();
              editor?.view.focus();
            }}
          >
            {details.map((name) => (
              <DropdownMenuItem
                key={name}
                className="min-h-11 cursor-pointer px-2.5 text-base md:min-h-9 md:text-sm"
                onSelect={() => {
                  if (editor === null) return;
                  const text = `{{${name}}}`;
                  editor.chain().insertContent({ type: 'text', text }).run();
                  inserted.current = true;
                }}
              >
                {t(`detail.${name}`)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {asking === 'link' && !disabled && editor !== null && (
        <LinkBox editor={editor} controls={controls} onClose={closeBox} />
      )}
      {asking === 'image' && !disabled && editor !== null && (
        <ImageBox editor={editor} controls={controls} onClose={closeBox} />
      )}
    </div>
  );
}

interface LinkBoxProps {
  editor: Editor;
  controls: string;
  onClose: () => void;
}

/** Where the selected words lead. */
function LinkBox({ editor, controls, onClose }: LinkBoxProps) {
  const t = useTranslations('RichText');
  const { href } = editor.getAttributes('link');
  const [typed, setTyped] = useState(typeof href === 'string' ? href : '');
  const [wrong, setWrong] = useState(false);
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
    <FloatingBox editor={editor} height={190} onEnter={save} onClose={onClose}>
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
    </FloatingBox>
  );
}
