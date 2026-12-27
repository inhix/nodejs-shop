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
- An **image** in a text is a file staff uploaded here, named as `![Опис](texts/{id}-1200x800.jpg)`.
  A page finds it under `ASSETS_BASE_URL` and keeps room for it by the size in its name. An image
  from any other address is not shown. It needs a description, and a text has at most 10.
- The admin draws an image anew in the browser before it is uploaded: at most 1200 px wide, upright,
  as WebP (JPEG or PNG in Safari, which makes no WebP), without the file's hidden data. Storage
  refuses more than 1 MiB. The upload works as for product photos (ADR 0015).
- The texts of a product or category may show the same file in every language, each with its own
  description; the editor offers the photos the other languages have.
- No table lists these files. The nightly image sweep reads the texts and removes the files that
  none shows, after a day; a deleted product's or category's stay for 30 days. A save is refused
  when a new image's file is gone.
- The admin edits with **Tiptap** (MIT), which reads and writes with the same rules. A saved text is
  sent back unchanged until someone edits it.

## Consequences

- No migration, and older plain texts lose nothing; tests cover tables, quotes, indented lines and
  sizes such as `100*150*2`.
- A new kind of formatting has to be added in both places: the rules and the editor.
- In the editor an image stands between paragraphs, by Tiptap's image add-on; one written inside a
  sentence, a heading or a list moves out of it when the text is opened.
- Tiptap's packages must be updated together, to one version. It brings its own `marked`, which the
  editor does not use: it gets ours, with the shared rules.
- The product search indexes the stored text, so a link's address or an image's name can match a search
  as well.

## Alternatives considered

- **A table of the images in texts**: the sweep would be simpler, but every save would have to keep
  the table in step with the text.
- **HTML in the database**: every place that shows a text would have to clean it first.
- **Tiptap's JSON**: exact, but it needs a migration, and search, the API and the staff's helper
  would each have to learn it.
- **Lexical**: also free and well kept, but its Markdown support needs more code of our own.
- **A plain field with Markdown marks**: no dependency, but staff would have to learn the marks.
