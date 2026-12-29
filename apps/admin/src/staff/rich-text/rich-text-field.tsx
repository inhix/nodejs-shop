'use client';

import { withoutInvisible } from '@shop/contracts';
import type { PagePlaceholder } from '@shop/contracts';
import { cn, Label } from '@shop/ui';
import { RICH_TEXT_CLASS } from '@shop/ui/rich-text';
import { EditorContent, useEditor } from '@tiptap/react';
import type { Editor } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';

import { richTextExtensions } from './extensions';
import { Toolbar } from './toolbar';
import { StaffRichText, useImagesUrl } from './staff-rich-text';
import { withImagesApart } from './text-image';

interface RichTextFieldProps {
  name: string;
  label: string;
  /** Markdown. */
  defaultValue: string;
  error?: string;
  hint?: string;
  lang?: string;
  /** While the form is being saved. */
  disabled: boolean;
  /** Whether photos can be added. */
  images?: boolean;
  /** The seller's details that can be put in the text, as `{{sellerPhone}}` (ADR 0053). */
  details?: readonly PagePlaceholder[];
}

/** The text as it is stored, without the empty lines around it. */
function written(editor: Editor): string {
  return withoutInvisible(editor.getMarkdown()).replace(/^(?:\s|&nbsp;)+|(?:\s|&nbsp;)+$/g, '');
}

/**
 * One labelled text with formatting (#636), as `TextAreaField` is for a plain one. The form sends
 * the hidden input. It holds the text as it was saved until someone changes it, so opening a page
 * and saving it never rewrites a text.
 */
export function RichTextField({
  name,
  label,
  defaultValue,
  error,
  hint,
  lang,
  disabled,
  images = true,
  details = [],
}: RichTextFieldProps) {
  const id = `field-${name}`;
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ');
  const imagesUrl = useImagesUrl();
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(defaultValue);
  const [extensions] = useState(() => richTextExtensions(imagesUrl));
  const editor = useEditor({
    extensions,
    content: withImagesApart(defaultValue),
    contentType: 'markdown',
    editable: !disabled,
    // The server sends the text itself; the editor takes its place in the browser.
    immediatelyRender: false,
    onUpdate: ({ editor: changed }) => {
      setValue(written(changed));
    },
    editorProps: {
      attributes: {
        id,
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-labelledby': `${id}-label`,
        ...(described !== '' && { 'aria-describedby': described }),
        ...(error !== undefined && { 'aria-invalid': 'true' }),
        ...(lang !== undefined && { lang }),
        class: cn(RICH_TEXT_CLASS, 'min-h-28 whitespace-pre-wrap px-2.5 py-1.5 outline-none'),
      },
    },
  });

  // What was saved comes back from the server. A colleague's text can come too, when another form on
  // the page loads it again: it must not take the place of what is being typed (#763).
  const [given, setGiven] = useState(defaultValue);
  if (given !== defaultValue) {
    setGiven(defaultValue);
    if (value === given) setValue(defaultValue);
  }

  useEffect(() => {
    const field = input.current;
    if (editor === null || field === null) return;
    /** Shows a text that did not come from the editor; undo brings the old one back. */
    const show = () => {
      if (field.value === written(editor)) return;
      editor.commands.setContent(withImagesApart(field.value), {
        contentType: 'markdown',
        emitUpdate: false,
      });
      setValue(field.value);
    };
    field.addEventListener('input', show);
    return () => {
      field.removeEventListener('input', show);
    };
  }, [editor]);

  // For the preview of the search result, which reads the form.
  useEffect(() => {
    input.current?.dispatchEvent(new Event('input', { bubbles: true }));
  }, [value]);

  return (
    <div data-rich-text-field className="flex flex-col gap-1.5">
      <Label id={`${id}-label`} onClick={() => editor?.view.focus()}>
        {label}
      </Label>
      <input ref={input} type="hidden" name={name} value={value} />
      <div
        data-rich-text
        className={cn(
          'relative border border-input focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50',
          error !== undefined && 'border-destructive',
          disabled && 'opacity-50',
        )}
      >
        {/* Started again with the editor: Tiptap would tell the first one only of a change. */}
        <Toolbar
          key={editor === null ? 'waiting' : 'ready'}
          editor={editor}
          label={label}
          controls={id}
          disabled={disabled}
          images={images}
          details={details}
        />
        <div className="max-h-96 overflow-y-auto">
          {editor === null ? (
            <div lang={lang} className="min-h-28 px-2.5 py-1.5">
              <StaffRichText text={value} heading={2} />
            </div>
          ) : (
            <EditorContent editor={editor} />
          )}
        </div>
      </div>
      {hint !== undefined && (
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          {hint}
        </p>
      )}
      {error !== undefined && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
