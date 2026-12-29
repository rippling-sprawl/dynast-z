// DZ UI Editor — pick elements on a localhost page, queue deletes/edits with a
// live preview, and export the queue as a prompt for Claude Code.
//
// Everything lives in one shadow root so page CSS can't touch the editor UI and
// the editor's CSS can't leak into the page. Previews are applied as inline
// styles/attributes and fully reverted when the editor is turned off, so the
// page is untouched unless the editor is on.
(() => {
  if (window.__dzUiEditor) return;
  window.__dzUiEditor = true;

  const STORE = 'dz-ui-editor:changes:v1';
  const ON_KEY = 'dz-ui-editor:on';
  const STYLE_FIELDS = ['color', 'background-color', 'font-size', 'font-weight', 'padding', 'margin',
    'gap', 'display', 'width', 'height', 'border-radius', 'text-align'];
  const ATTR_FIELDS = ['href', 'src', 'alt', 'title', 'placeholder', 'aria-label'];
  const STATE_CLASS = /^(is-|has-)|^(active|open|opened|show|shown|hidden|selected|hover|focus|expanded|collapsed|loading|on|off)$/;

  let active = false;
  let paused = false;
  let changes = load();
  let hover = { stack: [], i: 0 };
  let dialog = null;
  let live = new Map();          // change id -> { el, original }
  let elChange = new WeakMap();  // element -> change id

  // ───────────────────────── storage ─────────────────────────
  function load() {
    try { return JSON.parse(localStorage.getItem(STORE)) || []; } catch { return []; }
  }
  function persist() {
    localStorage.setItem(STORE, JSON.stringify(changes));
    renderPanel();
  }
  const uid = () => Math.random().toString(36).slice(2, 9);
  const pageKey = () => location.pathname + location.search;

  // ───────────────────────── UI shell ─────────────────────────
  const host = document.createElement('dz-ui-editor');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:none;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${css()}</style>
    <div id="ghost" class="box ghost"></div>
    <div id="hbox" class="box"><span class="lbl"></span></div>
    <div id="tbox" class="box target"></div>
    <div id="cbox" class="box chip"></div>
    <div id="panel">
      <div class="bar">
        <b>UI edits</b><span class="count"></span>
        <span class="flex"></span>
        <button data-a="pause" title="Pause picking to use the page normally">Pause</button>
        <button data-a="min" title="Collapse">–</button>
        <button data-a="exit" title="Turn off (Alt+Shift+E)">×</button>
      </div>
      <div class="body">
        <ol class="list"></ol>
        <div class="empty">Hover an element and click to select it.</div>
        <div class="help">↑/↓ or Alt+scroll: cycle overlapping elements · Click: select · Esc: close / exit</div>
        <div class="actions">
          <button data-a="clear">Clear</button>
          <button data-a="folder" class="folder">📁 Set folder</button>
          <span class="flex"></span>
          <button data-a="copy">Copy</button>
          <button data-a="submit" class="primary">Submit</button>
        </div>
      </div>
    </div>
    <div id="dlg" hidden></div>
    <div id="toast"></div>`;
  document.documentElement.appendChild(host);

  const $ = (s) => root.querySelector(s);
  const hbox = $('#hbox'), ghost = $('#ghost'), tbox = $('#tbox'), cbox = $('#cbox');
  const panel = $('#panel'), dlg = $('#dlg'), toastEl = $('#toast');

  // Reserve room under the page for the bottom-anchored overlays (the panel,
  // and the dialog when it's a bottom sheet) so the end of the page can be
  // scrolled clear of them instead of being stuck underneath.
  const padStyle = document.createElement('style');
  padStyle.id = 'dz-ui-editor-pad';
  function updatePad() {
    if (!active) { padStyle.remove(); return; }
    let pad = 0;
    const sheet = innerWidth <= 600;  // matches the @media bottom-sheet breakpoint
    for (const el of sheet ? [panel, dlg] : [panel]) {
      const r = el.getBoundingClientRect();
      if (r.height) pad = Math.max(pad, innerHeight - r.top);
    }
    padStyle.textContent = `html { padding-bottom: ${Math.ceil(pad + 12)}px !important; }`;
    if (!padStyle.isConnected) (document.head || document.documentElement).appendChild(padStyle);
  }
  const padRO = new ResizeObserver(() => updatePad());
  padRO.observe(panel);
  padRO.observe(dlg);
  window.addEventListener('resize', updatePad);

  // Keep editor-UI events from reaching page handlers (hotkeys, click-outside).
  for (const t of ['keydown', 'keyup', 'keypress', 'click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'wheel']) {
    root.addEventListener(t, (e) => e.stopPropagation());
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isOurs = (el) => el === host || (el && host.contains(el));
  const fromUs = (e) => e.composedPath().includes(host);

  // ───────────────────────── element description ─────────────────────────
  function label(el) {
    let s = el.localName;
    if (el.id) s += '#' + el.id;
    const cls = [...el.classList];
    s += cls.slice(0, 3).map((c) => '.' + c).join('');
    if (cls.length > 3) s += '…';
    return s;
  }

  // Shortest child-combinator chain that still matches exactly this element.
  function uniqueSelector(el) {
    const uniq = (sel) => { try { return document.querySelectorAll(sel).length === 1; } catch { return false; } };
    const ok = (parts) => { try { const n = document.querySelectorAll(parts.join(' > ')); return n.length === 1 && n[0] === el; } catch { return false; } };
    if (el.id && uniq('#' + CSS.escape(el.id))) return '#' + CSS.escape(el.id);
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
      if (cur !== el && cur.id && uniq('#' + CSS.escape(cur.id))) { parts.unshift('#' + CSS.escape(cur.id)); break; }
      let part = cur.localName;
      const cls = [...cur.classList].filter((c) => !STATE_CLASS.test(c)).slice(0, 2);
      part += cls.map((c) => '.' + CSS.escape(c)).join('');
      const parent = cur.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.localName === cur.localName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      if (ok(parts)) break;
      cur = parent;
    }
    // Drop :nth-of-type wherever it isn't needed, then leading ancestors.
    for (let i = 0; i < parts.length; i++) {
      const t = parts[i].replace(/:nth-of-type\(\d+\)$/, '');
      if (t !== parts[i]) { const c = [...parts]; c[i] = t; if (ok(c)) parts[i] = t; }
    }
    while (parts.length > 1 && ok(parts.slice(1))) parts.shift();
    return parts.join(' > ');
  }

  const collapse = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  function ownText(el) {
    return collapse([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' '));
  }
  function describe(el) {
    let open = el.cloneNode(false).outerHTML;
    open = open.slice(0, open.indexOf('>') + 1) || open;
    if (open.length > 220) open = open.slice(0, 217) + '…>';
    const text = collapse(el.textContent);
    return { label: label(el), open, text: text.length > 90 ? text.slice(0, 87) + '…' : text };
  }

  // ───────────────────────── preview (apply / revert) ─────────────────────────
  function setAttr(el, name, v) { v == null ? el.removeAttribute(name) : el.setAttribute(name, v); }
  function snapshot(el) {
    const attrs = {};
    for (const a of ATTR_FIELDS) if (el.hasAttribute(a)) attrs[a] = el.getAttribute(a);
    return {
      style: el.getAttribute('style'),
      cls: el.getAttribute('class'),
      text: el.childElementCount === 0 ? el.textContent : null,
      attrs,
    };
  }
  function restore(el, s) {
    setAttr(el, 'style', s.style);
    setAttr(el, 'class', s.cls);
    if (s.text !== null && el.textContent !== s.text) el.textContent = s.text;
    for (const a of ATTR_FIELDS) setAttr(el, a, a in s.attrs ? s.attrs[a] : null);
  }
  function scopeMatches(ch) {
    if (ch.scope === 'max') return innerWidth <= ch.viewport.w;
    if (ch.scope === 'min') return innerWidth > ch.viewport.w;
    return true;
  }
  function parseDecls(cssText) {
    return String(cssText || '').split(';').map((d) => {
      const i = d.indexOf(':');
      return i > 0 ? [d.slice(0, i).trim(), d.slice(i + 1).replace(/!important/i, '').trim()] : null;
    }).filter((d) => d && d[0] && d[1]);
  }
  function apply(el, ch) {
    if (!scopeMatches(ch)) return;
    if (ch.action === 'delete') { el.style.setProperty('display', 'none', 'important'); return; }
    const e = ch.edits || {};
    if (e.text) el.textContent = e.text.to;
    if (e.classes) el.setAttribute('class', e.classes.to);
    for (const [p, v] of Object.entries(e.styles || {})) el.style.setProperty(p, v.to, 'important');
    for (const [p, v] of parseDecls(e.css)) el.style.setProperty(p, v, 'important');
    for (const [a, v] of Object.entries(e.attrs || {})) setAttr(el, a, v.to);
  }

  function reapplyAll() {
    for (const ch of changes) {
      if (ch.page !== pageKey()) continue;
      let rec = live.get(ch.id);
      if (!rec || !rec.el.isConnected) {
        let el = null;
        try { el = document.querySelector(ch.selector); } catch {}
        if (!el) continue;
        rec = { el, original: snapshot(el) };
        live.set(ch.id, rec);
        elChange.set(el, ch.id);
      }
      restore(rec.el, rec.original);
      apply(rec.el, ch);
    }
  }
  function revertAll() {
    for (const { el, original } of live.values()) if (el.isConnected) restore(el, original);
    live = new Map();
    elChange = new WeakMap();
  }

  // ───────────────────────── source hints ─────────────────────────
  // An extension can't read the repo, so it greps what the page actually loaded
  // (same-origin JS + the served HTML, which holds any inline <script>) for the
  // element's id / classes / data-attrs / text, and lists the CSS rules that
  // match it. Claude uses these to find (and clean up) the code behind it.
  // Fetched one at a time with a retry: the local server is a single-threaded
  // http.server whose listen backlog (5) overflows if a dozen requests land at
  // once, and a refused fetch would otherwise read as an empty file. Failures
  // are not cached and are reported in the export rather than hidden.
  const fileCache = new Map();
  let fetchChain = Promise.resolve();
  const fetchOnce = async (url) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch(url, { cache: 'no-store' });
        return r.ok ? await r.text() : ''; // server answered (e.g. 404 for a prod-only script): nothing to search
      } catch {}
      await new Promise((res) => setTimeout(res, 300 * (attempt + 1)));
    }
    return null;
  };
  const fetchText = (url) => {
    if (fileCache.has(url)) return fileCache.get(url);
    const p = (fetchChain = fetchChain.then(() => fetchOnce(url)));
    fileCache.set(url, p);
    p.then((t) => { if (t == null) fileCache.delete(url); });
    return p;
  };
  const sameOrigin = (u) => { try { return new URL(u, location.href).origin === location.origin; } catch { return false; } };
  const filePath = (u) => decodeURIComponent(new URL(u, location.href).pathname.replace(/^\//, ''));
  const pageUrl = () => location.href.split('#')[0];
  const pageLabel = () => 'page html';

  function scriptUrls() {
    const set = new Set();
    document.querySelectorAll('script[src]').forEach((s) => set.add(s.src));
    for (const e of performance.getEntriesByType('resource')) {
      try { if (/\.m?js$/.test(new URL(e.name).pathname)) set.add(e.name); } catch {}
    }
    return [...set].filter(sameOrigin);
  }

  function tokensFor(el) {
    const t = [];
    if (el.id) t.push({ label: '#' + el.id, needles: [el.id] });
    for (const c of el.classList) t.push({ label: '.' + c, needles: [c] });
    for (const a of el.attributes) {
      if (!a.name.startsWith('data-')) continue;
      const camel = a.name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      t.push({ label: `[${a.name}]`, needles: [a.name, 'dataset.' + camel] });
    }
    const own = ownText(el);
    if (own.length >= 3) t.push({ label: `"${own.slice(0, 40)}"`, needles: [own.slice(0, 40)], text: true });
    return t;
  }

  function grep(files, tok) {
    const res = [];
    const rx = tok.text ? null : new RegExp(tok.needles.map((n) => `(?<![\\w-])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).join('|'));
    for (const { label: file, lines } of files) {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (rx ? rx.test(line) : line.includes(tok.needles[0])) {
          res.push({ file, line: i + 1 });
        }
      }
    }
    return res;
  }

  function matchedRules(el) {
    const out = [];
    const strip = (sel) => sel.replace(/::?(before|after|placeholder|marker|selection|first-line|first-letter)\b/g, '')
      .replace(/:(hover|focus|focus-visible|focus-within|active|visited)\b/g, '');
    const walk = (rules, sheetFile, sheetUrl, media) => {
      for (const r of rules) {
        if (r.selectorText) {
          if (!/[.#[]/.test(r.selectorText)) continue; // skip bare tag / universal resets
          let hit = false;
          try { hit = el.matches(strip(r.selectorText)) || el.matches(r.selectorText); } catch {}
          if (hit) out.push({ file: sheetFile, url: sheetUrl, selector: r.selectorText, media });
        } else if (r.cssRules) {
          walk(r.cssRules, sheetFile, sheetUrl, r.conditionText || r.media?.mediaText || media);
        }
      }
    };
    for (const sheet of document.styleSheets) {
      let rules;
      try { rules = sheet.cssRules; } catch { continue; }
      if (sheet.href && !sameOrigin(sheet.href)) continue;
      walk(rules, sheet.href ? filePath(sheet.href) : pageLabel(), sheet.href || pageUrl(), null);
    }
    return out;
  }

  // → { src: { file: [line, …] }, textMissing, unread: [file, …] }
  async function findHints(el) {
    const toks = tokensFor(el);
    const rules = matchedRules(el);
    const urls = [pageUrl(), ...scriptUrls()];
    const files = [];
    const unread = [];
    for (const u of urls) {
      const txt = await fetchText(u);
      const label = u === urls[0] ? pageLabel() : filePath(u);
      if (txt == null) unread.push(label);
      else files.push({ label, lines: txt.split('\n') });
    }

    const src = {};
    const add = (file, line) => { (src[file] ||= new Set()).add(line); };
    let textMissing = false;
    let budget = 10;
    const results = toks.map((t) => ({ t, hits: grep(files, t) })).sort((a, b) => a.hits.length - b.hits.length);
    for (const { t, hits } of results) {
      if (!hits.length) { if (t.text) textMissing = true; continue; }
      if (hits.length > 8) continue; // generic class: noise, not a pointer
      for (const h of hits.slice(0, 3)) if (budget-- > 0) add(h.file, h.line);
    }

    // Line numbers for the most specific matching CSS rules.
    const ranked = rules.sort((a, b) => /[.#]/.test(b.selector) - /[.#]/.test(a.selector)).slice(0, 4);
    for (const r of ranked) {
      const txt = await fetchText(r.url);
      if (txt == null) { if (!unread.includes(r.file)) unread.push(r.file); continue; }
      const first = r.selector.split(',')[0].trim();
      const idx = txt.indexOf(r.selector) >= 0 ? txt.indexOf(r.selector) : txt.indexOf(first);
      add(r.file, idx >= 0 ? txt.slice(0, idx).split('\n').length : null);
    }
    const out = {};
    for (const [f, set] of Object.entries(src)) out[f] = [...set].filter((n) => n != null).sort((a, b) => a - b);
    return { src: out, textMissing: textMissing && !unread.length, unread };
  }

  // ───────────────────────── hover / picking ─────────────────────────
  function stackAt(x, y) {
    return document.elementsFromPoint(x, y).filter((el) => !isOurs(el) && el !== document.documentElement);
  }
  function place(box, el) {
    if (!el || !el.isConnected) { box.style.display = 'none'; return null; }
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) { box.style.display = 'none'; return null; }
    Object.assign(box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    return r;
  }
  function hovered() { return hover.stack[hover.i] || null; }
  function renderHover() {
    const el = picking() ? hovered() : null;
    const r = place(hbox, el);
    place(ghost, el ? hover.stack[hover.i + 1] : null);
    if (r) {
      const lbl = hbox.firstElementChild;
      const n = hover.stack.length;
      lbl.textContent = `${label(el)}  ${Math.round(r.width)}×${Math.round(r.height)}` + (n > 1 ? `  ·  ${hover.i + 1}/${n} ↑↓` : '');
      lbl.classList.toggle('inside', r.top < 22);
    }
    place(tbox, dialog?.el);
  }
  const picking = () => active && !paused;

  let lastXY = null;
  function onMove(e) {
    if (!picking() || fromUs(e)) { if (picking()) { hover = { stack: [], i: 0 }; renderHover(); } return; }
    lastXY = [e.clientX, e.clientY];
    const stack = stackAt(e.clientX, e.clientY);
    // Stay at the chosen depth while the cursor stays on the same topmost element.
    const keep = stack[0] === hover.stack[0] ? Math.min(hover.i, stack.length - 1) : 0;
    hover = { stack, i: Math.max(0, keep) };
    renderHover();
  }
  function step(d) {
    if (!hover.stack.length) return false;
    hover.i = Math.max(0, Math.min(hover.stack.length - 1, hover.i + d));
    renderHover();
    return true;
  }
  function block(e) {
    if (!picking() || fromUs(e)) return;
    e.stopImmediatePropagation();
    if (e.type !== 'touchstart' && e.type !== 'touchend') e.preventDefault(); // keep touch scrolling alive
  }
  function onClick(e) {
    if (!picking() || fromUs(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const stack = stackAt(e.clientX, e.clientY);
    // Mouse: use the depth chosen with ↑/↓. Touch (devtools emulation has no
    // hover): the tap lands on the topmost element; retarget from the dialog.
    const sameStack = stack[0] === hover.stack[0];
    const el = sameStack ? hovered() : stack[0];
    if (!sameStack) hover = { stack, i: 0 };
    if (el) openDialog(el, stack);
  }
  function onKey(e) {
    if (e.altKey && e.shiftKey && e.code === 'KeyE') { e.preventDefault(); toggle(); return; }
    if (!active || fromUs(e)) return;
    if (e.key === 'Escape') { e.preventDefault(); dialog ? closeDialog(true) : toggle(false); return; }
    if (!picking()) return;
    const map = { ArrowUp: 1, '[': 1, ArrowDown: -1, ']': -1 };
    if (e.key in map && step(map[e.key])) { e.preventDefault(); e.stopImmediatePropagation(); }
    else if (e.key === 'Enter' && hovered()) { e.preventDefault(); openDialog(hovered(), hover.stack); }
  }
  function onWheel(e) {
    if (!picking() || !e.altKey || fromUs(e)) return;
    if (step(e.deltaY < 0 ? 1 : -1)) e.preventDefault();
  }
  let raf = 0;
  const onScroll = () => {
    if (!active || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (lastXY && !dialog) hover = { stack: stackAt(...lastXY), i: 0 };
      renderHover();
    });
  };
  const onResize = () => { if (!active) return; reapplyAll(); renderHover(); };

  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('click', onClick, true);
  for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'dblclick', 'contextmenu', 'auxclick']) {
    window.addEventListener(t, block, { capture: true, passive: false });
  }
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('wheel', onWheel, { capture: true, passive: false });
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onResize);

  // ───────────────────────── dialog ─────────────────────────
  function openDialog(el, stack = []) {
    if (dialog) closeDialog(true);
    const existing = changes.find((c) => c.id === elChange.get(el));
    const rec = existing && live.get(existing.id);
    const before = rec ? rec.original : snapshot(el);
    if (rec) restore(el, before);
    const cs = getComputedStyle(el);
    const computed = Object.fromEntries(STYLE_FIELDS.map((p) => [p, cs.getPropertyValue(p)]));
    dialog = {
      el, before, computed, existing,
      selector: existing?.selector || uniqueSelector(el),
      desc: describe(el),
      leaf: before.text !== null && before.text.trim() !== '',
      stack: stack.filter((s) => s !== el && !s.contains(el) && !el.contains(s)).slice(0, 5),
      hintsP: findHints(el),
    };
    renderDialog();
    preview();
  }

  function renderDialog() {
    const d = dialog;
    const ex = d.existing;
    const action = ex?.action || 'edit';
    const scope = ex?.scope || 'all';
    const e = ex?.edits || {};
    const ancestors = [];
    for (let p = d.el.parentElement; p && p !== document.documentElement && ancestors.length < 5; p = p.parentElement) ancestors.unshift(p);
    d.chips = [...ancestors, d.el, ...d.stack];
    const chip = (el, i) => `<button class="chip${el === d.el ? ' cur' : ''}" data-chip="${i}" title="${esc(label(el))}">${esc(label(el))}</button>`;
    const w = innerWidth;

    const attrInputs = ATTR_FIELDS.filter((a) => a in d.before.attrs).map((a) => `
      <label>${a}<input name="attr:${a}" value="${esc(e.attrs?.[a]?.to ?? d.before.attrs[a])}"></label>`).join('');
    const styleInputs = STYLE_FIELDS.map((p) => `
      <label>${p}<input name="style:${p}" placeholder="${esc(d.computed[p])}" value="${esc(e.styles?.[p]?.to ?? '')}"></label>`).join('');

    dlg.innerHTML = `
      <header>
        <code title="${esc(d.selector)}">${esc(d.desc.label)}</code>
        <span class="flex"></span>
        <button data-a="close" title="Cancel (Esc)">×</button>
      </header>
      <div class="crumbs">
        <div class="row"><span class="k">Target</span>${ancestors.map((a, i) => chip(a, i)).join('<span class="sep">›</span>')}${ancestors.length ? '<span class="sep">›</span>' : ''}${chip(d.el, ancestors.length)}</div>
        ${d.stack.length ? `<div class="row"><span class="k">Overlapping</span>${d.stack.map((s, i) => chip(s, ancestors.length + 1 + i)).join('')}</div>` : ''}
      </div>
      <div class="seg" data-seg="action">
        <button data-v="edit" class="${action === 'edit' ? 'on' : ''}">Edit</button>
        <button data-v="delete" class="${action === 'delete' ? 'on' : ''}">Delete</button>
      </div>
      <div class="edit" ${action === 'delete' ? 'hidden' : ''}>
        ${d.leaf ? `<label class="wide">Text<textarea name="text" rows="2">${esc(e.text?.to ?? d.before.text.trim())}</textarea></label>` : ''}
        ${attrInputs}
        <label class="wide">Classes<input name="classes" value="${esc(e.classes?.to ?? collapse(d.before.cls))}"></label>
        <details ${e.styles || e.css ? 'open' : ''}>
          <summary>Styles <span class="muted">(placeholder = current value)</span></summary>
          <div class="grid">${styleInputs}</div>
          <label class="wide">Other CSS<textarea name="css" rows="2" placeholder="border: 1px solid var(--line); order: -1">${esc(e.css || '')}</textarea></label>
        </details>
      </div>
      <div class="seg" data-seg="scope" title="Viewport the change applies to">
        <button data-v="all" class="${scope === 'all' ? 'on' : ''}">All widths</button>
        <button data-v="max" class="${scope === 'max' ? 'on' : ''}">≤ ${w}px</button>
        <button data-v="min" class="${scope === 'min' ? 'on' : ''}">&gt; ${w}px</button>
      </div>
      <label class="wide">Note for Claude<textarea name="note" rows="2" placeholder="Anything the fields can't say: move it, merge with…, make it a link, why">${esc(ex?.note || '')}</textarea></label>
      <footer>
        ${ex ? '<button data-a="remove" class="danger">Remove change</button>' : ''}
        <span class="flex"></span>
        <button data-a="close">Cancel</button>
        <button data-a="save" class="primary">${ex ? 'Update' : 'Add change'}</button>
      </footer>`;
    dlg.hidden = false;
    const r = d.el.getBoundingClientRect();
    dlg.classList.toggle('left', r.left + r.width / 2 > innerWidth / 2);
    // Narrow screens get a bottom sheet: keep the target visible above it.
    if (innerWidth <= 600 && r.top > innerHeight * 0.38) window.scrollBy(0, r.top - 70);
    renderHover();
    (dlg.querySelector('textarea[name=text]') || dlg.querySelector('[name=note]')).focus({ preventScroll: true });
  }

  const segVal = (name) => dlg.querySelector(`[data-seg=${name}] .on`)?.dataset.v;
  const fieldVal = (name) => dlg.querySelector(`[name="${name}"]`)?.value ?? null;

  function readDraft() {
    const d = dialog;
    const action = segVal('action');
    const edits = {};
    if (action === 'edit') {
      if (d.leaf) {
        const t = fieldVal('text');
        if (t != null && t.trim() !== d.before.text.trim()) edits.text = { from: d.before.text.trim(), to: t };
      }
      const from = collapse(d.before.cls), to = collapse(fieldVal('classes'));
      if (to !== from) edits.classes = { from, to };
      for (const p of STYLE_FIELDS) {
        const v = fieldVal('style:' + p)?.trim();
        if (v) (edits.styles ||= {})[p] = { from: d.computed[p], to: v };
      }
      const cssText = fieldVal('css')?.trim();
      if (cssText) edits.css = cssText;
      for (const a of ATTR_FIELDS) {
        const v = fieldVal('attr:' + a);
        if (v != null && v !== d.before.attrs[a]) (edits.attrs ||= {})[a] = { from: d.before.attrs[a], to: v };
      }
    }
    return { action, scope: segVal('scope'), note: fieldVal('note').trim(), edits, viewport: { w: innerWidth, h: innerHeight } };
  }

  function preview() {
    if (!dialog) return;
    restore(dialog.el, dialog.before);
    const draft = readDraft();
    // Show a deleted element as struck-through while the dialog is open, so it
    // can still be seen and retargeted; it hides for real once saved.
    if (draft.action === 'delete') dialog.el.style.setProperty('opacity', '.25', 'important');
    else apply(dialog.el, draft);
  }

  function closeDialog(revert) {
    if (!dialog) return;
    if (revert) {
      restore(dialog.el, dialog.before);
      if (dialog.existing) apply(dialog.el, dialog.existing);
    }
    dialog = null;
    dlg.hidden = true;
    dlg.innerHTML = '';
    cbox.style.display = 'none';
    renderHover();
  }

  async function saveDialog() {
    const d = dialog;
    const draft = readDraft();
    const e = draft.edits;
    if (draft.action === 'edit' && !draft.note && !e.text && !e.classes && !e.styles && !e.css && !e.attrs) {
      toast('Nothing changed yet. Edit a field, add a note, or choose Delete.');
      return;
    }
    const btn = dlg.querySelector('[data-a=save]');
    btn.textContent = 'Finding source…';
    btn.disabled = true;
    const hints = await d.hintsP;
    if (dialog !== d) return;
    const rec = {
      id: d.existing?.id || uid(),
      page: pageKey(),
      url: pageUrl(),
      selector: d.selector,
      desc: d.desc,
      ...draft,
      hints,
      ts: Date.now(),
    };
    const i = changes.findIndex((c) => c.id === rec.id);
    i >= 0 ? (changes[i] = rec) : changes.push(rec);
    live.set(rec.id, { el: d.el, original: d.before });
    elChange.set(d.el, rec.id);
    restore(d.el, d.before);
    apply(d.el, rec);
    closeDialog(false);
    persist();
  }

  function removeChange(id) {
    const rec = live.get(id);
    if (rec) { if (rec.el.isConnected) restore(rec.el, rec.original); elChange.delete(rec.el); live.delete(id); }
    changes = changes.filter((c) => c.id !== id);
    persist();
  }

  dlg.addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b || !dialog) return;
    if (b.dataset.chip != null) { const el = dialog.chips[+b.dataset.chip]; if (el !== dialog.el) openDialog(el, dialog.stack.includes(el) ? [] : dialog.stack); return; }
    if (b.parentElement.dataset.seg) {
      b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      if (b.parentElement.dataset.seg === 'action') dlg.querySelector('.edit').hidden = b.dataset.v === 'delete';
      preview();
      return;
    }
    const a = b.dataset.a;
    if (a === 'close') closeDialog(true);
    else if (a === 'save') saveDialog();
    else if (a === 'remove') { const id = dialog.existing.id; closeDialog(false); removeChange(id); }
  });
  dlg.addEventListener('input', preview);
  dlg.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); closeDialog(true); }
    else if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); saveDialog(); }
  });
  dlg.addEventListener('mouseover', (ev) => {
    const b = ev.target.closest('[data-chip]');
    place(cbox, b && dialog ? dialog.chips[+b.dataset.chip] : null);
  });
  dlg.addEventListener('mouseleave', () => { cbox.style.display = 'none'; });

  // ───────────────────────── panel ─────────────────────────
  function summary(ch) {
    if (ch.action === 'delete') return 'delete';
    const e = ch.edits || {};
    const bits = [];
    if (e.text) bits.push('text');
    if (e.classes) bits.push('classes');
    if (e.styles) bits.push(...Object.keys(e.styles));
    if (e.css) bits.push('css');
    if (e.attrs) bits.push(...Object.keys(e.attrs));
    if (ch.note && !bits.length) bits.push('note');
    return bits.join(', ');
  }
  function renderPanel() {
    $('.count').textContent = changes.length ? String(changes.length) : '';
    $('.empty').hidden = changes.length > 0;
    $('[data-a=pause]').textContent = paused ? 'Resume' : 'Pause';
    panel.classList.toggle('paused', paused);
    $('.list').innerHTML = changes.map((ch, i) => `
      <li data-id="${ch.id}" class="${ch.page === pageKey() ? '' : 'other'}">
        <span class="n">${i + 1}</span>
        <span class="tag ${ch.action}">${ch.action === 'delete' ? 'DEL' : 'EDIT'}</span>
        <span class="what"><code>${esc(ch.desc.label)}</code><small>${esc(summary(ch))}${ch.page === pageKey() ? '' : ' · ' + esc(ch.page)}${ch.scope !== 'all' ? ` · ${ch.scope === 'max' ? '≤' : '>'}${ch.viewport.w}px` : ''}</small></span>
        <button data-rm="${ch.id}" title="Remove">×</button>
      </li>`).join('');
  }
  panel.addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    const li = ev.target.closest('li');
    if (b?.dataset.rm) { removeChange(b.dataset.rm); return; }
    if (b) {
      const a = b.dataset.a;
      if (a === 'pause') { paused = !paused; hover = { stack: [], i: 0 }; renderHover(); renderPanel(); }
      else if (a === 'min') panel.classList.toggle('min');
      else if (a === 'exit') toggle(false);
      else if (a === 'clear') { if (changes.length && confirm(`Clear all ${changes.length} changes?`)) { revertAll(); changes = []; persist(); } }
      else if (a === 'copy') copyPrompt(false);
      else if (a === 'submit') copyPrompt(true);
      else if (a === 'folder') pickDir();
      return;
    }
    if (li) {
      const ch = changes.find((c) => c.id === li.dataset.id);
      if (!ch) return;
      if (ch.page !== pageKey()) { toast(`That change is on ${ch.page}.`); return; }
      const el = live.get(ch.id)?.el;
      if (!el || !el.isConnected) { toast('Element not found on this page right now (re-rendered?).'); return; }
      openDialog(el);
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  });
  $('.bar').addEventListener('dblclick', () => panel.classList.toggle('min'));

  // ───────────────────────── prompt export ─────────────────────────
  // Kept terse on purpose: the rules for applying a request live in the
  // ui-changes skill, so the export carries only what differs per change.
  const q = (s) => JSON.stringify(s ?? '');
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  function extraAttrs(open) {
    const out = [];
    for (const [, k, v] of String(open || '').matchAll(/\s([\w:-]+)="([^"]*)"/g)) {
      if (!/^(class|id|style)$/.test(k)) out.push(`${k}=${q(clip(v, 30))}`);
    }
    return out.slice(0, 3);
  }
  function changeLines(ch, n) {
    const head = [`${n}. ${ch.action === 'delete' ? 'DELETE' : 'EDIT'} \`${ch.selector}\``];
    const attrs = extraAttrs(ch.desc.open);
    if (attrs.length) head.push(`{${attrs.join(' ')}}`);
    if (ch.desc.text) head.push(q(clip(ch.desc.text, 60)));
    if (ch.scope !== 'all') head.push(ch.scope === 'max' ? `[only ≤${ch.viewport.w}px]` : `[only >${ch.viewport.w}px]`);
    const L = [head.join(' ')];
    const pad = '   ';
    if (ch.action === 'edit') {
      const e = ch.edits || {};
      const sub = [];
      if (e.text) sub.push(`text → ${q(e.text.to)}`);
      if (e.classes) {
        const was = new Set(e.classes.from.split(' ').filter(Boolean)), now = new Set(e.classes.to.split(' ').filter(Boolean));
        sub.push('classes ' + [...[...now].filter((c) => !was.has(c)).map((c) => '+' + c), ...[...was].filter((c) => !now.has(c)).map((c) => '−' + c)].join(' '));
      }
      for (const [p, v] of Object.entries(e.styles || {})) sub.push(`${p} → ${v.to}`);
      for (const [a, v] of Object.entries(e.attrs || {})) sub.push(`${a} → ${q(v.to)}`);
      if (e.css) sub.push(`css \`${e.css}\``);
      if (sub.length) L.push(pad + sub.join(' · '));
    }
    if (ch.note) L.push(pad + 'note: ' + ch.note.replace(/\s*\n+\s*/g, ' '));
    const h = ch.hints || {};
    if (!h.src && (h.code || h.css)) { // queued before v0.2: { code: [], css: [] }
      h.src = {};
      for (const c of [...(h.code || []), ...(h.css || [])]) (h.src[c.file] ||= []).push(...(c.line ? [c.line] : []));
    }
    const src = Object.entries(h.src || {}).map(([f, lines]) => (lines.length ? `${f}:${lines.join(',')}` : f));
    let srcLine = src.length ? 'src: ' + src.join(' · ') : 'src: none found';
    if (h.textMissing) srcLine += ' (text not in source: data-driven)';
    if (h.unread?.length) srcLine += ` (couldn't read: ${h.unread.join(', ')})`;
    L.push(pad + srcLine);
    return L.join('\n');
  }

  function buildPrompt() {
    const pages = [...new Set(changes.map((c) => c.page))];
    const out = [`UI change request (dz-ui-editor) · ${location.host} · ${new Date().toISOString().slice(0, 10)} · apply with the ui-changes skill`];
    pages.forEach((p) => {
      out.push('', `## ${p}`);
      changes.forEach((ch, i) => { if (ch.page === p) out.push(changeLines(ch, i + 1)); });
    });
    return out.join('\n') + '\n';
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch {}
    const ta = document.createElement('textarea');
    ta.value = text;
    root.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }

  // ── Export folder ──
  // Submit writes the .md straight into the project root, so a new Claude
  // session can read it without touching ~/Downloads. The folder is picked
  // once (File System Access API, no extension permission needed) and its
  // handle kept in this origin's IndexedDB; Chrome re-confirms access with a
  // one-click prompt when it lapses. Without a folder it falls back to a download.
  const idb = (mode, fn) => new Promise((res, rej) => {
    const open = indexedDB.open('dz-ui-editor', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => rej(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('kv', mode);
      const req = fn(tx.objectStore('kv'));
      tx.oncomplete = () => res(req?.result);
      tx.onerror = () => rej(tx.error);
    };
  });
  const getSavedDir = () => idb('readonly', (st) => st.get('dir')).catch(() => null);
  const setSavedDir = (h) => idb('readwrite', (st) => (h ? st.put(h, 'dir') : st.delete('dir'))).catch(() => {});

  async function pickDir() {
    if (!window.showDirectoryPicker) { toast('This Chrome has no folder picker; exports will download instead.'); return null; }
    let dir;
    try { dir = await showDirectoryPicker({ id: 'dz-ui-editor', mode: 'readwrite', startIn: 'desktop' }); }
    catch { return null; } // cancelled
    let isRepo = true;
    try { await dir.getFileHandle('server.py'); } catch { isRepo = false; }
    await setSavedDir(dir);
    renderFolder(dir);
    if (!isRepo) toast(`"${dir.name}" has no server.py, so it may not be the project root. Click the folder button to change it.`, 6000);
    return dir;
  }

  // Must run before any other await in the click handler: requestPermission and
  // showDirectoryPicker both need the click's user activation.
  async function exportDir() {
    const dir = await getSavedDir();
    if (!dir) return pickDir();
    try {
      if ((await dir.queryPermission({ mode: 'readwrite' })) === 'granted') return dir;
      if ((await dir.requestPermission({ mode: 'readwrite' })) === 'granted') return dir;
    } catch {}
    return null;
  }

  async function renderFolder(dir) {
    dir = dir === undefined ? await getSavedDir() : dir;
    const b = $('[data-a=folder]');
    b.textContent = dir ? '📁 ' + dir.name : '📁 Set folder';
    b.title = dir ? `Exports are written to ${dir.name}/. Click to change.` : 'Pick the project root so Submit writes the .md there (otherwise it downloads)';
  }

  async function copyPrompt(submit) {
    if (!changes.length) { toast('No changes yet.'); return; }
    const text = buildPrompt();
    const dir = submit ? await exportDir() : null;
    const copied = await copyText(text);
    if (!submit) { toast(copied ? 'Prompt copied.' : 'Copy failed.'); return; }
    const name = `dz-ui-changes-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.md`;
    if (dir) {
      try {
        const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
        await w.write(text);
        await w.close();
        toast(`${copied ? 'Copied + s' : 'S'}aved ${dir.name}/${name}. In a new Claude session run /ui-changes.`, 6000);
        return;
      } catch (err) {
        toast(`Couldn't write to ${dir.name}/ (${err.name}); downloading instead.`, 5000);
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
    a.download = name;
    root.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    if (!dir) toast(`${copied ? 'Copied + d' : 'D'}ownloaded ${name} (no project folder set). Click 📁 to save into the repo.`, 6000);
  }

  // ───────────────────────── toast / toggle ─────────────────────────
  let toastT = 0;
  function toast(msg, ms = 3000) {
    toastEl.textContent = msg;
    toastEl.classList.add('on');
    clearTimeout(toastT);
    toastT = setTimeout(() => toastEl.classList.remove('on'), ms);
  }

  function toggle(force) {
    const next = force ?? !active;
    if (next === active) return;
    active = next;
    if (active) {
      if (!host.isConnected) document.documentElement.appendChild(host);
      host.style.display = 'block';
      paused = false;
      changes = load();
      reapplyAll();
      renderPanel();
      renderFolder();
      sessionStorage.setItem(ON_KEY, '1');
    } else {
      closeDialog(true);
      revertAll();
      hover = { stack: [], i: 0 };
      host.style.display = 'none';
      sessionStorage.removeItem(ON_KEY);
    }
    updatePad();
    renderHover();
  }

  chrome.runtime.onMessage.addListener((msg) => { if (msg?.type === 'dz-ui-editor:toggle') toggle(); });
  // Changes made in another tab of the same origin.
  window.addEventListener('storage', (e) => { if (e.key === STORE && active) { revertAll(); changes = load(); reapplyAll(); renderPanel(); } });
  if (sessionStorage.getItem(ON_KEY)) toggle(true);

  // ───────────────────────── styles ─────────────────────────
  function css() {
    return `
:host { all: initial; }
* { box-sizing: border-box; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
[hidden] { display: none !important; }
code, .lbl, .chip { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.flex { flex: 1; }
.muted { color: #8b939e; font-weight: 400; }
button { font: inherit; color: inherit; background: #222831; border: 1px solid #343b45; border-radius: 6px; padding: 4px 9px; cursor: pointer; }
button:hover { background: #2c333d; }
button.primary { background: #ff5a36; border-color: #ff5a36; color: #fff; font-weight: 600; }
button.primary:hover { background: #ff7354; }
button.primary:disabled { opacity: .6; cursor: wait; }
button.danger { color: #ff8a8a; border-color: #5a2a2a; }

.box { position: fixed; display: none; pointer-events: none; border: 2px solid #ff5a36; background: rgba(255,90,54,.10); border-radius: 2px; }
.box.ghost { border: 1px dashed rgba(255,90,54,.65); background: none; }
.box.target { border: 2px solid #3b82f6; background: rgba(59,130,246,.10); }
.box.chip { border: 2px dashed #facc15; background: rgba(250,204,21,.10); }
.lbl { position: absolute; left: -2px; bottom: 100%; margin-bottom: 2px; background: #ff5a36; color: #fff; font-size: 11px; font-weight: 600; line-height: 1.5; padding: 1px 6px; border-radius: 3px; white-space: pre; max-width: min(92vw, 560px); overflow: hidden; text-overflow: ellipsis; }
.lbl.inside { bottom: auto; top: 0; margin: 0; }

#panel, #dlg { pointer-events: auto; background: #12161b; color: #e6e9ed; border: 1px solid #2a3038; border-radius: 10px; box-shadow: 0 10px 34px rgba(0,0,0,.5); font-size: 12px; line-height: 1.4; }
#panel { position: fixed; left: 12px; bottom: 12px; width: 310px; max-height: 46vh; display: flex; flex-direction: column; }
#panel .bar { display: flex; align-items: center; gap: 6px; padding: 7px 8px 7px 12px; border-bottom: 1px solid #2a3038; cursor: default; user-select: none; }
#panel .bar button { padding: 2px 7px; }
#panel .count { background: #ff5a36; color: #fff; border-radius: 9px; padding: 0 6px; font-weight: 700; font-size: 11px; }
#panel .count:empty { display: none; }
#panel.paused .bar b::after { content: " · paused"; color: #facc15; font-weight: 400; }
#panel.min .body { display: none; }
#panel.min .bar { border-bottom: 0; }
#panel .body { display: flex; flex-direction: column; min-height: 0; }
.list { list-style: none; margin: 0; padding: 4px; overflow: auto; flex: 1; }
.list li { display: flex; align-items: center; gap: 7px; padding: 5px 6px; border-radius: 6px; cursor: pointer; }
.list li:hover { background: #1b2027; }
.list li.other { opacity: .55; }
.list .n { color: #8b939e; width: 14px; text-align: right; }
.list .tag { font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 4px; }
.list .tag.delete { background: #4a1d1d; color: #ff9a9a; }
.list .tag.edit { background: #1d2f4a; color: #93c0ff; }
.list .what { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.list .what code, .list .what small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.list .what small { color: #8b939e; }
.list li button { border: 0; background: none; color: #8b939e; padding: 0 4px; font-size: 14px; }
.list li button:hover { color: #ff8a8a; }
.empty, .help { padding: 8px 12px; color: #8b939e; }
.help { font-size: 11px; border-top: 1px solid #1f242b; }
.actions .folder { max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #a7afba; }
.actions { display: flex; gap: 6px; padding: 8px; border-top: 1px solid #2a3038; }

#dlg { position: fixed; top: 12px; right: 12px; width: 360px; max-height: calc(100vh - 24px); overflow: auto; padding: 10px 12px 12px; display: flex; flex-direction: column; gap: 10px; }
#dlg.left { right: auto; left: 12px; }
#dlg header { display: flex; align-items: center; gap: 8px; }
#dlg header code { font-size: 12px; color: #93c0ff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#dlg header button { padding: 0 8px; font-size: 15px; }
.crumbs { display: flex; flex-direction: column; gap: 5px; }
.crumbs .row { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; }
.crumbs .k { color: #8b939e; font-size: 10px; text-transform: uppercase; letter-spacing: .05em; margin-right: 4px; }
.crumbs .sep { color: #4b535e; }
.chip { font-size: 10.5px; padding: 1px 6px; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chip.cur { border-color: #3b82f6; color: #93c0ff; }
.seg { display: flex; border: 1px solid #343b45; border-radius: 7px; overflow: hidden; }
.seg button { flex: 1; border: 0; border-radius: 0; background: none; padding: 5px 6px; }
.seg button + button { border-left: 1px solid #343b45; }
.seg button.on { background: #2c333d; color: #fff; font-weight: 600; }
.seg[data-seg=action] button[data-v=delete].on { background: #4a1d1d; color: #ffb3b3; }
.edit { display: flex; flex-direction: column; gap: 8px; }
label { display: flex; flex-direction: column; gap: 3px; color: #a7afba; font-size: 11px; }
input, textarea { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; color: #e6e9ed; background: #0b0e12; border: 1px solid #2f3640; border-radius: 6px; padding: 5px 7px; width: 100%; resize: vertical; }
input:focus, textarea:focus { outline: none; border-color: #3b82f6; }
input::placeholder, textarea::placeholder { color: #59616c; }
details summary { cursor: pointer; color: #c9d0d8; font-size: 11.5px; margin-bottom: 6px; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-bottom: 6px; }
footer { display: flex; gap: 6px; align-items: center; }

#toast { position: fixed; left: 50%; bottom: 18px; transform: translate(-50%, 20px); opacity: 0; transition: .18s; pointer-events: none; background: #e6e9ed; color: #12161b; font-size: 12.5px; font-weight: 500; padding: 8px 14px; border-radius: 8px; box-shadow: 0 6px 20px rgba(0,0,0,.4); max-width: min(92vw, 520px); text-align: center; }
#toast.on { opacity: 1; transform: translate(-50%, 0); }

@media (max-width: 600px) {
  #dlg, #dlg.left { left: 6px; right: 6px; top: auto; bottom: 6px; width: auto; max-height: 58vh; }
  #panel { left: 6px; bottom: 6px; width: calc(100vw - 12px); max-height: 34vh; }
  .grid { grid-template-columns: 1fr 1fr; }
}`;
  }
})();
