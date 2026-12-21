/* Action Ledger — every Action Network bet, filtered, sorted and charted.
 *
 * The admin half of /action-ledger (everyone else gets their own manual bets
 * there, from bets-history.js). The rows come from /api/action-ledger, which
 * checks X-User-Id against users.role, so the isAdmin() below is only the UI
 * half of the gate.
 * Row shape (short keys) is documented in scripts/build_action_ledger.py.
 *
 * Four views over one filter state:
 *   all      every ticket whose event date is in the date range (default 60d),
 *            with a cumulative P/L chart over exactly the filtered set
 *   pending  ungraded tickets that end in the next 14 days
 *   futures  NFL tickets that end on or after Jan 1 2027
 *   graphics the same date range as `all`, drawn instead of listed: a scatter
 *            of NFL teams by net return and units wagered (logo-scatter.js,
 *            the engine behind Yards vs Points)
 * Type, league, team, result and search narrow all four; the date range only
 * applies to `all` and `graphics`, since the other two are defined by a date
 * window of their own.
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

  if (!isLoggedIn() || !isAdmin()) return;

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
    stats: $('al-stats'), graph: $('al-graph'), units: $('al-units'), odds: $('al-odds'), buckets: $('al-buckets'),
    head: $('al-head'), body: $('al-body'), more: $('al-more'), asof: $('al-asof'),
    sortBtn: $('f-sort'), sortMenu: $('sort-menu'), dir: $('f-dir'),
    refresh: $('al-refresh'), refreshNote: $('al-refresh-note'),
    from: $('f-from'), to: $('f-to'), q: $('f-q'),
    reset: $('f-reset'), tabs: document.querySelectorAll('.al-tab'),
    ledgerOnly: $('al-ledger-only'), graphics: $('al-graphics'), scatterReads: $('al-scatter-reads'),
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
    graphics: { key: 'date', dir: 'desc' },
  };
  const sorts = {};
  const resetSort = view => { sorts[view] = Object.assign({}, VIEW_SORT[view]); };
  Object.keys(VIEW_SORT).forEach(resetSort);

  // ---- formatting ---------------------------------------------------------
  // The page-independent formatting, chart and tables live in ledger-kit.js.
  const { esc, ts, fmtDay, fmtStamp, fmtOdds, money, signed } = LedgerKit;
  const eventTime = r => ts(r.st || r.pl);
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
  // The views whose rows are picked by the date range.
  const dated = () => state.view === 'all' || state.view === 'graphics';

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
  const dateBounds = () => LedgerKit.dateBounds(state, { pro: PRO_START });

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
    // Settled is every graded ticket: anything but pending.
    if (state.result === 'settled' ? r.r === 'pending' : state.result && r.r !== state.result) return false;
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
    // all and graphics: the date range.
    const [lo, hi] = dateBounds();
    const t = eventTime(r);
    return t >= lo && t <= hi;
  }

  const filtered = () => ROWS.filter(r => inView(r, state.view) && matchesShared(r));

  // ---- filter pickers -----------------------------------------------------
  // "Since Pro": the day the betting went pro, through today.
  const PRO_START = '2024-09-07';
  // The kit's ranges, with Since Pro slotted in ahead of All time.
  const RANGE_OPTS = LedgerKit.RANGE_OPTS.flatMap(o =>
    o.value === 'all' ? [{ value: 'pro', label: 'Since Pro' }, o] : [o]);
  const RESULT_OPTS = [{ value: '', label: 'All' }, { value: 'settled', label: 'Settled' }].concat(
    ['win', 'loss', 'push', 'pending'].map(v => ({ value: v, label: RESULT_LABEL[v] })));
  const CHANCE_OPTS = [
    { value: '', label: 'All' }, { value: 'live', label: 'Exclude 0% & 100%' },
    { value: 'no0', label: 'Exclude 0%' }, { value: 'no100', label: 'Exclude 100%' },
  ];

  const pickers = LedgerKit.pickers(state, ['range', 'type', 'league', 'team', 'result', 'chance'],
    key => ({ dd: $('dd-' + key), menu: $(key + '-menu'), btn: $('f-' + key) }), pick);
  const setOptions = pickers.set;

  function fillOptions() {
    setOptions('range', RANGE_OPTS);
    setOptions('result', RESULT_OPTS);
    setOptions('chance', CHANCE_OPTS);
    const types = new Set(ROWS.flatMap(typesOf));
    setOptions('type', [{ value: '', label: 'All' }].concat(
      TYPE_ORDER.filter(t => types.has(t)).map(t => ({ value: t, label: t }))));

    const counts = {};
    ROWS.forEach(r => { if (r.lg) counts[r.lg] = (counts[r.lg] || 0) + 1; });
    setOptions('league', [{ value: '', label: 'All' }].concat(Object.keys(counts)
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
    const opts = [{ value: '', label: 'All' }];
    groups.forEach(lg => [...(byLeague[lg] || [])].sort().forEach((t, i) => opts.push({
      value: lg + '|' + t, label: t, groupStart: i === 0,
      note: state.league ? '' : league(lg),
    })));
    setOptions('team', opts);
    if (state.team && !opts.some(o => o.value === state.team)) state.team = '';
  }

  function syncControls() {
    pickers.syncAll();
    els.from.value = state.from;
    els.to.value = state.to;
    if (els.q.value.trim() !== state.q) els.q.value = state.q;
    document.querySelectorAll('.al-date-only').forEach(el => {
      el.hidden = !dated() || (el.classList.contains('al-custom') && state.range !== 'custom');
    });
    document.querySelectorAll('.al-chance-only').forEach(el => { el.hidden = !showChances(); });
    els.tabs.forEach(t => t.setAttribute('aria-selected', String(t.dataset.view === state.view)));
  }

  // ---- stats --------------------------------------------------------------
  function renderStats(rows) {
    els.stats.innerHTML = LedgerKit.statTiles(rows, dated());
  }

  // ---- chart --------------------------------------------------------------
  // Cumulative net over the filtered, settled tickets, All Bets only.
  function renderChart(rows) {
    if (state.view !== 'all') { els.graph.hidden = true; lastChart = null; return; }
    els.graph.hidden = false;
    lastChart = LedgerKit.chartPoints(rows, eventTime);
    if (!lastChart) {
      els.graph.innerHTML = '<div class="al-graph-empty">Not enough settled bets in this filter to chart.</div>';
      return;
    }
    drawChart(lastChart);
  }
  const drawChart = pts => LedgerKit.drawChart(els.graph, pts, state);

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

  // ---- graphics -----------------------------------------------------------
  // NFL teams by net return (x) and units wagered (y) over the settled tickets
  // in the filter -- pending ones have no net yet, and a void was never really
  // risked. A ticket counts toward every team in its `tm`, both sides of each
  // game and every leg's, which is the rule the Team filter uses: a logo's
  // numbers are what that team's filtered ledger adds up to. A prop or a total
  // names no side, so there is no fairer split to make.
  const UNIT = 100;
  const NFL_ABBR = Object.fromEntries(NAV_TEAMS.map(t => [t.name.split(' ').pop(), t.abbr]));
  const NFL_NAME = Object.fromEntries(NAV_TEAMS.map(t => [t.abbr, t.name]));
  // Short dollars for the axis: $800, $1.2k, −$15k.
  const axisMoney = v => {
    const a = Math.abs(v), sign = v > 0 ? '+' : v < 0 ? '−' : '';
    return sign + '$' + (a >= 1000 ? (a / 1000).toFixed(a % 1000 ? 1 : 0).replace(/\.0$/, '') + 'k' : Math.round(a));
  };
  const units = v => (Math.round(v * 10) / 10).toLocaleString() + 'u';
  let scatter = null;

  function teamPoints(rows) {
    const by = {};
    rows.forEach(r => {
      if (r.lg !== 'nfl' || r.r === 'pending' || r.r === 'void' || !r.tm) return;
      new Set(r.tm).forEach(nick => {
        const abbr = NFL_ABBR[nick];
        if (!abbr) return;
        const t = by[abbr] = by[abbr] || { abbr, team: NFL_NAME[abbr], n: 0, s: 0, net: 0, w: 0, l: 0 };
        t.n += 1; t.s += r.s || 0; t.net += r.n || 0;
        if (r.r === 'win') t.w += 1; else if (r.r === 'loss') t.l += 1;
      });
    });
    return Object.values(by).map(t => Object.assign(t, { x: t.net, y: t.s / UNIT }));
  }

  function scatterTip(d) {
    const roi = d.s ? d.net / d.s * 100 : 0;
    const tone = d.net > 0 ? 'is-up' : d.net < 0 ? 'is-down' : '';
    return `<strong>${esc(d.team)}</strong>` +
      `<span>${d.n.toLocaleString()} tickets · ${d.w}–${d.l}</span>` +
      `<span>wagered <b>${units(d.y)}</b> (${money(d.s)})</span>` +
      `<span class="${tone}">net <b>${signed(d.net)}</b></span>` +
      `<span class="${tone}">ROI <b>${LogoScatter.signed(roi, 1)}%</b></span>`;
  }

  // Best and worst five by net, under the chart, as Yards vs Points lists
  // the five furthest from its trend.
  function scatterReads(pts) {
    const by = pts.slice().sort((a, b) => b.net - a.net);
    const n = Math.min(5, Math.floor(by.length / 2));
    if (!n) return '';
    const list = (rows, cls) => `<ol class="ts-list ${cls}">` + rows.map(d =>
      `<li><img ${nflLogo(d.abbr, 18)} alt="" aria-hidden="true">` +
      `<span class="ts-abbr">${esc(d.abbr)}</span>` +
      `<span class="ts-resid">${signed(d.net)}</span>` +
      `<span class="ts-ctx">${units(d.y)} · ${d.n.toLocaleString()} tickets</span></li>`).join('') + '</ol>';
    return '<div class="ts-reads">' +
      '<div class="ts-read is-up"><h4>Best teams to bet</h4><p>Most net return on tickets touching them.</p>' +
      list(by.slice(0, n), 'is-up') + '</div>' +
      '<div class="ts-read is-down"><h4>Worst teams to bet</h4><p>Least net return on tickets touching them.</p>' +
      list(by.slice(-n).reverse(), 'is-down') + '</div></div>';
  }

  function renderGraphics(rows) {
    const on = state.view === 'graphics';
    els.graphics.hidden = !on;
    els.ledgerOnly.hidden = on;
    if (!on) return;
    if (!scatter) {
      scatter = LogoScatter.create({
        wrap: $('al-scatter-wrap'), host: $('al-scatter'), axisNote: $('al-scatter-axis'),
        x: { title: 'net return $', fmt: axisMoney, symmetric: true },
        y: { title: 'units wagered (1u = $100)', fmt: v => v + 'u', symmetric: false },
        tip: scatterTip,
        empty: 'No settled NFL bets in this filter to plot.',
        label: d => `${d.team}: ${units(d.y)} wagered, ${signed(d.net)} net over ${d.n} tickets`,
        ariaLabel: pts => `Units wagered against net return, ${pts.length} NFL teams.`,
      });
    }
    const pts = teamPoints(rows);
    scatter.render(pts);
    els.scatterReads.innerHTML = scatterReads(pts);
  }

  // ---- by stake, by odds --------------------------------------------------
  function renderUnits(rows) {
    LedgerKit.renderBands(els.units, els.odds, rows, state.view === 'all');
  }

  // ---- table --------------------------------------------------------------
  // The date is not a column: it heads each day's run of tickets as a
  // full-width row (DATE_KEY is what that row shows and the view's default
  // order). Bet is first and pinned; an open ticket's To win stands where a
  // settled one's Net does.
  const COLUMNS = {
    all: ['bet', 'net', 'stake', 'odds', 'type', 'league'],
    graphics: ['bet', 'net', 'stake', 'odds', 'type', 'league'],
    pending: ['bet', 'stake', 'towin', 'odds', 'type', 'league'],
    futures: ['bet', 'net', 'stake', 'towin', 'odds', 'type'],
  };
  const DATE_KEY = { all: 'date', pending: 'ends', futures: 'ends', graphics: 'date' };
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

  const sorter = LedgerKit.sorter({ els, COL, sorts, state, dateSort, sortDd: $('dd-sort'), onSort: resort });
  function renderHead() {
    sorter.head(columns());
    sorter.bar([DATE_KEY[state.view]].concat(columns()));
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
    let sorted = Sort.sortBy(rows, s.dir, { numeric: !!c.num, accessor: c.get });
    // Newest first on All Bets, the open tickets lead in three runs: pending
    // non-futures, then pending futures, then everything settled.
    if (state.view === 'all' && s.key === 'date' && s.dir === 'desc') {
      const run = r => r.r !== 'pending' ? 2 : typesOf(r).includes('Future') ? 1 : 0;
      sorted = [0, 1, 2].flatMap(n => sorted.filter(r => run(r) === n));
    }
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
    renderStats(lastRows);
    renderGraphics(lastRows);
    if (state.view === 'graphics') return;
    // The Chances sort has nothing to sort on once the column is gone.
    if (!columns().includes(sorts[state.view].key)) sorts[state.view] = dateSort();
    renderChart(lastRows);
    renderUnits(lastRows);
    renderBuckets(lastRows);
    renderAsOf();
    renderHead();
    renderBody(lastRows);
    pinHead();
  }

  const pinHead = () => LedgerKit.pinHead(els.head);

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
    update(LedgerKit.pickPatch(state, key, v, dateBounds));
  }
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
  function resort() {
    renderHead();
    renderBody(lastRows);
    pinHead();
  }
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
  LedgerKit.wireWindow(pinHead, () => { if (lastChart) drawChart(lastChart); });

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
      refreshNote(`Couldn't load the ledger: ${err.message}`);
      return;
    }
    readUrl();
    fillOptions();
    render();
  }

  load();
  checkRefresh();
})();
