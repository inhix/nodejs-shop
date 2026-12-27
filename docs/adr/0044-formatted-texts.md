# 0044. Formatted texts as Markdown, written with Tiptap

- Status: Accepted
- Date: 2026-12-27

## Context

Staff write category texts and product descriptions as plain paragraphs. The owner wants headings,
bold, lists and links in them, written in an editor with buttons (#636). The texts already written
must stay as they are, and a text must never be able to run code on a page.

## Decision

- Texts are stored as **Markdown** in the fields there are. Only headings, subheadings, bold,
  italic, lists and links count; every other mark stays in the text as it was typed.
- `@shop/ui/rich-text` holds those rules. The shop turns a text into React elements, never into
  HTML, and gives search engines its words without the marks.
- The admin edits with **Tiptap** (MIT), which reads and writes with the same rules. A saved text is
  sent back unchanged until someone edits it.

## Consequences

- No migration, and older plain texts lose nothing; tests cover tables, quotes, indented lines and
  sizes such as `100*150*2`.
- A new kind of formatting has to be added in both places: the rules and the editor.
- Tiptap's packages must be updated together, to one version. It brings its own `marked`, which the
  editor does not use: it gets ours, with the shared rules.
- The product search indexes the stored text, so a link's address can match a search as well.

## Alternatives considered

- **HTML in the database**: every place that shows a text would have to clean it first.
- **Tiptap's JSON**: exact, but it needs a migration, and search, the API and the staff's helper
  would each have to learn it.
- **Lexical**: also free and well kept, but its Markdown support needs more code of our own.
- **A plain field with Markdown marks**: no dependency, but staff would have to learn the marks.
