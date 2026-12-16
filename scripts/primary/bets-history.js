/* Bets history — the user's own manually entered bets, as a ledger.
 *
 * The same look and controls as the admin's Action Ledger, but
 * a different source: these rows are the Supabase `bets` the user typed in on
 * /bets/place, read through bets.js (initBets / allBetsWithSeedNewestFirst).
 * Nothing here touches Action Network. The shared pieces -- formatting, date
 * range, stat tiles, chart, band tables -- are in components/ledger-kit.js.
 *
 * Used by /action-ledger (for a non-admin), /bets/history and the admin
 * /bets/audit view (where bets.js reads the audited user's bets). Four views over one filter state:
 *   all      every bet whose day is in the date range (default all time),
 *            with the cumulative P/L chart and the by-stake / by-odds tables
 *   pending  every pending bet, soonest first
 *   unpaid   wager status unpaid, or never set (settle.html counts that as unpaid)
 *   futures  bet type Future, any status
 * Type, league, team, result, wager and search narrow all four; the date
 * range only applies to `all`. Filters live in the query string.
 *
 * Each row's Edit button opens the quick-action modal (bet-edit-modal.js),
 * which announces a change with bet:changed / bet:deleted; the table then
 * re-reads the bets and repaints, keeping its filters and sort.
 *
 * renderBetsHistory(mount, bets) -- bets newest first.
 */

async function renderBetsHistory(mount, bets) {
  const K = LedgerKit;
  const { esc, ts, fmtDay, fmtOdds, money, signed, isoDay } = K;
  const PAGE = 300;

  const RESULT_LABEL = { win: 'Won', loss: 'Lost', push: 'Push', pending: 'Pending', void: 'Void' };
  const WAGER_LABEL = { unpaid: 'Unpaid', paid: 'Paid', settled: 'Settled', '': WAGER_STATUS_MISSING };

  if (!bets || !bets.length) {
    mount.innerHTML = '<div class="bets-empty">No bets yet. <a href="/bets/place" style="color:var(--accent)">Track your first →</a></div>';
    return;
  }

  mount.innerHTML = `
    <p class="al-sub" data-el="sub"></p>
    <div class="al-tabs" role="tablist" aria-label="History view">
      <button type="button" class="al-tab" role="tab" data-view="all" aria-selected="true">All Bets</button>
      <button type="button" class="al-tab" role="tab" data-view="pending" aria-selected="false">Pending</button>
      <button type="button" class="al-tab" role="tab" data-view="unpaid" aria-selected="false">Unpaid</button>
      <button type="button" class="al-tab" role="tab" data-view="futures" aria-selected="false">Futures</button>
    </div>
    <div class="dd-row al-filters">
      ${dd('range', 'Dates', 'Date range', 'al-date-only')}
      <div class="al-custom al-date-only" hidden>
        <input class="al-input" type="date" data-el="from" aria-label="From">
        <span class="al-to">to</span>
        <input class="al-input" type="date" data-el="to" aria-label="To">
      </div>
      ${dd('type', 'Type', 'Bet type')}
      ${dd('league', 'League', 'League')}
      ${dd('team', 'Team', 'Team')}
      ${dd('result', 'Result', 'Result')}
      ${dd('wager', 'Wager', 'Wager status')}
      <div class="al-search">
        <span class="al-label" aria-hidden="true">Search</span>
        <div class="al-search-box">
          <label class="al-glass" for="bh-q" title="Search bets">
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="7" cy="7" r="4.5"/><line x1="10.6" y1="10.6" x2="14" y2="14"/></svg>
          </label>
          <input class="al-input" type="search" id="bh-q" data-el="q" placeholder="Search bets…" aria-label="Search bets" autocomplete="off" spellcheck="false">
        </div>
      </div>
      <button type="button" class="sched-reset" data-el="reset">Reset</button>
    </div>
    <div class="al-stats" data-el="stats"></div>
    <div class="al-graph" data-el="graph"></div>
    <div class="al-bands">
      <div class="al-buckets" data-el="units" hidden></div>
      <div class="al-buckets" data-el="odds" hidden></div>
    </div>
    <div class="al-table-bar">
      <div class="dd-row al-sortbar">
        <div class="dd" data-dd="sort">
          <button type="button" class="dd-btn" data-btn="sort" aria-haspopup="true" aria-expanded="false" aria-label="Sort by">
            <span class="dd-value">Date</span>
          </button>
          <div class="dd-pop dd-menu" data-menu="sort" role="menu" aria-label="Sort by" hidden></div>
        </div>
        <button type="button" class="al-dir" data-el="dir" aria-label="Sort direction">▼</button>
      </div>
    </div>
    <div class="al-table-wrap">
      <table class="al-table">
        <thead data-el="head"></thead>
        <tbody data-el="body"></tbody>
      </table>
    </div>
    <div class="al-more" data-el="more"></div>`;

  // One of the schedule's dropdowns (nfl-pickers.js) under a small caption.
  function dd(key, caption, aria, cls) {
    return `<div class="dd${cls ? ' ' + cls : ''}" data-dd="${key}">` +
      `<span class="al-label" aria-hidden="true">${caption}</span>` +
      `<button type="button" class="dd-btn" data-btn="${key}" aria-haspopup="true" aria-expanded="false" aria-label="${aria}">` +
      '<span class="dd-value"></span></button>' +
      `<div class="dd-pop dd-menu" data-menu="${key}" role="menu" aria-label="${aria}" hidden></div></div>`;
  }

  const q = sel => mount.querySelector(sel);
  const el = name => q(`[data-el="${name}"]`);
  const els = {
    sub: el('sub'), stats: el('stats'), graph: el('graph'), units: el('units'), odds: el('odds'),
    head: el('head'), body: el('body'), more: el('more'),
    from: el('from'), to: el('to'), q: el('q'), reset: el('reset'), dir: el('dir'),
    sortBtn: q('[data-btn="sort"]'), sortMenu: q('[data-menu="sort"]'),
    tabs: mount.querySelectorAll('.al-tab'),
  };

  // ---- rows ---------------------------------------------------------------
  // A manual bet in the ledger's short keys (see ledger-kit.js), plus `ws`
  // (wager status, '' when never set), `tm` (the team abbreviations it names,
  // for the Team filter) and `when` (its day: the event date, else when placed).
  const INDEX = await loadIndex();
  const TEAM_NAME = {};
  Object.entries(INDEX.teams || {}).forEach(([lg, list]) =>
    list.forEach(t => { TEAM_NAME[lg + '|' + t.abbr] = t.name; }));

  const num = v => v === '' || v == null || isNaN(Number(v)) ? null : Number(v);
  function adapt(b) {
    const eventDay = b.event_date ? Date.parse(b.event_date.length <= 10 ? b.event_date + 'T00:00' : b.event_date) : NaN;
    return {
      id: b.id,
      d: [b.side || 'Bet', b.selection].filter(Boolean).join(' '),
      x: b.match || (b.opponent ? 'vs ' + b.opponent : ''),
      m: b.player || '',
      s: num(b.stake), w: num(b.to_win), o: num(b.odds_american) || null,
      n: profitLoss(b), r: b.status || 'pending',
      t: b.bet_type || '', lg: b.league || '', ws: b.wager_status || '',
      tm: [b.side, b.opponent].filter(t => t && TEAM_NAME[b.league + '|' + t]),
      when: isNaN(eventDay) ? ts(b.placed_at) : eventDay,
    };
  }
  let ROWS = bets.map(adapt);

  let shown = PAGE;
  let lastChart = null;
  const DEFAULTS = { view: 'all', range: 'all', from: '', to: '', type: '', league: '', team: '', result: '', wager: '', q: '' };
  const state = Object.assign({}, DEFAULTS);
  const VIEW_SORT = {
    all: { key: 'date', dir: 'desc' },
    pending: { key: 'date', dir: 'asc' },
    unpaid: { key: 'date', dir: 'desc' },
    futures: { key: 'date', dir: 'desc' },
  };
  const sorts = {};
  const resetSort = view => { sorts[view] = Object.assign({}, VIEW_SORT[view]); };
  Object.keys(VIEW_SORT).forEach(resetSort);

  const unpaid = r => r.ws === '' || r.ws === 'unpaid';

  // ---- query string -------------------------------------------------------
  function readUrl() {
    const p = new URLSearchParams(location.search);
    for (const k of Object.keys(DEFAULTS)) if (p.has(k)) state[k] = p.get(k);
    if (!VIEW_SORT[state.view]) state.view = 'all';
  }
  function writeUrl() {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(state)) if (v !== DEFAULTS[k]) p.set(k, v);
    const qs = p.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
  }

  // ---- filtering ----------------------------------------------------------
  const dateBounds = () => K.dateBounds(state);

  function matchesShared(r) {
    if (state.type && r.t !== state.type) return false;
    if (state.league && r.lg !== state.league) return false;
    if (state.team) {
      const [lg, team] = state.team.split('|');
      if (r.lg !== lg || !r.tm.includes(team)) return false;
    }
    if (state.result === 'settled' ? r.r === 'pending' : state.result && r.r !== state.result) return false;
    if (state.wager === 'unpaid' ? !unpaid(r) : state.wager && r.ws !== state.wager) return false;
    if (state.q) {
      const hay = [r.d, r.x, r.m, r.t, r.lg].join(' ').toLowerCase();
      if (!state.q.toLowerCase().split(/\s+/).every(w => hay.includes(w))) return false;
    }
    return true;
  }

  function inView(r, view) {
    if (view === 'pending') return r.r === 'pending';
    if (view === 'unpaid') return unpaid(r);
    if (view === 'futures') return r.t === 'Future';
    const [lo, hi] = dateBounds();
    return r.when >= lo && r.when <= hi;
  }

  const filtered = () => ROWS.filter(r => inView(r, state.view) && matchesShared(r));

  // ---- filter pickers -----------------------------------------------------
  const PICKERS = {};
  const RESULT_OPTS = [{ value: '', label: 'All' }, { value: 'settled', label: 'Settled' }].concat(
    ['win', 'loss', 'push', 'void', 'pending'].map(v => ({ value: v, label: RESULT_LABEL[v] })));
  const WAGER_OPTS = [{ value: '', label: 'All' }].concat(
    WAGER_STATUSES.map(v => ({ value: v, label: WAGER_LABEL[v] })));

  function picker(key) {
    const dd = registerDropdown(q(`[data-dd="${key}"]`));
    const menu = q(`[data-menu="${key}"]`);
    menu.addEventListener('click', e => {
      const opt = e.target.closest('.dd-opt');
      if (!opt || !menu.contains(opt)) return;
      closeDropdown(dd, true);
      pick(key, opt.getAttribute('data-v'));
    });
    PICKERS[key] = { dd, menu, btn: q(`[data-btn="${key}"]`), opts: [] };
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

  // Types in BET_TYPES order, then any older ones the bets still carry.
  function fillOptions() {
    setOptions('range', K.RANGE_OPTS);
    setOptions('result', RESULT_OPTS);
    setOptions('wager', WAGER_OPTS);
    const types = new Set(ROWS.map(r => r.t).filter(Boolean));
    setOptions('type', [{ value: '', label: 'All' }].concat(
      BET_TYPES.filter(t => types.has(t)).concat([...types].filter(t => !BET_TYPES.includes(t)).sort())
        .map(t => ({ value: t, label: t }))));
    const counts = {};
    ROWS.forEach(r => { if (r.lg) counts[r.lg] = (counts[r.lg] || 0) + 1; });
    setOptions('league', [{ value: '', label: 'All' }].concat(Object.keys(counts)
      .sort((a, b) => counts[b] - counts[a])
      .map(lg => ({ value: lg, label: lg, note: counts[lg].toLocaleString() }))));
    fillTeams();
  }

  // A team is a league + abbreviation pair, listed by its full name and
  // grouped by league when none is chosen.
  function fillTeams() {
    const byLeague = {};
    ROWS.forEach(r => {
      if (!r.tm.length || (state.league && r.lg !== state.league)) return;
      const set = byLeague[r.lg] = byLeague[r.lg] || new Set();
      r.tm.forEach(t => set.add(t));
    });
    const groups = state.league ? [state.league]
      : Object.keys(byLeague).sort((a, b) => byLeague[b].size - byLeague[a].size);
    const opts = [{ value: '', label: 'All' }];
    groups.forEach(lg => [...(byLeague[lg] || [])]
      .sort((a, b) => TEAM_NAME[lg + '|' + a].localeCompare(TEAM_NAME[lg + '|' + b]))
      .forEach((t, i) => opts.push({
        value: lg + '|' + t, label: TEAM_NAME[lg + '|' + t], groupStart: i === 0,
        note: state.league ? t : lg,
      })));
    setOptions('team', opts);
    if (state.team && !opts.some(o => o.value === state.team)) state.team = '';
  }

  const PICKER_KEYS = ['range', 'type', 'league', 'team', 'result', 'wager'];
  function syncControls() {
    PICKER_KEYS.forEach(syncPicker);
    els.from.value = state.from;
    els.to.value = state.to;
    if (els.q.value.trim() !== state.q) els.q.value = state.q;
    mount.querySelectorAll('.al-date-only').forEach(n => {
      n.hidden = state.view !== 'all' || (n.classList.contains('al-custom') && state.range !== 'custom');
    });
    els.tabs.forEach(t => t.setAttribute('aria-selected', String(t.dataset.view === state.view)));
  }

  // ---- stats, chart, bands ------------------------------------------------
  function renderSub() {
    const settled = ROWS.filter(r => r.r !== 'pending').length;
    els.sub.textContent = `${ROWS.length.toLocaleString()} bet${ROWS.length === 1 ? '' : 's'} tracked · ${settled.toLocaleString()} settled`;
  }

  function renderChart(rows) {
    if (state.view !== 'all') { els.graph.hidden = true; lastChart = null; return; }
    els.graph.hidden = false;
    lastChart = K.chartPoints(rows, r => r.when);
    if (!lastChart) {
      els.graph.innerHTML = '<div class="al-graph-empty">Not enough settled bets in this filter to chart.</div>';
      return;
    }
    K.drawChart(els.graph, lastChart, state);
  }

  // ---- table --------------------------------------------------------------
  // The date heads each day's run of bets as a full-width row, as on Action
  // Ledger. Edit sits right after the bet it edits, and never sorts. `desk`
  // columns fold into the bet's meta line on a phone.
  const COLUMNS = {
    all: ['bet', 'edit', 'net', 'stake', 'odds', 'type', 'league', 'wager'],
    pending: ['bet', 'edit', 'stake', 'towin', 'odds', 'type', 'league', 'wager'],
    unpaid: ['bet', 'edit', 'net', 'stake', 'towin', 'odds', 'type', 'wager'],
    futures: ['bet', 'edit', 'net', 'stake', 'towin', 'odds', 'league', 'wager'],
  };
  const COL = {
    date: { label: 'Date', get: r => r.when, num: true, dir: 'desc' },
    bet: { label: 'Bet', get: r => r.d.toLowerCase() },
    type: { label: 'Type', get: r => r.t || null, desk: true },
    league: { label: 'League', get: r => r.lg || null, desk: true },
    odds: { label: 'Odds', get: r => r.o, num: true, dir: 'desc', right: true, desk: true },
    stake: { label: 'Stake', get: r => r.s, num: true, dir: 'desc', right: true },
    towin: { label: 'To win', get: r => r.w, num: true, dir: 'desc', right: true },
    net: { label: 'Net', get: r => r.n, num: true, dir: 'desc', right: true },
    wager: { label: 'Wager', get: r => r.ws || null, desk: true },
    edit: { label: 'Edit', nosort: true },
  };
  const columns = () => COLUMNS[state.view];
  const dateSort = () => ({ key: 'date', dir: COL.date.dir });
  // Futures runs months out and is read as one list, so no day rows there.
  const dayRows = () => state.view !== 'futures';

  function renderHead() {
    const s = sorts[state.view];
    els.head.innerHTML = '<tr>' + columns().map(k => {
      const c = COL[k];
      const cls = [c.right && 'al-r', c.desk && 'al-desk', k === 'edit' && 'al-edit-col'].filter(Boolean).join(' ');
      if (c.nosort) return `<th class="${cls}"><span class="al-sort al-sort-off">${c.label}</span></th>`;
      const active = s.key === k;
      return `<th class="${cls}" aria-sort="${active ? (s.dir === 'asc' ? 'ascending' : 'descending') : 'none'}">` +
        `<button type="button" class="al-sort" data-sort="${k}">${c.label}${active ? Sort.arrow(s.dir) : ''}</button></th>`;
    }).join('') + '</tr>';
    renderSortBar();
  }

  function renderSortBar() {
    const s = sorts[state.view];
    const keys = ['date'].concat(columns().filter(k => !COL[k].nosort));
    buildOptionMenu(els.sortMenu, keys.map(k => ({ value: k, label: COL[k].label })), 'sort');
    syncOptionMenu(els.sortBtn, els.sortMenu, s.key, COL[s.key].label, 'sort');
    els.dir.textContent = s.dir === 'asc' ? '▲' : '▼';
    els.dir.setAttribute('aria-label', s.dir === 'asc' ? 'Ascending, tap for descending' : 'Descending, tap for ascending');
  }

  const wagerChip = r => `<span class="al-chip al-wager al-wager-${r.ws || 'missing'}">${esc(WAGER_LABEL[r.ws] || r.ws)}</span>`;

  function cell(k, r, cols) {
    switch (k) {
      case 'bet': {
        const sub = [r.x, r.m].filter(Boolean).map(esc).join(' · ');
        // On a phone, the desktop-only columns ride under the bet.
        const folded = [
          cols.includes('league') && r.lg && esc(r.lg),
          cols.includes('type') && r.t && esc(r.t),
          cols.includes('odds') && r.o != null && fmtOdds(r.o),
          cols.includes('wager') && esc(WAGER_LABEL[r.ws] || r.ws),
        ].filter(Boolean).join(' · ');
        return '<td class="al-bet">' +
          `<span class="al-desc">${esc(r.d)}</span>` +
          (sub ? `<span class="al-meta">${sub}</span>` : '') +
          (folded ? `<span class="al-meta al-mob">${folded}</span>` : '') + '</td>';
      }
      case 'type': return `<td class="al-desk">${r.t ? `<span class="al-chip">${esc(r.t)}</span>` : '—'}</td>`;
      case 'league': return `<td class="al-desk">${esc(r.lg || '—')}</td>`;
      case 'odds': return `<td class="al-r al-num al-desk">${fmtOdds(r.o)}</td>`;
      case 'stake': return `<td class="al-r al-num">${money(r.s)}</td>`;
      case 'towin': return `<td class="al-r al-num">${money(r.w)}</td>`;
      case 'net': return `<td class="al-r al-num">${r.r === 'pending' ? '—' :
        `<span class="al-res al-res-${esc(r.r)}" title="${RESULT_LABEL[r.r] || esc(r.r)}">${signed(r.n)}</span>`}</td>`;
      case 'wager': return `<td class="al-desk">${wagerChip(r)}</td>`;
      case 'edit': return `<td class="al-edit-col"><button type="button" class="al-edit" data-bet-edit aria-label="Edit ${esc(r.d)}">Edit</button></td>`;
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
    let lastDay = null;
    els.body.innerHTML = sorted.slice(0, shown).map(r => {
      let html = '';
      if (dayRows()) {
        const day = fmtDay(r.when);
        if (day !== lastDay) html += `<tr class="al-day-row"><th scope="rowgroup" colspan="${cols.length}"><span class="al-day">${day}</span></th></tr>`;
        lastDay = day;
      }
      return html + `<tr class="al-row al-row-${esc(r.r)}" data-bet-id="${esc(r.id)}">` +
        cols.map(k => cell(k, r, cols)).join('') + '</tr>';
    }).join('');
    els.more.innerHTML = sorted.length > shown
      ? `<button type="button" class="sched-reset" data-el="more-btn">Show ${Math.min(PAGE, sorted.length - shown)} more of ${(sorted.length - shown).toLocaleString()}</button>`
      : '';
  }

  // ---- render -------------------------------------------------------------
  let lastRows = [];
  const pinHead = () => K.pinHead(els.head);
  function render() {
    syncControls();
    writeUrl();
    lastRows = filtered();
    renderSub();
    els.stats.innerHTML = K.statTiles(lastRows, state.view === 'all');
    renderChart(lastRows);
    K.renderBands(els.units, els.odds, lastRows, state.view === 'all');
    renderHead();
    renderBody(lastRows);
    pinHead();
  }
  function update(patch) {
    Object.assign(state, patch);
    shown = PAGE;
    render();
  }
  function resort() {
    renderHead();
    renderBody(lastRows);
    pinHead();
  }

  // ---- wiring -------------------------------------------------------------
  els.tabs.forEach(t => t.addEventListener('click', () => {
    resetSort(t.dataset.view);
    update({ view: t.dataset.view });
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
  PICKER_KEYS.forEach(picker);
  els.from.addEventListener('change', () => update({ from: els.from.value }));
  els.to.addEventListener('change', () => update({ to: els.to.value }));
  let qTimer;
  els.q.addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => update({ q: els.q.value.trim() }), 150);
  });
  els.reset.addEventListener('click', () => {
    Object.assign(state, DEFAULTS, { view: state.view });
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
  const sortDd = registerDropdown(q('[data-dd="sort"]'));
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
  els.more.addEventListener('click', e => {
    if (!e.target.closest('[data-el="more-btn"]')) return;
    shown += PAGE;
    renderBody(lastRows);
    pinHead();
  });

  // The edit modal changed or deleted a bet: re-read and repaint in place.
  function reload() {
    ROWS = allBetsWithSeedNewestFirst().map(adapt);
    fillOptions();
    lastRows = filtered();
    renderSub();
    els.stats.innerHTML = K.statTiles(lastRows, state.view === 'all');
    renderChart(lastRows);
    K.renderBands(els.units, els.odds, lastRows, state.view === 'all');
    renderBody(lastRows);
  }
  document.addEventListener('bet:changed', reload);
  document.addEventListener('bet:deleted', reload);

  let pinFrame = 0;
  window.addEventListener('scroll', () => {
    if (!pinFrame) pinFrame = requestAnimationFrame(() => { pinFrame = 0; pinHead(); });
  }, { passive: true });
  let rTimer;
  window.addEventListener('resize', () => {
    pinHead();
    clearTimeout(rTimer);
    rTimer = setTimeout(() => { if (lastChart) K.drawChart(els.graph, lastChart, state); }, 120);
  });

  readUrl();
  fillOptions();
  render();
}
