# Make a release

A release is a commit on `main` with a version number and notes (ADR 0042). The real shop's private copy
takes it over from there (ADR 0043). Making one deploys nothing.

## Once

On GitHub: **Settings → General → Releases → Enable release immutability**. A published version can then
never be moved to other code.

## Each time

1. **Actions → Release → Run workflow**, on `main`. Leave `auto`, or choose which number goes up:

   | Number | When | Example |
   |---|---|---|
   | last | only fixes | `v1.4.0` → `v1.4.1` |
   | middle | something new in the shop | `v1.4.1` → `v1.5.0` |
   | first | you decide; `v1.0.0` is for the day the shop opens | `v0.9.0` → `v1.0.0` |

2. Open the draft under **Releases** and read it. Correct it if you know better than the script.
3. **Publish release.** This sets the version's tag.

The workflow stops with a reason if a check has not passed on that commit, if there is already a draft,
or if nothing has changed. To see the notes without making anything, run `pnpm release:notes` after
`git fetch --tags`.

## "Going back is safe"

Going back means starting the version before on the database as it is now, one release at most.
The script says "not safe" for:

- a database change that is not on its short list of harmless ones, such as a new table or a new optional
  column;
- a new kind of event, which an older worker would lose without an error;
- a PR title with `!`, such as `feat(orders)!: ...`. Use it for anything the script cannot see, for
  example a changed event payload or a new meaning of an existing value.

If going back is not safe and something is wrong, the fix is a new release.
