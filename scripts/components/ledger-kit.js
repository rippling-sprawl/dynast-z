/* Ledger kit — the parts of a bet ledger that do not care where the bets
 * came from: formatting, the date-range filter, the stat tiles, the
 * cumulative net chart, the by-stake / by-odds tables, and the filter
 * dropdowns, sort controls and window wiring around the table.
 *
 * Shared by Action Ledger (scripts/primary/action-ledger.js, Action Network
 * rows) and /bets/history (scripts/primary/bets-history.js, the user's own
 * Supabase bets). Each page loads its own rows and hands them in already in
 * the ledger's short-key shape; this file never fetches anything.
 *
 *   s  stake          w  to win         o  American odds
 *   n  net (null while open)            r  result: win | loss | push | void | pending
 *
 * Styling is styles/primary/action-ledger.css (the al-* classes).
 */
(function (global) {
  'use strict';

  const DAY = 86400000;

  // ---- formatting ---------------------------------------------------------
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ts = iso => (iso ? Date.parse(iso) : NaN);
  const fmtDate = (t, tz) => isNaN(t) ? '—' : new Date(t).toLocaleDateString('en-US',
    { month: 'short', day: 'numeric', year: 'numeric', timeZone: tz });
  const fmtDay = (t, tz) => isNaN(t) ? 'No date' : new Date(t).toLocaleDateString('en-US',
    { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: tz });
  const fmtStamp = t => isNaN(t) ? '—' : new Date(t).toLocaleString('en-US',
    { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  // The chart's x axis: MM.DD.YY, zero-padded, in local time.
  const fmtAxis = t => {
    const d = new Date(t), pad = n => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}.${pad(d.getDate())}.${pad(d.getFullYear() % 100)}`;
  };
  const fmtOdds = o => o == null ? '—' : (o > 0 ? '+' + o : String(o));
  // Whole dollars everywhere on the page -- no cents, ever. The sign is taken
  // after rounding, so −$0.40 reads $0, not −$0.
  const money = v => v == null ? '—' : '$' + Math.round(Math.abs(v)).toLocaleString('en-US');
  const signed = v => {
    if (v == null) return '—';
    const n = Math.round(v);
    return (n > 0 ? '+' : n < 0 ? '−' : '') + money(n);
  };
  const isoDay = t => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 10);

  // ---- date range ---------------------------------------------------------
  const RANGE_OPTS = [
    { value: '7', label: '7 days' }, { value: '30', label: '30 days' },
    { value: '60', label: '60 days' }, { value: '90', label: '90 days' },
    { value: '365', label: '365 days' }, { value: 'ytd', label: 'This year' },
    { value: 'all', label: 'All time' }, { value: 'custom', label: 'Custom…', groupStart: true },
  ];

  // [lo, hi] in epoch ms for state.range / from / to. `starts` names extra
  // ranges that run from a fixed day through today ({ pro: '2024-09-07' }).
  function dateBounds(state, starts) {
    const now = Date.now();
    const r = state.range;
    if (r === 'all') return [-Infinity, Infinity];
    if (r === 'ytd') return [new Date(new Date().getFullYear(), 0, 1).getTime(), Infinity];
    if (starts && starts[r]) return [new Date(starts[r] + 'T00:00').getTime(), Infinity];
    if (r === 'custom') {
      const lo = state.from ? new Date(state.from + 'T00:00').getTime() : -Infinity;
      const hi = state.to ? new Date(state.to + 'T23:59:59.999').getTime() : Infinity;
      return [lo, hi];
    }
    // "Last N days" runs to the present, not to the end of the slate: a
    // ticket on tonight's game is in it, next week's is not.
    const start = new Date(); start.setHours(0, 0, 0, 0);
    return [start.getTime() - (Number(r) - 1) * DAY, now];
  }

  // ---- stats --------------------------------------------------------------
  // The All view's record and money, or for any other view (a slice defined
  // by its own window) just what is in it and what is still open.
  function statTiles(rows, full) {
    const tile = (label, value, cls) =>
      `<div class="al-stat"><div class="al-stat-label">${label}</div><div class="al-stat-value ${cls || ''}">${value}</div></div>`;
    const open = rows.filter(r => r.r === 'pending');
    const risk = open.reduce((a, r) => a + (r.s || 0), 0);
    const toWin = open.reduce((a, r) => a + (r.w || 0), 0);
    if (!full) {
      return tile('Tickets', rows.length.toLocaleString()) +
        tile('Open', open.length.toLocaleString()) +
        tile('At risk', money(risk)) + tile('To win', money(toWin));
    }
    const settled = rows.filter(r => r.n != null && r.r !== 'pending');
    const w = settled.filter(r => r.r === 'win').length;
    const l = settled.filter(r => r.r === 'loss').length;
    const p = settled.length - w - l;
    const staked = settled.reduce((a, r) => a + (r.s || 0), 0);
    const net = settled.reduce((a, r) => a + r.n, 0);
    const roi = staked ? net / staked * 100 : null;
    const tone = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
    return tile('Record', `${w}-${l}${p ? '-' + p : ''}<span class="al-stat-sub">${rows.length.toLocaleString()} tickets</span>`) +
      tile('Win %', w + l ? (w / (w + l) * 100).toFixed(1) + '%' : '—') +
      tile('Staked', money(staked)) +
      tile('Net', signed(net), tone(net)) +
      tile('ROI', roi == null ? '—' : (roi > 0 ? '+' : '') + roi.toFixed(1) + '%', tone(roi)) +
      tile('Open', `${open.length} · ${money(risk)}`);
  }

  // ---- chart --------------------------------------------------------------
  // Cumulative net over the filtered, settled tickets, one point per event
  // day. One series, so no legend: the title names it. Green above zero, red
  // below, split by clip at the zero line. Colours come from CSS classes
  // rather than attributes, so a theme switch repaints it.
  const BREAK_DAYS = 30, BREAK_GAP = 14;

  // One point per day with a settled ticket, or null when there are fewer
  // than two such days to draw a line between. `timeOf` is the row's day.
  function chartPoints(rows, timeOf) {
    const byDay = new Map();
    rows.forEach(r => {
      if (r.n == null || r.r === 'pending') return;
      const t = timeOf(r);
      if (isNaN(t)) return;
      const d = isoDay(t);
      const e = byDay.get(d) || { net: 0, n: 0 };
      e.net += r.n; e.n += 1;
      byDay.set(d, e);
    });
    const days = [...byDay.keys()].sort();
    if (days.length < 2) return null;
    let run = 0;
    return days.map(d => {
      const e = byDay.get(d);
      run += e.net;
      return { t: new Date(d + 'T12:00').getTime(), day: d, net: e.net, n: e.n, cum: run };
    });
  }

  function niceTicks(min, max, count) {
    const span = max - min || 1;
    const raw = span / count;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw);
    const out = [];
    for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(Math.round(v * 100) / 100);
    return out;
  }

  // The vertical grid: calendar weeks for a window under 90 days, months for
  // anything longer. A custom range goes by its own length; one left open at
  // an end goes by the span of the bets it holds.
  function gridUnit(pts, state) {
    const r = state.range;
    if (r === 'custom') {
      const lo = state.from ? Date.parse(state.from + 'T00:00') : pts[0].t;
      const hi = state.to ? Date.parse(state.to + 'T00:00') : pts[pts.length - 1].t;
      return (hi - lo) / 864e5 < 90 ? 'week' : 'month';
    }
    return /^\d+$/.test(r) && Number(r) < 90 ? 'week' : 'month';
  }

  // Each week (from Monday) or month that starts inside (tLo, tHi], at local
  // midnight, labelled by the date it starts.
  function gridBreaks(unit, tLo, tHi) {
    const d = new Date(tLo);
    d.setHours(0, 0, 0, 0);
    if (unit === 'week') d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
    else d.setDate(1), d.setMonth(d.getMonth() + 1);
    const out = [];
    for (; d.getTime() <= tHi; unit === 'week' ? d.setDate(d.getDate() + 7) : d.setMonth(d.getMonth() + 1)) {
      const t = d.getTime();
      out.push({ t, label: fmtAxis(t), month: d.getMonth() });
    }
    return out;
  }

  // Draws `pts` (from chartPoints) into `el`. `state` carries the range,
  // from and to that pick the grid unit.
  function drawChart(el, pts, state) {
    const W = Math.max(300, Math.floor(el.clientWidth - 24));
    const H = 256;
    const mL = 62, mR = 14, mT = 30, mB = 44;
    const x0 = mL, x1 = W - mR, yTop = mT, yBot = H - mB;
    let min = Math.min(0, ...pts.map(p => p.cum));
    let max = Math.max(0, ...pts.map(p => p.cum));
    if (min === max) { min -= 1; max += 1; }
    const pad = (max - min) * 0.06;
    min -= pad; max += pad;
    const tLo = pts[0].t, tHi = pts[pts.length - 1].t;
    // More than BREAK_DAYS between settled days is an offseason: the time
    // axis skips it, leaving a BREAK_GAP-pixel slot where the line, area and
    // grid stop and the x axis carries a break mark. Each run of play between
    // breaks keeps one time scale; a run of a single day gets one day's width.
    const segs = [];
    pts.forEach((p, i) => {
      const s = segs[segs.length - 1];
      if (s && p.t - s.hi <= BREAK_DAYS * 864e5) { s.hi = p.t; s.i1 = i; } else segs.push({ lo: p.t, hi: p.t, i0: i, i1: i });
    });
    const k = (x1 - x0 - BREAK_GAP * (segs.length - 1)) / segs.reduce((a, s) => a + Math.max(s.hi - s.lo, 864e5), 0);
    let sx = x0;
    segs.forEach(s => { s.x = sx; s.w = Math.max(s.hi - s.lo, 864e5) * k; sx += s.w + BREAK_GAP; });
    const segOf = t => segs.find(s => t <= s.hi) || segs[segs.length - 1];
    const xAt = t => { const s = segOf(t); return s.x + (t - s.lo) * k; };
    const yAt = v => yTop + (1 - (v - min) / (max - min)) * (yBot - yTop);
    const zeroY = yAt(0).toFixed(1);

    // Per run: the line, held to the run's right edge (only a one-day run has
    // room past its last point), and the area under it.
    const runLine = s => pts.slice(s.i0, s.i1 + 1)
      .map((p, i) => (i ? 'L' : 'M') + xAt(p.t).toFixed(1) + ',' + yAt(p.cum).toFixed(1)).join('') +
      `L${(s.x + s.w).toFixed(1)},${yAt(pts[s.i1].cum).toFixed(1)}`;
    const line = segs.map(runLine).join('');
    const area = segs.map(s => `M${s.x.toFixed(1)},${zeroY}` + runLine(s).replace(/^M/, 'L') +
      `L${(s.x + s.w).toFixed(1)},${zeroY}Z`).join('');
    // A horizontal rule, broken across every offseason.
    const hRule = (cls, y) => segs.map(s =>
      `<line class="${cls}" x1="${s.x.toFixed(1)}" x2="${(s.x + s.w).toFixed(1)}" y1="${y}" y2="${y}"/>`).join('');
    const axisBreaks = segs.slice(1).map(s => {
      const cx = s.x - BREAK_GAP / 2;
      return '<g class="al-break">' +
        [-3, 3].map(d => `<line x1="${(cx + d - 3).toFixed(1)}" x2="${(cx + d + 3).toFixed(1)}" y1="${yBot + 5}" y2="${yBot - 5}"/>`).join('') +
        '</g>';
    }).join('');
    const ticks = niceTicks(min, max, 4);
    const short = v => (v < 0 ? '−' : '') + '$' + (Math.abs(v) >= 1000
      ? (Math.abs(v) / 1000).toFixed(Math.abs(v) >= 10000 ? 0 : 1) + 'k' : Math.round(Math.abs(v)));
    // A line at every break; a label on as many as fit, thinned so labels
    // stay ~64px apart: every nth week, or months on a calendar step (every
    // 2nd, quarter, half, year) so January, and its year, is always kept. None so
    // near either end that it runs into the first or last day's date, which
    // are always labelled, so even a window with no break in it is dated.
    const unit = gridUnit(pts, state);
    // Grid lines only inside a run, labels kept clear of the break marks too.
    const breaks = gridBreaks(unit, tLo, tHi).filter(b => segs.some(s => b.t >= s.lo && b.t <= s.hi));
    let every = Math.max(1, Math.ceil(64 / ((x1 - x0) / Math.max(1, breaks.length))));
    if (unit === 'month') every = [1, 2, 3, 6, 12].find(n => n >= every) || 12;
    const vGrid = breaks.map((b, i) => {
      const x = xAt(b.t), s = segOf(b.t);
      const label = (unit === 'month' ? b.month % every === 0 : i % every === 0) && x - x0 > 72 && x1 - x > 72 &&
        (s === segs[0] || x - s.x > 24) && (s === segs[segs.length - 1] || s.x + s.w - x > 24)
        ? `<text class="al-ax" x="${x.toFixed(1)}" y="${yBot + 18}" text-anchor="middle">${b.label}</text>` : '';
      return `<line class="al-grid" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${yTop}" y2="${yBot}"/>` + label;
    }).join('') + [[tLo, 'start'], [tHi, 'end']].map(([t, anchor]) =>
      `<text class="al-ax" x="${xAt(t).toFixed(1)}" y="${yBot + 18}" text-anchor="${anchor}">${fmtAxis(t)}</text>`).join('');
    const total = pts[pts.length - 1].cum;

    el.innerHTML =
      `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Cumulative net profit for the filtered bets, ${signed(total)} over ${pts.length} days">` +
        '<defs>' +
          `<clipPath id="al-up"><rect x="${x0}" y="0" width="${x1 - x0}" height="${zeroY}"/></clipPath>` +
          `<clipPath id="al-down"><rect x="${x0}" y="${zeroY}" width="${x1 - x0}" height="${H}"/></clipPath>` +
        '</defs>' +
        `<text class="al-title" x="${x0}" y="16">Cumulative net · <tspan class="${total >= 0 ? 'al-pos' : 'al-neg'}">${signed(total)}</tspan></text>` +
        ticks.map(v => hRule('al-grid', yAt(v).toFixed(1)) +
          `<text class="al-ax" x="${x0 - 8}" y="${(yAt(v) + 3.5).toFixed(1)}" text-anchor="end">${short(v)}</text>`).join('') +
        vGrid +
        // The x title, under the dates, names what the vertical lines mark.
        // The y axis has none: the chart's title already says what it counts.
        `<text class="al-ax-title" x="${((x0 + x1) / 2).toFixed(1)}" y="${H - 4}" text-anchor="middle">Date · by ${unit}</text>` +
        hRule('al-zero', zeroY) + axisBreaks +
        `<path class="al-area-up" d="${area}" clip-path="url(#al-up)"/>` +
        `<path class="al-area-down" d="${area}" clip-path="url(#al-down)"/>` +
        `<path class="al-line-up" d="${line}" clip-path="url(#al-up)"/>` +
        `<path class="al-line-down" d="${line}" clip-path="url(#al-down)"/>` +
        `<line class="al-cross" x1="0" x2="0" y1="${yTop}" y2="${yBot}" visibility="hidden"/>` +
        `<circle class="al-dot" r="4.5" visibility="hidden"/>` +
        `<rect class="al-hit" x="${x0}" y="${yTop}" width="${x1 - x0}" height="${yBot - yTop}"/>` +
      '</svg><div class="al-tip" hidden></div>';

    const svg = el.querySelector('svg');
    const hit = svg.querySelector('.al-hit');
    const cross = svg.querySelector('.al-cross'), dot = svg.querySelector('.al-dot'), tip = el.querySelector('.al-tip');
    const hide = () => { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.hidden = true; };
    const move = e => {
      const box = svg.getBoundingClientRect();
      // Nearest on screen, not in time: the axis skips the offseasons.
      const x = (e.clientX - box.left) * (W / box.width);
      let best = 0;
      for (let i = 1; i < pts.length; i++) if (Math.abs(xAt(pts[i].t) - x) < Math.abs(xAt(pts[best].t) - x)) best = i;
      const p = pts[best];
      const px = xAt(p.t), py = yAt(p.cum);
      cross.setAttribute('x1', px); cross.setAttribute('x2', px);
      cross.setAttribute('visibility', 'visible');
      dot.setAttribute('cx', px); dot.setAttribute('cy', py);
      dot.setAttribute('class', 'al-dot ' + (p.cum >= 0 ? 'al-dot-up' : 'al-dot-down'));
      dot.setAttribute('visibility', 'visible');
      tip.innerHTML = `<div class="al-tip-date">${fmtDate(p.t)}</div>` +
        `<div><span class="al-tip-k">Cumulative</span> <b class="${p.cum >= 0 ? 'al-pos' : 'al-neg'}">${signed(p.cum)}</b></div>` +
        `<div><span class="al-tip-k">That day</span> ${signed(p.net)} · ${p.n} bet${p.n === 1 ? '' : 's'}</div>`;
      tip.hidden = false;
      const scale = box.width / W;
      const left = px * scale + 12;
      tip.style.left = Math.min(left, box.width - tip.offsetWidth - 4) + 'px';
      tip.style.top = Math.max(4, py * scale - tip.offsetHeight - 10) + 'px';
    };
    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerdown', move);
    hit.addEventListener('pointerleave', hide);
  }

  // ---- by stake, by odds --------------------------------------------------
  // The settled tickets in the filter, banded two ways: by stake in units of
  // UNIT dollars, and by American odds. Each band takes values from its
  // `min` up to the band above. American odds order straight from favorite
  // to longshot (−200 < −110 < +100 < +1000), so they band on the raw number.
  const UNIT = 100;
  const STAKE_BANDS = [
    { min: 2, label: '2u+' }, { min: 1, label: '1–2u' },
    { min: 0.5, label: '0.5–1u' }, { min: -Infinity, label: '<0.5u' },
  ];
  const ODDS_BANDS = [
    { min: 1000, label: '+1000 or longer' }, { min: 300, label: '+300 to +999' },
    { min: 150, label: '+150 to +299' }, { min: 100, label: '+100 to +149' },
    { min: -120, label: '−120 to −100' }, { min: -199, label: '−199 to −121' },
    { min: -Infinity, label: '−200 or shorter' },
  ];
  function bandTable(rows, caption, colLabel, bands, valueOf) {
    const agg = () => ({ w: 0, l: 0, net: 0, n: 0 });
    const by = bands.map(agg), none = agg(), total = agg();
    rows.forEach(r => {
      if (r.n == null || r.r === 'pending') return;
      const v = valueOf(r);
      const a = v == null ? none : by[bands.findIndex(b => v >= b.min)];
      for (const t of [a, total]) {
        t.n += 1;
        if (r.r === 'win') t.w += 1; else if (r.r === 'loss') t.l += 1;
        t.net += r.n;
      }
    });
    const tone = v => v > 0 ? 'al-pos' : v < 0 ? 'al-neg' : '';
    const row = (label, a, cls) => `<tr class="${cls || ''}"><th scope="row">${label}</th>` +
      `<td class="al-r al-num">${a.w.toLocaleString()}</td><td class="al-r al-num">${a.l.toLocaleString()}</td>` +
      `<td class="al-r al-num ${tone(Math.round(a.net))}">${signed(a.net)}</td></tr>`;
    return `<table class="al-table al-outlook"><caption class="al-outlook-cap">${caption}</caption>` +
      `<thead><tr><th scope="col">${colLabel}</th><th scope="col" class="al-r">Win</th><th scope="col" class="al-r">Loss</th>` +
      '<th scope="col" class="al-r">Net ($)</th></tr></thead><tbody>' +
      bands.map((b, i) => row(b.label, by[i])).join('') +
      (none.n ? row('No odds', none) : '') +
      row('Total', total, 'al-outlook-total') + '</tbody></table>';
  }
  // Fills the two band boxes, or hides them when `on` is false.
  function renderBands(unitsEl, oddsEl, rows, on) {
    unitsEl.hidden = oddsEl.hidden = !on;
    if (!on) return;
    unitsEl.innerHTML = bandTable(rows, `By stake · 1u = ${money(UNIT)}`, 'Stake', STAKE_BANDS, r => (r.s || 0) / UNIT);
    oddsEl.innerHTML = bandTable(rows, 'By odds', 'Odds', ODDS_BANDS, r => r.o == null ? null : r.o);
  }

  // ---- sticky head --------------------------------------------------------
  // Holds the column head just under the site header once the table's top
  // passes it, and lets it go with the table's last row. The wrap scrolls
  // sideways, which rules out `top: sticky` against the page (see the CSS),
  // so the head's cells are moved by transform: they still scroll sideways
  // with their columns, and the first keeps its left pin.
  function pinHead(head) {
    const table = head.parentElement;
    const top = global.Sticky ? Sticky.topOf([document.querySelector('header.site-header')]) : 0;
    const box = table.getBoundingClientRect();
    const dy = Math.max(0, Math.min(top - box.top, box.height - head.offsetHeight));
    const t = dy ? `translateY(${dy}px)` : '';
    head.querySelectorAll('th').forEach(th => { th.style.transform = t; });
  }

  // Keeps the head pinned on scroll (once a frame), and on resize redraws
  // the chart once the resize settles.
  function wireWindow(pin, redraw) {
    let frame = 0;
    global.addEventListener('scroll', () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; pin(); });
    }, { passive: true });
    let timer;
    global.addEventListener('resize', () => {
      pin();
      clearTimeout(timer);
      timer = setTimeout(redraw, 120);
    });
  }

  // ---- filter pickers -----------------------------------------------------
  // Each filter is one of the schedule's dropdowns (nfl-pickers.js): a button
  // showing state[key], over a menu of .dd-opt buttons carrying data-v.
  // `find(key)` gives a filter's { dd, menu, btn } elements; a picked option
  // goes to onPick(key, value).
  function pickers(state, keys, find, onPick) {
    const all = {};
    keys.forEach(key => {
      const { dd: box, menu, btn } = find(key);
      const dd = registerDropdown(box);
      menu.addEventListener('click', e => {
        const opt = e.target.closest('.dd-opt');
        if (!opt || !menu.contains(opt)) return;
        closeDropdown(dd, true);
        onPick(key, opt.getAttribute('data-v'));
      });
      all[key] = { menu, btn, opts: [] };
    });
    const sync = key => {
      const p = all[key];
      const hit = p.opts.find(o => o.value === state[key]) || p.opts[0];
      syncOptionMenu(p.btn, p.menu, state[key], hit ? hit.label : '', 'v');
    };
    return {
      set(key, opts) {
        all[key].opts = opts;
        buildOptionMenu(all[key].menu, opts, 'v');
      },
      syncAll: () => keys.forEach(sync),
    };
  }

  // The state change for picking `v` on filter `key`. Custom… is seeded with
  // the window it replaces, rather than empty.
  function pickPatch(state, key, v, bounds) {
    const patch = { [key]: v };
    if (key === 'range' && v === 'custom' && !state.from && !state.to) {
      const [lo, hi] = bounds();
      if (isFinite(lo)) patch.from = isoDay(lo);
      patch.to = isoDay(isFinite(hi) ? hi : Date.now());
    }
    return patch;
  }

  // ---- sorting ------------------------------------------------------------
  // The table's sort, kept per view in sorts[state.view]: a button in each
  // column head, and on a phone a dropdown of the sortable columns beside a
  // button that flips the direction. COL[k] gives a column's label (`name`
  // in the menu if the head is cut short), first direction `dir`, and
  // `right` / `desk` / `cls` / `nosort`. dateSort() is the view's default
  // order; onSort repaints after any change.
  function sorter({ els, COL, sorts, state, dateSort, sortDd, onSort }) {
    const label = k => COL[k].name || COL[k].label;

    function head(cols) {
      const s = sorts[state.view];
      els.head.innerHTML = '<tr>' + cols.map(k => {
        const c = COL[k];
        const cls = [c.right && 'al-r', c.desk && 'al-desk', c.cls].filter(Boolean).join(' ');
        if (c.nosort) return `<th class="${cls}"><span class="al-sort al-sort-off">${c.label}</span></th>`;
        const active = s.key === k;
        return `<th class="${cls}" aria-sort="${active ? (s.dir === 'asc' ? 'ascending' : 'descending') : 'none'}">` +
          `<button type="button" class="al-sort" data-sort="${k}">${c.label}${active ? Sort.arrow(s.dir) : ''}</button></th>`;
      }).join('') + '</tr>';
    }

    // `keys` is every column the view sorts by -- the desktop-only ones and
    // the day included.
    function bar(keys) {
      const s = sorts[state.view];
      buildOptionMenu(els.sortMenu, keys.filter(k => !COL[k].nosort)
        .map(k => ({ value: k, label: label(k) })), 'sort');
      syncOptionMenu(els.sortBtn, els.sortMenu, s.key, label(s.key), 'sort');
      els.dir.textContent = s.dir === 'asc' ? '▲' : '▼';
      els.dir.setAttribute('aria-label', s.dir === 'asc' ? 'Ascending, tap for descending' : 'Descending, tap for ascending');
    }

    els.head.addEventListener('click', e => {
      const b = e.target.closest('[data-sort]');
      if (!b) return;
      const k = b.dataset.sort;
      // A third click on a column hands the order back to the date.
      const cur = sorts[state.view], first = COL[k].dir || 'asc';
      sorts[state.view] = cur.key === k && cur.dir !== first ? dateSort() : Sort.toggle(cur, k, first);
      onSort();
    });
    // Picking a column in the menu starts it in its own first direction.
    const dd = registerDropdown(sortDd);
    els.sortMenu.addEventListener('click', e => {
      const opt = e.target.closest('.dd-opt');
      if (!opt || !els.sortMenu.contains(opt)) return;
      closeDropdown(dd, true);
      const k = opt.getAttribute('data-sort');
      if (k !== sorts[state.view].key) sorts[state.view] = { key: k, dir: COL[k].dir || 'asc' };
      onSort();
    });
    els.dir.addEventListener('click', () => {
      const s = sorts[state.view];
      sorts[state.view] = { key: s.key, dir: s.dir === 'asc' ? 'desc' : 'asc' };
      onSort();
    });

    return { head, bar };
  }

  global.LedgerKit = {
    DAY, esc, ts, fmtDate, fmtDay, fmtStamp, fmtOdds, money, signed, isoDay,
    RANGE_OPTS, dateBounds, statTiles, chartPoints, drawChart, renderBands, pinHead,
    wireWindow, pickers, pickPatch, sorter,
  };
})(window);
