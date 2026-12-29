---
name: ui-changes
description: Apply a UI change request exported by the DZ UI Editor Chrome extension (tools/ui-editor). Use when the user runs /ui-changes, or pastes or points to text starting "UI change request (dz-ui-editor)" or a dz-ui-changes-*.md file.
---

# Apply a DZ UI Editor change request

## Find the request
1. If the user pasted a request or gave a path, use that.
2. Otherwise take the newest export: `ls -t dz-ui-changes-*.md ~/Downloads/dz-ui-changes-*.md 2>/dev/null | head -1`.
   - macOS may block reading `~/Downloads`. If it does, ask the user to paste the request or move the file into the repo.
3. Say which file you're using and how many changes it has. If the file is more than a day old, ask before applying it.

## Format
```
UI change request (dz-ui-editor) · localhost:8000 · 2026-12-29 · apply with the ui-changes skill

## /football/playoff-matchups                ← page URL path
1. DELETE `#pm-board > p.pm-banner` {href="/x"} "Seeded from the current…" [only ≤393px]
   text → "New" · classes +foo −bar · font-size → 16px · href → "/y" · css `order: -1`
   note: free-text instruction from the user
   src: scripts/primary/playoff-matchups.js:454,456 · styles/primary/playoff-matchups.css:61
```
- **Line 1** has the action, a CSS selector that is unique on the live page, notable attributes, the current text (truncated) and an optional scope.
- **Edit line**: each `→` value is what the user wants. The current value is whatever the source has now.
- **note:** an instruction, with the same weight as the fields.
- **src:** greps of what the browser loaded for the element's id, classes, `data-*` attributes and text, plus the matching CSS rules. They point at the right code but can include unrelated matches. `page html` means the view template served at that path.
  - `data-driven`: the text isn't in any loaded source, so it comes from JSON or an API. Change the template or render code, not the data.
  - `couldn't read`: those files weren't searched. Grep them yourself.

## Apply
- **Locate.** Map URL → view through `server.py` routes / `vercel.json` rewrites. Templates are in `views/`, CSS in `styles/`, JS in `scripts/` or inline `<script>`. Many elements are built by JS render functions, so start from `src:`, then search the selector's classes and the text. If an element can't be pinned down, check the live page rather than guessing.
- **DELETE** removes the feature, not just the node. Delete the markup or the code that renders it. Then grep the repo for its id, classes and `data-*` attributes, and remove every listener, lookup, piece of state, fetch, helper and CSS rule left without a target. Keep anything still used elsewhere. No dead code, and no null-ref crashes from removed nodes.
- **EDIT** the source that produces the value (template, render function, stylesheet), not an inline style, unless the element is authored that way. Use `styles/theme.css` tokens over raw colors and sizes.
- **Scope** `[only ≤Npx]` means mobile only: use the site's existing mobile breakpoint nearest N. `[only >Npx]` is the inverse. No tag means all widths and no media query.
- **Repo rules:**
  - New `/api` or page routes also go in `server.py`.
  - Filters follow the `filters` skill.

## Finish
1. **Verify.** Load each affected page on the local server, at the scoped width for mobile changes. Check that it renders and the console has no new errors.
2. **Report** one line per change: what changed, plus the files you touched. Then list anything skipped or ambiguous.
3. **Delete the export file** once everything is applied. Keep it if anything was skipped.
