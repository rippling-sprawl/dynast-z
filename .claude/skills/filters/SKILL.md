---
name: filters
description: >-
  House rules for building or changing any filter control in dynast-z — a
  dropdown, chip row, segmented toggle, team/week/season picker, search-plus-
  facets bar, or any control that narrows what a table, list, chart or board
  shows. Filters are always custom UI (never a native <select>, <datalist>,
  radio group or checkbox list), and default to multi-select. Use this whenever
  adding a filter to a page, editing an existing one, converting a native
  select, or reviewing filter markup/JS/CSS — even if the request only says
  "let me narrow by X", "add a dropdown for Y" or "filter the table".
---

# Filters

Two rules, then the patterns that satisfy them.

1. **Custom UI, never native.** No `<select>`, `<option>`, `<datalist>`,
   `<input type="radio">` or `<input type="checkbox">` for a filter. A native
   control cannot be styled to match the `.dd-btn` trigger across browsers, and
   a row of filters has to read as one set of controls first.
2. **Multi-select unless single is clearly right.** When in doubt, let the user
   pick more than one. Single-select is only correct when picking two values is
   meaningless or contradictory (see the decision list below). "Usually people
   pick one" is not a reason — the multi control still lets them pick one.

If you are editing a page that already has a native filter, convert it as part
of the change and say so in your summary. Native `<select>` inside a *form that
saves data* (e.g. an admin field) is not a filter and is out of scope.

## Single or multi?

Choose **single** only when one of these holds:

- The values are mutually exclusive by meaning: a sort order, a view mode, a
  scoring format, a date range preset ("Last 5 seasons" vs "All seasons").
- The page computes against exactly one subject: one team's schedule, one
  week's slate, one player's logs.
- The control is a toggle between two or three states (AFC / NFC / All) where
  "both" is already the "All" option.

Everything else — positions, teams in a table, finishes, bet types, books,
sports, statuses, tags, results, weeks in a table — is **multi**.

## Which control

Reuse what exists before writing anything new.

| Need | Control | Where it lives |
|---|---|---|
| Multi, ≤ ~10 short values | **Chip row** | Pattern below (reference: SRS finish chips) |
| Multi, long list or long labels | **Dropdown in multi mode** | `.dd` from `nfl-pickers` (see "Multi in a dropdown") |
| Single, list of values | **Option menu** | `buildOptionMenu` / `syncOptionMenu` in `scripts/components/nfl-pickers.js` |
| Single, 2–3 states | **Segmented toggle** | `.srs-seg` pattern in `styles/primary/srs.css` |
| NFL team | **Team grid overlay** | `buildTeamPicker` / `syncTeamPicker` in `nfl-pickers.js` |
| Week / season | **Week menu** | `buildWeekMenu` / `syncWeekMenu` in `nfl-pickers.js` |

Load `scripts/components/nfl-pickers.js` and `styles/components/nfl-pickers.css`
for any `.dd` control; `registerDropdown(root)` gives open/close, outside-click,
Escape, arrow-key and focus behaviour for free. Do not reimplement those per page.

## Chip row (multi)

Reference implementation: `views/football/srs.html` (`#srs-finish`),
`scripts/primary/srs.js`, `styles/primary/srs.css`.

```html
<div class="xx-chips" id="xx-pos" role="group" aria-label="Position">
  <button type="button" data-pos="" aria-pressed="true">All positions</button>
  <button type="button" data-pos="QB" aria-pressed="false">QB</button>
  <button type="button" data-pos="RB" aria-pressed="false">RB</button>
  <button type="button" class="is-preset" data-pos="flex" aria-pressed="false"
          title="RB, WR and TE">Flex</button>
</div>
```

- Every chip is a `<button type="button">` with `aria-pressed`. Selection state
  is `aria-pressed`, and CSS styles off `[aria-pressed="true"]`, not a class.
- The first chip is the **"All …" chip** with an empty value. It is pressed when
  the selection is empty; tapping it clears the selection. Empty selection
  means *no filter*, never *show nothing*.
- Tapping a value chip toggles it in the array. Do not auto-clear other picks.
- **Presets** (a named set of values) toggle as a whole: on replaces the
  selection, a second tap clears it; pressed when the selection equals the
  preset's set exactly. Style with a dashed border, solid when pressed.
- One delegated click listener on the group, reading `data-*` off
  `e.target.closest('button')`.

## Multi in a dropdown

For lists too long for a chip row, use the `.dd` trigger and `.dd-menu` panel,
with these differences from the single option menu:

- The panel **stays open** on a pick; outside click / Escape closes it.
- Each `.dd-opt` carries `role="menuitemcheckbox"` and `aria-checked`, and
  `.is-on` for styling, and shows a check mark when on.
- The first option is "All …" (clears), as with chips. Presets go next, behind
  an `.is-group-start` rule.
- The trigger's `.dd-value` summarises the selection: the "All …" label when
  empty, the value's label when one is picked, `"<first> +N"` or
  `"N <noun>"` when more.
- If `nfl-pickers.js` has no multi helper yet, add one there
  (`buildMultiMenu` / `syncMultiMenu`, exported on `global` like the others) so
  the next page reuses it. Do not write a page-local copy.

## State, URL, and filtering

- Hold each multi filter as an **array** in the page's `state` object
  (`state.finish = []`), single filters as a scalar with an `'all'` default.
- Round-trip to the query string so a filtered view can be linked:
  multi values comma-joined (`?pos=QB,WR`); a selection equal to a preset
  writes the preset's key instead (`?finish=playoffs+`). On read, drop any
  value that isn't a known code.
- Omit a param when the filter is at its default. Use `history.replaceState`,
  not `pushState`, for filter changes.
- Matching is **OR within a filter, AND across filters**:
  `if (sel.length && sel.indexOf(code(row)) < 0) return false;`
- Rows with no value for the field (null/unknown) need a real chip ("Unknown")
  if users would want to find them; never let them silently vanish or always
  show.
- Show the result count beside the filters (`#xx-count`) and update it on
  every change. When a filter combination yields nothing, render an empty state
  that names the active filters and offers a reset, not a blank table.

## Styling and accessibility

- Use theme tokens from `styles/base/theme.css` (`--surface-2`, `--border`,
  `--accent`, `--accent-soft`, `--accent-line`, `--text-*`). No hard-coded
  colors except team/conference brand colors already used in the codebase.
- Wrap filter rows in `.dd-row` (flex, wraps) so they reflow on phones.
- Group containers get `role="group"` and an `aria-label`; triggers get
  `aria-haspopup` and `aria-expanded`. Visible focus via `:focus-visible`
  border in `--accent`, matching `.dd-btn`.
- Tap targets at least ~32px tall on mobile.
- Never rely on color alone for "selected": pressed chips also change border
  and text color; multi options show a check mark.

## Checklist before finishing

- [ ] No native `<select>` / radio / checkbox used as a filter on the page.
- [ ] Each filter is multi, or matches a single-select reason above.
- [ ] "All …" option present and clears; empty selection = unfiltered.
- [ ] Shared helpers reused (or added to `nfl-pickers.js`), not copied.
- [ ] State round-trips through the URL; unknown values are dropped on read.
- [ ] Count and empty state update with the filters.
- [ ] Keyboard: Tab reaches every chip/trigger; arrows and Escape work in panels.
- [ ] If the page has a new route, it is registered in `server.py` as well.
