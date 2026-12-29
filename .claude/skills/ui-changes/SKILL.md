---
name: ui-changes
description: Apply a UI change request exported by the DZ UI Editor Chrome extension (tools/ui-editor). Use when the user runs /ui-changes, or pastes or points to a "# UI change request — dynast-z" prompt or a dz-ui-changes-*.md file.
---

# Apply a DZ UI Editor change request

1. **Get the request.**
   - If the user pasted it, or gave a file path as an argument, use that.
   - Otherwise read the newest export: `ls -t ~/Downloads/dz-ui-changes-*.md | head -1`.
   - Say which file you're using and how many changes it has. If the file is more than a day old, ask before applying it.
2. **Follow its "How to apply" section exactly.** It covers deletes, edits, scope and notes.
   - Work page by page.
   - For each change, confirm the element in source before editing it. Use the source hints first, then the selector and text.
   - Hints are greps of what the browser loaded. They point at the right files but can include unrelated matches on generic class names.
3. **Deletes remove the whole feature, not just the node.**
   - After removing markup or a render call, grep the repo for the element's id, classes and `data-*` attributes.
   - Remove listeners, lookups, state, fetches and CSS that no longer have a target.
   - Keep anything still used elsewhere.
4. **Respect repo rules.**
   - New `/api` or page routes also go in `server.py`.
   - Filters follow the `filters` skill.
   - Colors come from `styles/theme.css` tokens.
5. **Verify.** Load each affected page on the local server, at the captured viewport width for mobile-scoped changes. Check that it renders and the console has no new errors.
6. **Report** one line per change: what changed, plus the files you touched. Then list anything skipped or ambiguous.
