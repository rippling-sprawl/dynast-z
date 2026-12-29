# DZ UI Editor (local)

Chrome extension for queueing UI deletes/edits on the local dev server and
exporting them as one prompt for Claude Code. Runs only on `http://localhost`
and `http://127.0.0.1` (any port), with no extension permissions. `tools/` is in
`.vercelignore`, so none of this ships.

## Install
1. `chrome://extensions` → enable **Developer mode** → **Load unpacked** → pick `tools/ui-editor/`.
2. Pin it. After editing the extension's files, hit ↻ on its card and reload the page.

## Use
- **Toggle**: toolbar icon or **Alt/Option+Shift+E**. Stays on across reloads in that tab.
- **Hover**: highlights the topmost element (dashed box = the next one under it).
  **↑/↓**, `[`/`]` or **Alt+scroll** cycle through everything stacked under the
  cursor, covering parents and overlapping siblings. **Click** or **Enter** selects.
- **Devtools device mode** has no hover: tap selects the topmost element, then
  retarget with the dialog's *Target* breadcrumb or *Overlapping* chips (hovering a chip outlines it).
- **Dialog**: Edit (text, classes, styles, common attributes, extra CSS) or
  Delete, plus a scope (all widths / ≤ current width / > current width) and a
  free-text note. Edits preview live. Delete fades while the dialog is open and hides once added.
- **Panel** (bottom-left): the queue. Click an item to reopen it, × to drop it.
  **Pause** lets you use the page normally (e.g. open a menu) and then resume picking.
- **Submit**: copies the prompt and writes `dz-ui-changes-<time>.md` into the
  project root (gitignored). The first Submit asks you to pick the folder: choose
  the `dynast-z` repo root. The **📁** button shows the current folder and lets you
  change it. Chrome keeps the choice, and may ask once per visit to re-allow
  access (choose "Allow on every visit" to stop that). With no folder set, it falls
  back to a download. In a new Claude Code session run `/ui-changes`, which reads
  the newest export, or paste the prompt.
- Turning the editor off reverts every preview. The queue lives in the page
  origin's `localStorage`, so it spans pages and reloads until you **Clear**.

## Source hints
The extension can't read the repo, so for each change it greps what the page
loaded (same-origin JS and the served HTML, including inline scripts) for the
element's id, classes, `data-*` attributes and text, and lists the CSS rules that
match it. These hints are what let Claude remove the JS behind a deleted element.
If the text isn't found anywhere, the prompt marks it data-driven. Files the
server failed to send are listed as `couldn't read`, not silently skipped.

## Export format
The export is deliberately terse (about 30 tokens of header, then 2–4 lines per
change): selector, current text, the target values, the note, and `file:line`
pointers. The rules for applying it (delete the JS behind removed elements,
use theme tokens, how scope maps to breakpoints) live in
`.claude/skills/ui-changes/SKILL.md`, so they aren't repeated in every export.
