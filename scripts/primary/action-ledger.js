/* Action Ledger — every Action Network bet, filtered, sorted and charted.
 *
 * Admin-only. The rows come from /api/action-ledger, which checks X-User-Id
 * against users.role, so requireAdmin() below is only the UI half of the gate.
 * Row shape (short keys) is documented in scripts/build_action_ledger.py.
 *
 * Three views over one filter state:
 *   all      every ticket whose event date is in the date range (default 60d),
 *            with a cumulative P/L chart over exactly the filtered set
 *   pending  ungraded tickets that end in the next 14 days
 *   futures  NFL tickets that end on or after Jan 1 2027
 * Type, league, team, result and search narrow all three; the date range only
 * applies to `all`, since the other two are defined by a date window of their own.
 *
 * Filters live in the query string so a view is linkable and survives a reload.
 *
 * With the type filter on Future, every view adds a Chances column (the win
 * chance as a percent: what the odds imply until an admin types their own,
 * which POSTs to /api/action-ledger, is kept server-side, and from then on is
 * the ticket's chance -- there is no going back to the odds') and an outlook
 * table that buckets the open tickets by that chance. With it come a Chances
 * filter (drop the 0% and/or 100% tickets), and Type and Net drop out to
 * make room.
 *
 * Beside it, a Now column says where each open future stands today -- a
 * reference chance from a live market price or a pace model, and under it the
 * stats behind it. That is reference only, written by
 * scripts/build_futures_status.py; it never changes a chance.
 */
(function () {
  'use strict';

  if (!requireAdmin('/')) return;

  const DAY = 86400000;
  const PAGE = 300;
  const PENDING_DAYS = 14;
  // Action Network closes a ticket's day at 23:59:59 Pacific (ends_at is
  // 07:59:59Z), so "ends after Jan 1 2027" is measured from Pacific midnight,
  // and end dates are printed in Pacific time so a Jan 3 ticket reads Jan 3.
  const FUTURES_FROM = Date.parse('2027-01-01T08:00:00Z');
  const AN_TZ = 'America/Los_Angeles';

  const TYPE_ORDER = ['Spread', 'Moneyline', 'Total', 'Prop', 'Parlay', 'Teaser',
    'Future', 'Custom', 'Competition', 'Other'];
  // Outlook buckets for open futures, by win chance in whole percent: a ticket
  // goes in the first bucket whose floor it meets, so toss-up is 40-60
  // inclusive, lean win 61-69 and lean loss 30-39. Win (100) and Loss (0) are
  // decided bets that have not paid yet -- an over already cleared, a player
  // out for the season -- so they sit at the two ends on their own.
  const OUTLOOK = [
    { key: 'win', label: 'Win', min: 100 },
    { key: 'likely-win', label: 'Likely win', min: 70 },
    { key: 'lean-win', label: 'Lean win', min: 61 },
    { key: 'toss-up', label: 'Toss-up', min: 40 },
    { key: 'lean-loss', label: 'Lean loss', min: 30 },
    { key: 'likely-loss', label: 'Likely loss', min: 1 },
    { key: 'loss', label: 'Loss', min: 0 },
  ];
  const RESULT_LABEL = { win: 'Won', loss: 'Lost', push: 'Push', pending: 'Pending', void: 'Void' };

  const $ = id => document.getElementById(id);
  const els = {
    sub: $('al-sub'), stats: $('al-stats'), graph: $('al-graph'), units: $('al-units'), odds: $('al-odds'), buckets: $('al-buckets'),
    head: $('al-head'), body: $('al-body'), more: $('al-more'), asof: $('al-asof'),
    sortBtn: $('f-sort'), sortMenu: $('sort-menu'), dir: $('f-dir'),
    refresh: $('al-refresh'), refreshNote: $('al-refresh-note'),
    from: $('f-from'), to: $('f-to'), q: $('f-q'),
    reset: $('f-reset'), tabs: document.querySelectorAll('.al-tab'),
  };

  let ROWS = [];
  let META = {};
  let CHANCES = {};
  let STATUS = {};
  let shown = PAGE;
  let lastChart = null;
  const expanded = new Set();

  const DEFAULTS = { view: 'all', range: '60', from: '', to: '', type: '', league: '', team: '', result: '', chance: '', q: '' };
  const state = Object.assign({}, DEFAULTS);
  // What a view opens with, over DEFAULTS: Futures is for working the
  // chances, so it lands on the futures with a live chance, the likeliest first.
  const VIEW_DEFAULTS = { futures: { type: 'Future', chance: 'live' } };
  const VIEW_SORT = {
    all: { key: 'date', dir: 'desc' },
    pending: { key: 'ends', dir: 'asc' },
    futures: { key: 'chance', dir: 'desc' },
  };
  const sorts = {};
  const resetSort = view => { sorts[view] = Object.assign({}, VIEW_SORT[view]); };
  Object.keys(VIEW_SORT).forEach(resetSort);

  // ---- formatting ---------------------------------------------------------
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ts = iso => (iso ? Date.parse(iso) : NaN);
  const eventTime = r => ts(r.st || r.pl);
  const fmtDate = (t, tz) => isNaN(t) ? '—' : new Date(t).toLocaleDateString('en-US',
    { month: 'short', day: 'numeric', year: 'numeric', timeZone: tz });
  const fmtDay = (t, tz) => isNaN(t) ? 'No date' : new Date(t).toLocaleDateString('en-US',
    { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: tz });
  const fmtStamp = t => isNaN(t) ? '—' : new Date(t).toLocaleString('en-US',
    { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const fmtOdds = o => o == null ? '—' : (o > 0 ? '+' + o : String(o));
  // Whole dollars everywhere on the page -- no cents, ever. The sign is taken
  // after rounding, so −$0.40 reads $0, not −$0.
  const money = v => v == null ? '—' : '$' + Math.round(Math.abs(v)).toLocaleString('en-US');
  const signed = v => {
    if (v == null) return '—';
    const n = Math.round(v);
    return (n > 0 ? '+' : n < 0 ? '−' : '') + money(n);
  };
  const league = lg => lg ? lg.toUpperCase().replace(/_/g, ' ') : '—';
  // American odds -> implied win chance, in percent (vig left in).
  const implied = o => o == null || o === 0 ? null : o > 0 ? 10000 / (o + 100) : -o * 100 / (-o + 100);
  const hasOwnChance = r => CHANCES[r.id] != null;
  // Chances are whole percents everywhere -- shown, bucketed and weighed --
  // whether typed or implied by the odds.
  const chanceOf = r => {
    const v = hasOwnChance(r) ? CHANCES[r.id] : implied(r.o);
    return v == null ? null : Math.round(v);
  };
  const pct = v => v == null ? '—' : v + '%';
  // Only a live bet has a standing: pending and not yet past its end. A graded
  // or finished one never shows one, even if an older push still carries it.
  const isOpen = r => r.r === 'pending' && !(ts(r.en) <= Date.now());
  const statusOf = r => isOpen(r) ? STATUS[r.id] : null;
  const nowOf = r => { const s = statusOf(r); return s && s.c != null ? s.c : null; };
  // How far apart the typed chance and today's reference must be before the
  // Now cell flags it as worth a second look.
  const NOW_GAP = 15;
  const showChances = () => state.type === 'Future';
  const isoDay = t => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 10);

  // ---- query string -------------------------------------------------------
  function readUrl() {
    const p = new URLSearchParams(location.search);
    // A bare ?view=futures opens like the tab does; a link that names its own
    // type or chance filter keeps them.
    if (!p.has('type') && !p.has('chance')) Object.assign(state, VIEW_DEFAULTS[p.get('view')]);
    for (const k of Object.keys(DEFAULTS)) if (p.has(k)) state[k] = p.get(k);
  }
  function writeUrl() {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(state)) if (v !== DEFAULTS[k]) p.set(k, v);
    const qs = p.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
  }

  // ---- filtering ----------------------------------------------------------
  function dateBounds() {
    const now = Date.now();
    const r = state.range;
    if (r === 'all') return [-Infinity, Infinity];
    if (r === 'ytd') return [new Date(new Date().getFullYear(), 0, 1).getTime(), Infinity];
    if (r === 'pro') return [new Date(PRO_START + 'T00:00').getTime(), Infinity];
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

  // A parlay with a futures leg is typed Future but is still a parlay, so it
  // carries both types: both chips, and either filter finds it.
  const GROUP_TYPE = { parlay: 'Parlay', teaser: 'Teaser' };
  function typesOf(r) {
    const g = GROUP_TYPE[r.k];
    return g && g !== r.t ? [r.t, g] : [r.t];
  }

  function matchesShared(r) {
    if (state.type && !typesOf(r).includes(state.type)) return false;
    if (state.league && r.lg !== state.league) return false;
    if (state.team) {
      const [lg, team] = state.team.split('|');
      if (r.lg !== lg || !(r.tm || []).includes(team)) return false;
    }
    if (state.result && r.r !== state.result) return false;
    if (showChances() && state.chance) {
      const c = chanceOf(r);
      if (c === 0 && state.chance !== 'no100') return false;
      if (c === 100 && state.chance !== 'no0') return false;
    }
    if (state.q) {
      const hay = (r.d + ' ' + (r.x || '') + ' ' + (r.m || '') + ' ' + (r.sub || '') + ' ' +
        (r.legs || []).map(l => l.d + ' ' + (l.m || '')).join(' ')).toLowerCase();
      if (!state.q.toLowerCase().split(/\s+/).every(w => hay.includes(w))) return false;
    }
    return true;
  }

  function inView(r, view) {
    if (view === 'pending') {
      const end = ts(r.en), now = Date.now();
      return r.r === 'pending' && end >= now && end <= now + PENDING_DAYS * DAY;
    }
    if (view === 'futures') return r.lg === 'nfl' && ts(r.en) >= FUTURES_FROM;
    const [lo, hi] = dateBounds();
    const t = eventTime(r);
    return t >= lo && t <= hi;
  }

  const filtered = () => ROWS.filter(r => inView(r, state.view) && matchesShared(r));

  // ---- filter pickers -----------------------------------------------------
  // Each filter is one of the schedule's dropdowns (nfl-pickers.js): a button
  // showing the value, over a menu of .dd-opt buttons carrying data-v.
  const PICKERS = {};
  // "Since Pro": the day the betting went pro, through today.
  const PRO_START = '2024-09-07';
  const RANGE_OPTS = [
    { value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' },
    { value: '60', label: 'Last 60 days' }, { value: '90', label: 'Last 90 days' },
    { value: '365', label: 'Last 365 days' }, { value: 'ytd', label: 'This year' },
    { value: 'pro', label: 'Since Pro' }, { value: 'all', label: 'All time' }, { value: 'custom', label: 'Custom…', groupStart: true },
  ];
  const RESULT_OPTS = [{ value: '', label: 'Any result' }].concat(
    ['win', 'loss', 'push', 'pending'].map(v => ({ value: v, label: RESULT_LABEL[v] })));
  const CHANCE_OPTS = [
    { value: '', label: 'Any chance' }, { value: 'live', label: 'Exclude 0% & 100%' },
    { value: 'no0', label: 'Exclude 0%' }, { value: 'no100', label: 'Exclude 100%' },
  ];

  function picker(key) {
    const dd = registerDropdown($('dd-' + key));
    const menu = $(key + '-menu');
    menu.addEventListener('click', e => {
      const opt = e.target.closest('.dd-opt');
      if (!opt || !menu.contains(opt)) return;
      closeDropdown(dd, true);
      pick(key, opt.getAttribute('data-v'));
    });
    PICKERS[key] = { dd, menu, btn: $('f-' + key), opts: [] };
  }
  function setOptions(key, opts) {
    PICKERS[key].opts = opts;
    buildOptionMenu(PICKERS[key].menu, opts, 'v');
  }
  function syncPicker(key) {
    const p = PICKERS[key];
    const hit = p.opts.find(o => o.value === state[key]) || p.opts[0];
    syncOptionMenu(p.btn, p.menu, state[key], hit ? hit.label : '', 'v');
  }

  function fillOptions() {
    setOptions('range', RANGE_OPTS);
    setOptions('result', RESULT_OPTS);
    setOptions('chance', CHANCE_OPTS);
    const types = new Set(ROWS.flatMap(typesOf));
    setOptions('type', [{ value: '', label: 'All types' }].concat(
      TYPE_ORDER.filter(t => types.has(t)).map(t => ({ value: t, label: t }))));

    const counts = {};
    ROWS.forEach(r => { if (r.lg) counts[r.lg] = (counts[r.lg] || 0) + 1; });
    setOptions('league', [{ value: '', label: 'All leagues' }].concat(Object.keys(counts)
      .sort((a, b) => counts[b] - counts[a])
      .map(lg => ({ value: lg, label: league(lg), note: counts[lg].toLocaleString() }))));
    fillTeams();
  }

  // Team names repeat across leagues (Cardinals, Giants, Kings), so a team is
  // always a league + name pair, grouped by league when none is chosen.
  function fillTeams() {
    const byLeague = {};
    ROWS.forEach(r => {
      if (!r.tm || !r.lg || (state.league && r.lg !== state.league)) return;
      const set = byLeague[r.lg] = byLeague[r.lg] || new Set();
      r.tm.forEach(t => set.add(t));
    });
    // With no league picked, each league is its own run in the menu, ruled
    // off from the last and its name noted on every team in it.
    const groups = state.league ? [state.league]
      : Object.keys(byLeague).sort((a, b) => byLeague[b].size - byLeague[a].size);
    const opts = [{ value: '', label: 'All teams' }];
    groups.forEach(lg => [...(byLeague[lg] || [])].sort().forEach((t, i) => opts.push({
      value: lg + '|' + t, label: t, groupStart: i === 0,
      note: state.league ? '' : league(lg),
    })));
    setOptions('team', opts);
    if (state.team && !opts.some(o => o.value === state.team)) state.team = '';
  }

  function syncControls() {
    ['range', 'type', 'league', 'team', 'result', 'chance'].forEach(syncPicker);
    els.from.value = state.from;
    els.to.value = state.to;
    if (els.q.value.trim() !== state.q) els.q.value = state.q;
    document.querySelectorAll('.al-date-only').forEach(el => {
      el.hidden = state.view !== 'all' || (el.classList.contains('al-custom') && state.range !== 'custom');
    });
    document.querySelectorAll('.al-chance-only').forEach(el => { el.hidden = !showChances(); });
    els.tabs.forEach(t => t.setAttribute('aria-selected', String(t.dataset.view === state.view)));
  }

  // ---- stats --------------------------------------------------------------
  function renderStats(rows) {
    const tile = (label, value, cls) =>
      `<div class="al-stat"><div class="al-stat-label">${label}</div><div class="al-stat-value ${cls || ''}">${value}</div></div>`;
    const open = rows.filter(r => r.r === 'pending');
    const risk = open.reduce((a, r) => a + (r.s || 0), 0);
    const toWin = open.reduce((a, r) => a + (r.w || 0), 0);
    if (state.view !== 'all') {
      els.stats.innerHTML = tile('Tickets', rows.length.toLocaleString()) +
        tile('Open', open.length.toLocaleString()) +
        tile('At risk', money(risk)) + tile('To win', money(toWin));
      return;
    }
    const settled = rows.filter(r => r.n != null && r.r !== 'pending');
    const w = settled.filter(r => r.r === 'win').length;
    const l = settled.filter(r => r.r === 'loss').length;
    const p = settled.length - w - l;
    const staked = settled.reduce((a, r) => a + (r.s || 0), 0);
    const net = settled.reduce((a, r) => a + r.n, 0);
    const roi = staked ? net / staked * 100 : null;
    const tone = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
    els.stats.innerHTML =
      tile('Record', `${w}-${l}${p ? '-' + p : ''}<span class="al-stat-sub">${rows.length.toLocaleString()} tickets</span>`) +
      tile('Win %', w + l ? (w / (w + l) * 100).toFixed(1) + '%' : '—') +
      tile('Staked', money(staked)) +
      tile('Net', signed(net), tone(net)) +
      tile('ROI', roi == null ? '—' : (roi > 0 ? '+' : '') + roi.toFixed(1) + '%', tone(roi)) +
      tile('Open', `${open.length} · ${money(risk)}`);
  }

  // ---- chart --------------------------------------------------------------
  // Cumulative net over the filtered, settled tickets, one point per event
  // day. One series, so no legend: the title names it. Green above zero, red
  // below, split by clip at the zero line as on /bets/history. Colours come
  // from CSS classes rather than attributes, so a theme switch repaints it.
  const BREAK_DAYS = 30, BREAK_GAP = 14;

  function renderChart(rows) {
    if (state.view !== 'all') { els.graph.hidden = true; lastChart = null; return; }
    els.graph.hidden = false;
    const byDay = new Map();
    rows.forEach(r => {
      if (r.n == null || r.r === 'pending') return;
      const t = eventTime(r);
      if (isNaN(t)) return;
      const d = isoDay(t);
      const e = byDay.get(d) || { net: 0, n: 0 };
      e.net += r.n; e.n += 1;
      byDay.set(d, e);
    });
    const days = [...byDay.keys()].sort();
    if (days.length < 2) {
      els.graph.innerHTML = '<div class="al-graph-empty">Not enough settled bets in this filter to chart.</div>';
      lastChart = null;
      return;
    }
    let run = 0;
    const pts = days.map(d => {
      const e = byDay.get(d);
      run += e.net;
      return { t: new Date(d + 'T12:00').getTime(), day: d, net: e.net, n: e.n, cum: run };
    });
    lastChart = pts;
    drawChart(pts);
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
  function gridUnit(pts) {
    const r = state.range;
    if (r === 'custom') {
      const lo = state.from ? Date.parse(state.from + 'T00:00') : pts[0].t;
      const hi = state.to ? Date.parse(state.to + 'T00:00') : pts[pts.length - 1].t;
      return (hi - lo) / 864e5 < 90 ? 'week' : 'month';
    }
    return /^\d+$/.test(r) && Number(r) < 90 ? 'week' : 'month';
  }

  // Each week (from Monday) or month that starts inside (tLo, tHi], at local
  // midnight, with its label: a week by the date it starts, a month by name,
  // the year added on January.
  function gridBreaks(unit, tLo, tHi) {
    const d = new Date(tLo);
    d.setHours(0, 0, 0, 0);
    if (unit === 'week') d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
    else d.setDate(1), d.setMonth(d.getMonth() + 1);
    const out = [];
    for (; d.getTime() <= tHi; unit === 'week' ? d.setDate(d.getDate() + 7) : d.setMonth(d.getMonth() + 1)) {
      const t = d.getTime();
      const label = unit === 'week'
        ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        : d.toLocaleDateString('en-US', d.getMonth() === 0 ? { month: 'short', year: 'numeric' } : { month: 'short' });
      out.push({ t, label, month: d.getMonth() });
    }
    return out;
  }

  function drawChart(pts) {
    const W = Math.max(300, Math.floor(els.graph.clientWidth - 24));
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
    // stay ~56px apart: every nth week, or months on a calendar step (every
    // 2nd, quarter, half, year) so January, and its year, is always kept. None so
    // near either end that it runs into the first or last day's date, which
    // are always labelled, so even a window with no break in it is dated.
    const unit = gridUnit(pts);
    // Grid lines only inside a run, labels kept clear of the break marks too.
    const breaks = gridBreaks(unit, tLo, tHi).filter(b => segs.some(s => b.t >= s.lo && b.t <= s.hi));
    let every = Math.max(1, Math.ceil(56 / ((x1 - x0) / Math.max(1, breaks.length))));
    if (unit === 'month') every = [1, 2, 3, 6, 12].find(n => n >= every) || 12;
    const vGrid = breaks.map((b, i) => {
      const x = xAt(b.t), s = segOf(b.t);
      const label = (unit === 'month' ? b.month % every === 0 : i % every === 0) && x - x0 > 72 && x1 - x > 72 &&
        (s === segs[0] || x - s.x > 24) && (s === segs[segs.length - 1] || s.x + s.w - x > 24)
        ? `<text class="al-ax" x="${x.toFixed(1)}" y="${yBot + 18}" text-anchor="middle">${b.label}</text>` : '';
      return `<line class="al-grid" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${yTop}" y2="${yBot}"/>` + label;
    }).join('') + [[tLo, 'start'], [tHi, 'end']].map(([t, anchor]) =>
      `<text class="al-ax" x="${xAt(t).toFixed(1)}" y="${yBot + 18}" text-anchor="${anchor}">${fmtDate(t)}</text>`).join('');
    const total = pts[pts.length - 1].cum;

    els.graph.innerHTML =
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
        `<line class="al-cross" id="al-cross" x1="0" x2="0" y1="${yTop}" y2="${yBot}" visibility="hidden"/>` +
        `<circle class="al-dot" id="al-dot" r="4.5" visibility="hidden"/>` +
        `<rect class="al-hit" x="${x0}" y="${yTop}" width="${x1 - x0}" height="${yBot - yTop}"/>` +
      '</svg><div class="al-tip" id="al-tip" hidden></div>';

    const svg = els.graph.querySelector('svg');
    const hit = svg.querySelector('.al-hit');
    const cross = $('al-cross'), dot = $('al-dot'), tip = $('al-tip');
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

  // ---- outlook ------------------------------------------------------------
  // The open futures in the filter, bucketed by win chance. Expected is the
  // chance-weighted net: p * to-win - (1 - p) * stake.
  function renderBuckets(rows) {
    if (!showChances()) { els.buckets.hidden = true; return; }
    els.buckets.hidden = false;
    const open = rows.filter(r => r.r === 'pending');
    const agg = () => ({ n: 0, s: 0, w: 0, ev: 0 });
    const by = Object.fromEntries(OUTLOOK.map(b => [b.key, agg()]));
    const total = agg(), unrated = agg();
    open.forEach(r => {
      const c = chanceOf(r);
      const a = c == null ? unrated : by[OUTLOOK.find(b => c >= b.min).key];
      const p = (c || 0) / 100, s = r.s || 0, w = r.w || 0;
      for (const t of c == null ? [a] : [a, total]) {
        t.n += 1; t.s += s; t.w += w;
        if (c != null) t.ev += p * w - (1 - p) * s;
      }
    });
    // At the odds' own chances, expected is zero by construction; round off
    // the float dust so it reads $0, not +$0 or −$0.01.
    open.length && [total, unrated, ...Object.values(by)].forEach(a => { a.ev = Math.round(a.ev) || 0; });
    const tone = v => v > 0 ? 'al-pos' : v < 0 ? 'al-neg' : '';
    const row =(label, hint, a, cls) => `<tr class="${cls || ''}"><th scope="row">${label}` +
      (hint ? ` <span class="al-meta al-inline">${hint}</span>` : '') + '</th>' +
      `<td class="al-r al-num">${a.n.toLocaleString()}</td><td class="al-r al-num">${money(a.s)}</td>` +
      `<td class="al-r al-num">${money(a.w)}</td><td class="al-r al-num ${a.n ? tone(a.ev) : ''}">${a.n ? signed(a.ev) : '—'}</td></tr>`;
    els.buckets.innerHTML =
      '<table class="al-table al-outlook"><caption class="al-outlook-cap">Open futures by Chances</caption>' +
      '<thead><tr><th scope="col">Outlook</th><th scope="col" class="al-r">#</th><th scope="col" class="al-r">Risk</th>' +
      '<th scope="col" class="al-r">To win</th><th scope="col" class="al-r">Expected</th></tr></thead><tbody>' +
      OUTLOOK.map(b => row(`<span class="al-dot-k al-ok-${b.key}"></span>${b.label}`, '', by[b.key])).join('') +
      (unrated.n ? row('No chance', 'no odds', unrated) : '') +
      row('Total', '', total, 'al-outlook-total') + '</tbody></table>';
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
  function renderUnits(rows) {
    const on = state.view === 'all';
    els.units.hidden = els.odds.hidden = !on;
    if (!on) return;
    els.units.innerHTML = bandTable(rows, `By stake · 1u = ${money(UNIT)}`, 'Stake', STAKE_BANDS, r => (r.s || 0) / UNIT);
    els.odds.innerHTML = bandTable(rows, 'By odds', 'Odds', ODDS_BANDS, r => r.o == null ? null : r.o);
  }

  // ---- table --------------------------------------------------------------
  // The date is not a column: it heads each day's run of tickets as a
  // full-width row (DATE_KEY is what that row shows and the view's default
  // order). Bet is first and pinned; an open ticket's To win stands where a
  // settled one's Net does.
  const COLUMNS = {
    all: ['bet', 'net', 'stake', 'odds', 'type', 'league'],
    pending: ['bet', 'stake', 'towin', 'odds', 'type', 'league'],
    futures: ['bet', 'net', 'stake', 'towin', 'odds', 'type'],
  };
  const DATE_KEY = { all: 'date', pending: 'ends', futures: 'ends' };
  // `desk` columns are desktop only: on a phone Odds, Type and League fold
  // into the bet's meta line, and Now into a row under the bet,
  // so the table fits the width with no sideways scroll. `name` is what the
  // sort menu calls a column whose head is cut short.
  const COL = {
    date: { label: 'Date', get: r => eventTime(r), num: true, dir: 'desc' },
    ends: { label: 'Ends', get: r => ts(r.en), num: true, dir: 'asc' },
    bet: { label: 'Bet', get: r => r.d.toLowerCase() },
    type: { label: 'Type', get: r => r.t, desk: true },
    league: { label: 'League', get: r => r.lg || null, desk: true },
    odds: { label: 'Odds', get: r => r.o, num: true, dir: 'desc', right: true, desk: true },
    chance: { label: '%', name: 'Chance', get: chanceOf, num: true, dir: 'desc', right: true },
    now: { label: 'Now', get: nowOf, num: true, dir: 'desc', desk: true },
    stake: { label: 'Stake', get: r => r.s, num: true, dir: 'desc', right: true },
    towin: { label: 'To win', get: r => r.w, num: true, dir: 'desc', right: true },
    net: { label: 'Net', get: r => r.n, num: true, dir: 'desc', right: true },
  };

  // The Chances and Now columns ride in after Odds, and only for futures -- in
  // place of Type (it is Future by then) and Net (open bets have none).
  function columns() {
    const cols = COLUMNS[state.view].slice();
    if (!showChances()) return cols;
    cols.splice(cols.indexOf('odds') + 1, 0, 'chance', 'now');
    return cols.filter(k => k !== 'type' && k !== 'net');
  }

  const dateSort = () => { const k = DATE_KEY[state.view]; return { key: k, dir: COL[k].dir }; };
  // The day a row falls under, and its heading: the same clock as the
  // column it replaced (event time local, a future's end in AN's zone).
  const dayOf = r => DATE_KEY[state.view] === 'date' ? fmtDay(eventTime(r)) : fmtDay(ts(r.en), AN_TZ);

  function renderHead() {
    const s = sorts[state.view];
    els.head.innerHTML = '<tr>' + columns().map(k => {
      const c = COL[k];
      const active = s.key === k;
      return `<th class="${[c.right && 'al-r', c.desk && 'al-desk'].filter(Boolean).join(' ')}" aria-sort="${active ? (s.dir === 'asc' ? 'ascending' : 'descending') : 'none'}">` +
        `<button type="button" class="al-sort" data-sort="${k}">${c.label}${active ? Sort.arrow(s.dir) : ''}</button></th>`;
    }).join('') + '</tr>';
    renderSortBar();
  }

  // The phone's sort: a dropdown of every column the view sorts by -- the
  // desktop-only ones and the day included -- and a button that flips the
  // direction. Picking a column starts it in its own first direction.
  function renderSortBar() {
    const s = sorts[state.view];
    const keys = [DATE_KEY[state.view]].concat(columns());
    buildOptionMenu(els.sortMenu, keys.map(k => ({ value: k, label: COL[k].name || COL[k].label })), 'sort');
    syncOptionMenu(els.sortBtn, els.sortMenu, s.key, COL[s.key].name || COL[s.key].label, 'sort');
    els.dir.textContent = s.dir === 'asc' ? '▲' : '▼';
    els.dir.setAttribute('aria-label', s.dir === 'asc' ? 'Ascending, tap for descending' : 'Descending, tap for ascending');
  }

  // When the Now chances were last modelled, over the Futures table.
  function renderAsOf() {
    const asOf = META.status && META.status.as_of;
    els.asof.hidden = state.view !== 'futures' || !asOf;
    if (!els.asof.hidden) els.asof.textContent = `Now updated ${fmtStamp(ts(asOf))}`;
  }

  // Where an open future stands today: the reference chance and its source on
  // one line, the standing behind it underneath. Either can be missing: a stat
  // race has a standing but no chance. Null when there is no standing at all.
  function nowHtml(r) {
    const s = statusOf(r);
    if (!s) return null;
    const mine = chanceOf(r);
    const gap = s.c != null && mine != null && Math.abs(mine - s.c) >= NOW_GAP;
    const head = s.c == null ? '' : `<span class="al-now-head">` +
      `<span class="al-now-pct${gap ? ' al-now-gap' : ''}">${s.c}%</span>` +
      (s.via ? `<span class="al-now-via">${esc(s.via)}</span>` : '') + '</span>';
    return head + (s.t ? `<span class="al-status">${esc(s.t)}</span>` : '');
  }

  function cell(k, r, cols) {
    switch (k) {
      case 'bet': {
        const legs = r.legs && r.legs.length;
        const sub = [r.sub, r.m].filter(Boolean).map(esc).join(' · ');
        // On a phone, the desktop-only League, Type and Odds ride under the bet.
        const folded = [
          cols.includes('league') && r.lg && esc(league(r.lg)),
          cols.includes('type') && typesOf(r).map(esc).join(' / '),
          cols.includes('odds') && r.o != null && fmtOdds(r.o),
        ].filter(Boolean).join(' · ');
        return `<td class="al-bet">` +
          (legs ? `<button type="button" class="al-legs-btn" data-id="${r.id}" aria-expanded="${expanded.has(r.id)}">${expanded.has(r.id) ? '▾' : '▸'}</button>` : '') +
          `<span class="al-desc">${esc(r.d)}</span>` +
          (r.x ? `<span class="al-detail">${esc(r.x)}</span>` : '') +
          (sub ? `<span class="al-meta">${sub}</span>` : '') +
          (folded ? `<span class="al-meta al-mob">${folded}</span>` : '') + '</td>';
      }
      case 'type': return `<td class="al-desk">${typesOf(r).map(t => `<span class="al-chip">${esc(t)}</span>`).join(' ')}</td>`;
      case 'league': return `<td class="al-desk">${esc(league(r.lg))}</td>`;
      case 'odds': return `<td class="al-r al-num al-desk">${fmtOdds(r.o)}</td>`;
      case 'chance': {
        const v = chanceOf(r);
        // Only an open ticket's chance is worth setting; a graded one shows
        // what it was.
        if (r.r !== 'pending') return `<td class="al-r al-num al-chance-done">${pct(v)}</td>`;
        const own = hasOwnChance(r);
        return `<td class="al-r al-num al-chance-cell${own ? ' al-chance-own' : ''}">` +
          `<input class="al-chance" type="number" inputmode="numeric" min="0" max="100" step="1" data-id="${r.id}" ` +
          `value="${v == null ? '' : v}" aria-label="Win chance for ${esc(r.d)}"><span class="al-pct">%</span></td>`;
      }
      case 'now': return `<td class="al-now al-desk">${nowHtml(r) || '—'}</td>`;
      case 'stake': return `<td class="al-r al-num">${money(r.s)}</td>`;
      case 'towin': return `<td class="al-r al-num">${money(r.w)}</td>`;
      // Net carries the result's badge, so a graded ticket reads won/lost
      // at a glance without a column of its own. Whole dollars only.
      case 'net': return `<td class="al-r al-num">${r.r === 'pending' ? '—' :
        `<span class="al-res al-res-${esc(r.r)}" title="${RESULT_LABEL[r.r] || esc(r.r)}">${signed(r.n)}</span>`}</td>`;
    }
    return '<td></td>';
  }

  function renderBody(rows) {
    const cols = columns();
    const s = sorts[state.view];
    const c = COL[s.key];
    const sorted = Sort.sortBy(rows, s.dir, { numeric: !!c.num, accessor: c.get });
    if (!sorted.length) {
      els.body.innerHTML = `<tr><td class="al-empty" colspan="${cols.length}">No bets match these filters.</td></tr>`;
      els.more.innerHTML = '';
      return;
    }
    // A day row heads each run of one day's tickets. In date order that is
    // one per day; sorted by anything else, the rows of a day scatter and so
    // do their headings. Futures has none: its end dates are months out and
    // the tab is worked by chance, not by day.
    const days = state.view !== 'futures';
    // On a phone, Now leaves its column for a row under the bet -- only for a
    // bet that has a standing to show.
    const under = cols.includes('now');
    let lastDay = null;
    els.body.innerHTML = sorted.slice(0, shown).map(r => {
      const day = days ? dayOf(r) : null;
      let html = day === lastDay ? '' :
        `<tr class="al-day-row"><th scope="rowgroup" colspan="${cols.length}"><span class="al-day">${day}</span></th></tr>`;
      lastDay = day;
      const now = under ? nowHtml(r) : null;
      html += `<tr class="al-row al-row-${esc(r.r)}${now ? ' al-has-under' : ''}">` + cols.map(k => cell(k, r, cols)).join('') + '</tr>';
      if (now) {
        html += `<tr class="al-under"><td colspan="${cols.length}">` +
          `<div class="al-now"><span class="al-under-k">Now</span> ${now}</div></td></tr>`;
      }
      if (r.legs && expanded.has(r.id)) {
        html += `<tr class="al-legs-row"><td colspan="${cols.length}"><ul class="al-legs">` +
          r.legs.map(l => `<li><span class="al-res al-res-${esc(l.r)}">${RESULT_LABEL[l.r] || esc(l.r)}</span>` +
            `<span class="al-desc">${esc(l.d)}</span>${l.m ? `<span class="al-meta">${esc(l.m)}</span>` : ''}</li>`).join('') +
          '</ul></td></tr>';
      }
      return html;
    }).join('');
    els.more.innerHTML = sorted.length > shown
      ? `<button type="button" class="sched-reset" id="al-more-btn">Show ${Math.min(PAGE, sorted.length - shown)} more of ${(sorted.length - shown).toLocaleString()}</button>`
      : '';
  }

  // ---- render -------------------------------------------------------------
  let lastRows = [];
  function render() {
    syncControls();
    writeUrl();
    lastRows = filtered();
    // The Chances sort has nothing to sort on once the column is gone.
    if (!columns().includes(sorts[state.view].key)) sorts[state.view] = dateSort();
    renderStats(lastRows);
    renderChart(lastRows);
    renderUnits(lastRows);
    renderBuckets(lastRows);
    renderAsOf();
    renderHead();
    renderBody(lastRows);
    pinHead();
  }

  // Holds the column head just under the site header once the table's top
  // passes it, and lets it go with the table's last row. The wrap scrolls
  // sideways, which rules out `top: sticky` against the page (see the CSS),
  // so the head's cells are moved by transform: they still scroll sideways
  // with their columns, and the first keeps its left pin.
  function pinHead() {
    const table = els.head.parentElement;
    const top = window.Sticky ? Sticky.topOf([document.querySelector('header.site-header')]) : 0;
    const box = table.getBoundingClientRect();
    const dy = Math.max(0, Math.min(top - box.top, box.height - els.head.offsetHeight));
    const t = dy ? `translateY(${dy}px)` : '';
    els.head.querySelectorAll('th').forEach(th => { th.style.transform = t; });
  }

  function update(patch) {
    Object.assign(state, patch);
    shown = PAGE;
    render();
  }

  // ---- wiring -------------------------------------------------------------
  els.tabs.forEach(t => t.addEventListener('click', () => {
    const view = t.dataset.view;
    resetSort(view);
    update(Object.assign({ view }, VIEW_DEFAULTS[view]));
  }));
  function pick(key, v) {
    if (key === 'league') { state.league = v; fillTeams(); update({}); return; }
    const patch = { [key]: v };
    // Seed a custom range with the window it replaces, rather than empty.
    if (key === 'range' && v === 'custom' && !state.from && !state.to) {
      const [lo, hi] = dateBounds();
      if (isFinite(lo)) patch.from = isoDay(lo);
      patch.to = isoDay(isFinite(hi) ? hi : Date.now());
    }
    update(patch);
  }
  ['range', 'type', 'league', 'team', 'result', 'chance'].forEach(picker);
  els.from.addEventListener('change', () => update({ from: els.from.value }));
  els.to.addEventListener('change', () => update({ to: els.to.value }));
  let qTimer;
  els.q.addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => update({ q: els.q.value.trim() }), 150);
  });
  els.reset.addEventListener('click', () => {
    Object.assign(state, DEFAULTS, VIEW_DEFAULTS[state.view], { view: state.view });
    resetSort(state.view);
    fillTeams();
    update({});
  });
  els.head.addEventListener('click', e => {
    const b = e.target.closest('[data-sort]');
    if (!b) return;
    const k = b.dataset.sort;
    // A third click on a column hands the order back to the date.
    const cur = sorts[state.view], first = COL[k].dir || 'asc';
    sorts[state.view] = cur.key === k && cur.dir !== first ? dateSort() : Sort.toggle(cur, k, first);
    resort();
  });
  function resort() {
    renderHead();
    renderBody(lastRows);
    pinHead();
  }
  const sortDd = registerDropdown($('dd-sort'));
  els.sortMenu.addEventListener('click', e => {
    const opt = e.target.closest('.dd-opt');
    if (!opt || !els.sortMenu.contains(opt)) return;
    closeDropdown(sortDd, true);
    const k = opt.getAttribute('data-sort');
    if (k !== sorts[state.view].key) sorts[state.view] = { key: k, dir: COL[k].dir || 'asc' };
    resort();
  });
  els.dir.addEventListener('click', () => {
    const s = sorts[state.view];
    sorts[state.view] = { key: s.key, dir: s.dir === 'asc' ? 'desc' : 'asc' };
    resort();
  });
  els.body.addEventListener('click', e => {
    const b = e.target.closest('.al-legs-btn');
    if (!b) return;
    const id = Number(b.dataset.id);
    expanded.has(id) ? expanded.delete(id) : expanded.add(id);
    renderBody(lastRows);
  });
  // A chance edit saves on change and repaints only the outlook and its own
  // cell, not the table, so tabbing down the column keeps focus. A saved
  // chance replaces the odds' for good; an emptied box just snaps back.
  async function saveChance(id, chance, input) {
    const key = String(id);
    const before = CHANCES[key];
    CHANCES[key] = chance;
    const paint = () => {
      const r = ROWS.find(x => x.id === id);
      const td = input.closest('td');
      td.classList.toggle('al-chance-own', hasOwnChance(r));
      const v = chanceOf(r);
      input.value = v == null ? '' : v;
      renderBuckets(lastRows);
    };
    paint();
    input.classList.remove('al-chance-err');
    try {
      const res = await fetch('/api/action-ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-User-Id': getUser().user_id },
        body: JSON.stringify({ id, chance }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    } catch (err) {
      if (before == null) delete CHANCES[key]; else CHANCES[key] = before;
      paint();
      input.classList.add('al-chance-err');
      input.title = `Not saved: ${err.message}`;
    }
  }
  els.body.addEventListener('change', e => {
    const input = e.target.closest('.al-chance');
    if (!input) return;
    const id = Number(input.dataset.id);
    const raw = input.value.trim();
    const v = Math.min(100, Math.max(0, Math.round(Number(raw))));
    if (raw === '' || isNaN(v)) {
      const cur = chanceOf(ROWS.find(x => x.id === id));
      input.value = cur == null ? '' : cur;
      return;
    }
    saveChance(id, v, input);
  });
  els.more.addEventListener('click', e => {
    if (!e.target.closest('#al-more-btn')) return;
    shown += PAGE;
    renderBody(lastRows);
    pinHead();
  });
  let pinFrame = 0;
  window.addEventListener('scroll', () => {
    if (!pinFrame) pinFrame = requestAnimationFrame(() => { pinFrame = 0; pinHead(); });
  }, { passive: true });
  let rTimer;
  window.addEventListener('resize', () => {
    pinHead();
    clearTimeout(rTimer);
    rTimer = setTimeout(() => { if (lastChart) drawChart(lastChart); }, 120);
  });

  // ---- refresh ------------------------------------------------------------
  // Refresh dispatches the GitHub workflow that re-exports Action Network,
  // merges the ledger and rebuilds the Now standings (via /api/action-ledger,
  // which holds the GitHub token). A run takes minutes, so the page polls the
  // workflow's latest run until the one it is waiting on completes, then
  // reloads the data. A run already going -- from another tab, or the daily
  // schedule -- is followed rather than doubled.
  const REFRESH_POLL = 15000;
  const REFRESH_GIVE_UP = 40 * 60000;
  let refreshTimer = 0;

  async function refreshCall(action) {
    const res = await fetch('/api/action-ledger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': getUser().user_id },
      body: JSON.stringify({ refresh: action }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function refreshNote(text, url) {
    els.refreshNote.innerHTML = esc(text) +
      (url ? ` <a href="${esc(url)}" target="_blank" rel="noopener">details</a>` : '');
  }

  // Follows the run `isOurs` picks out until it completes. Until the
  // dispatched run is registered, the latest run is still the one before it.
  function followRun(isOurs, since) {
    clearTimeout(refreshTimer);
    els.refresh.disabled = true;
    const tick = async () => {
      let run;
      try {
        run = (await refreshCall('status')).run;
      } catch (err) {
        refreshNote(`Couldn't check the refresh: ${err.message}`);
        els.refresh.disabled = false;
        return;
      }
      const mine = run && isOurs(run);
      if (mine && run.status === 'completed') {
        els.refresh.disabled = false;
        if (run.conclusion === 'success') {
          refreshNote('Refreshed');
          load();
        } else {
          refreshNote(`Refresh ${run.conclusion || 'failed'}`, run.url);
        }
        return;
      }
      if (Date.now() - since > REFRESH_GIVE_UP) {
        els.refresh.disabled = false;
        refreshNote('Refresh is taking too long', mine ? run.url : null);
        return;
      }
      const mins = Math.floor((Date.now() - since) / 60000);
      refreshNote(`Refreshing…${mins ? ` ${mins} min` : ''}`, mine ? run.url : null);
      refreshTimer = setTimeout(tick, REFRESH_POLL);
    };
    tick();
  }

  els.refresh.addEventListener('click', async () => {
    els.refresh.disabled = true;
    refreshNote('Starting…');
    try {
      const { started, run } = await refreshCall('start');
      if (started) {
        const before = run ? run.created_at : '';
        followRun(r => r.created_at > before, Date.now());
      } else {
        followRun(r => r.created_at === run.created_at, Date.parse(run.created_at));
      }
    } catch (err) {
      els.refresh.disabled = false;
      refreshNote(`Couldn't refresh: ${err.message}`);
    }
  });

  // A run already going when the page opens is shown and followed.
  async function checkRefresh() {
    try {
      const { run } = await refreshCall('status');
      if (run && run.status !== 'completed') {
        followRun(r => r.created_at === run.created_at, Date.parse(run.created_at));
      }
    } catch (err) { /* not set up, or GitHub unreachable: the button still says why on click */ }
  }

  // ---- load ---------------------------------------------------------------
  async function load() {
    const user = getUser();
    try {
      const res = await fetch('/api/action-ledger', { headers: { 'X-User-Id': user.user_id } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      ROWS = data.rows || [];
      CHANCES = data.chances || {};
      STATUS = (data.status && data.status.bets) || {};
      META = data;
    } catch (err) {
      els.sub.textContent = `Couldn't load the ledger: ${err.message}`;
      return;
    }
    const fetched = META.fetched_at ? fmtStamp(ts(META.fetched_at)) : 'unknown';
    const asOf = META.status && META.status.as_of;
    els.sub.textContent = `${ROWS.length.toLocaleString()} tickets from Action Network · exported ${fetched}` +
      (asOf ? ` · futures standing as of ${fmtDate(ts(asOf))}` : '');
    readUrl();
    fillOptions();
    render();
  }

  load();
  checkRefresh();
})();
