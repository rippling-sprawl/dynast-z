/* /football/preseason-olines — what PFF's preseason offensive line ranking
 * has said about a team's season, and what that says about this one.
 *
 * Everything is derived from the SRS rows (srs-data.js): a row's `pff_ol` is
 * where PFF ranked the line that preseason, its `finish` where the season
 * ended. So:
 *
 *   the grid   rank down the side, season across the top, each cell the team
 *              PFF put at that rank and how far it got
 *   the rates  how often each rank made the playoffs over the seasons shown,
 *              and the same pooled over the top and bottom quarter (8 ranks),
 *              eighth (4) and sixteenth (2) of the league
 *   the board  this season's ranking against the make/miss playoff prices
 *              (data/nfl_projections_{season}.json, Baker's Buns' odds): the
 *              edge is the historical rate less the price's implied chance
 *
 * Admins set this season's PFF OL and DL ranks on the board. OL starts out as
 * Baker's Buns' rank (scripts/srs_sync.py prefill-ol); DL has no other source.
 */
(function () {
  'use strict';

  var D = window.SrsData;
  var esc = D.esc;
  var CUR = SCHED_CURRENT_SEASON;
  var RANKS = 32;
  var BUCKETS = [
    { key: 'q', label: '1/4', size: 8, long: 'Pooled over each quarter of the league: ranks 1-8, 9-16, 17-24, 25-32' },
    { key: 'e', label: '1/8', size: 4, long: 'Pooled over each eighth: ranks 1-4, 5-8 and so on' },
    { key: 's', label: '1/16', size: 2, long: 'Pooled over each pair of ranks: 1-2, 3-4 and so on' }
  ];
  var BASES = [{ key: 'q', label: '1/4' }, { key: 'e', label: '1/8' }, { key: 's', label: '1/16' }, { key: 'r', label: 'Rank' }];
  var LOOKBACKS = [5, 8, 10];

  var state = { n: 10, basis: 'q', edit: false };
  var rows = null;
  var odds = {};          // abbr -> { make, miss }
  var oddsSource = null;
  var inPosition = null;  // abbr -> seed (1-7), when the season has started

  var els = {
    grid: document.getElementById('ol-grid'),
    board: document.getElementById('ol-board'),
    n: document.querySelector('.ol-n'),
    basis: document.querySelector('.ol-basis'),
    edit: document.getElementById('ol-edit'),
    boardNote: document.getElementById('ol-board-note'),
    gridNote: document.getElementById('ol-grid-note')
  };

  /* ---------- the model ---------- */

  // Past seasons PFF ranked, newest first. A season counts once most of the
  // league has a rank in it.
  function rankedSeasons() {
    var by = {};
    rows.forEach(function (r) {
      if (r.season !== CUR && r.pff_ol != null) by[r.season] = (by[r.season] || 0) + 1;
    });
    return Object.keys(by).map(Number).filter(function (s) { return by[s] >= 24; })
      .sort(function (a, b) { return b - a; });
  }

  // { season: { rank: row } }
  function byRank() {
    var out = {};
    rows.forEach(function (r) {
      if (r.pff_ol == null) return;
      (out[r.season] = out[r.season] || {})[r.pff_ol] = r;
    });
    return out;
  }

  // -> { made, total } for a set of ranks over a set of seasons. A season the
  // rank has no finish in yet does not count either way.
  function tally(grid, seasons, ranks) {
    var made = 0, total = 0;
    seasons.forEach(function (s) {
      ranks.forEach(function (k) {
        var r = grid[s] && grid[s][k];
        if (!r || r.finish == null) return;
        total++;
        if (D.madePlayoffs(r.finish)) made++;
      });
    });
    return { made: made, total: total, rate: total ? made / total : null };
  }

  function bucketRanks(rank, size) {
    var start = Math.floor((rank - 1) / size) * size + 1;
    var out = [];
    for (var k = start; k < start + size; k++) out.push(k);
    return out;
  }

  function rateFor(grid, seasons, rank, basis) {
    if (basis === 'r') return tally(grid, seasons, [rank]);
    var b = BUCKETS.filter(function (x) { return x.key === basis; })[0];
    return tally(grid, seasons, bucketRanks(rank, b.size));
  }

  /* ---------- the view ---------- */

  function pct(p) { return p == null ? '' : Math.round(p * 100) + '%'; }

  function signedPct(p) {
    if (p == null) return '';
    var n = Math.round(p * 100);
    return n > 0 ? '+' + n + '%' : n < 0 ? '\u2212' + -n + '%' : '0%';
  }

  function rateCell(t, attrs) {
    var title = t.total ? t.made + ' of ' + t.total + ' made the playoffs' : 'No finished seasons';
    var h = t.rate == null ? 0 : Math.min(1, Math.abs(t.rate - 0.5) * 2.4).toFixed(2);
    var cls = t.rate == null ? '' : t.rate > 0.5 ? ' is-pos' : t.rate < 0.5 ? ' is-neg' : '';
    return '<td class="ol-rate' + cls + '"' + (attrs || '') + ' style="--h:' + h + '" title="' + esc(title) + '">' + pct(t.rate) + '</td>';
  }

  function teamCell(r, season) {
    if (!r) return '<td class="ol-cell is-empty"></td>';
    var f = D.finishInfo(r.finish);
    var title = r.name + ', ' + season + (f ? ': ' + f.long : '');
    return '<td class="ol-cell is-' + D.finishSlug(r.finish) + '" title="' + esc(title) + '">' +
      '<img ' + nflLogo(r.team, 22) + ' alt="' + esc(r.team) + '" loading="lazy">' +
      (f ? '<span class="srs-fin is-' + D.finishSlug(r.finish) + '">' + esc(f.short) + '</span>'
         : '<span class="srs-fin is-none">' + (season === CUR ? 'TBD' : '') + '</span>') +
      '</td>';
  }

  function renderGrid() {
    var all = rankedSeasons();
    var hist = all.slice(0, state.n);
    var grid = byRank();
    if (!hist.length) {
      els.grid.innerHTML = '<p class="srs-empty">No past seasons have PFF ranks yet.</p>';
      return;
    }
    var cols = [CUR].concat(hist);
    var head = '<tr><th scope="col" class="ol-rk">PFF</th>' + cols.map(function (s) {
      return '<th scope="col"' + (s === CUR ? ' class="is-cur"' : '') + '>' + s + '</th>';
    }).join('') + '<th scope="col" class="ol-rate-h" title="This rank alone">Rank</th>' +
      BUCKETS.map(function (b) { return '<th scope="col" class="ol-rate-h" title="' + esc(b.long) + '">' + b.label + '</th>'; }).join('') + '</tr>';

    var body = '';
    for (var k = 1; k <= RANKS; k++) {
      var cls = BUCKETS.filter(function (b) { return (k - 1) % b.size === 0 && k > 1; })
        .map(function (b) { return 'is-cut-' + b.key; }).slice(0, 1).join(' ');
      body += '<tr' + (cls ? ' class="' + cls + '"' : '') + '><th scope="row" class="ol-rk">' + k + '</th>' +
        cols.map(function (s) { return teamCell(grid[s] && grid[s][k], s); }).join('') +
        rateCell(tally(grid, hist, [k]));
      BUCKETS.forEach(function (b) {
        if ((k - 1) % b.size !== 0) return;
        body += rateCell(tally(grid, hist, bucketRanks(k, b.size)), ' rowspan="' + b.size + '"');
      });
      body += '</tr>';
    }
    els.grid.innerHTML = '<div class="ol-wrap"><table class="ol-grid"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>';
    Sticky.pinColumns(els.grid.querySelector('table'), ['.ol-rk']);
    els.gridNote.textContent = 'Rates are over ' + hist[hist.length - 1] + '\u2013' + hist[0] +
      ' (' + hist.length + ' seasons); ' + CUR + ' does not count until it finishes.';
  }

  function edgeCell(rate, price) {
    var p = D.implied(price);
    if (p == null || rate == null) return '<td class="ol-odds"></td><td class="ol-edge"></td>';
    var e = rate - p;
    var cls = e > 0.005 ? ' is-pos' : e < -0.005 ? ' is-neg' : '';
    return '<td class="ol-odds" title="' + esc('Implied ' + pct(p)) + '">' + esc(D.fmtOdds(price)) + '</td>' +
      '<td class="ol-edge' + cls + '">' + signedPct(e) + '</td>';
  }

  function rankInput(r, field, dup) {
    var v = r[field];
    return '<input type="number" min="1" max="32" step="1" inputmode="numeric" class="ol-rank-in' + (dup ? ' is-dup' : '') +
      '" data-team="' + esc(r.team) + '" data-field="' + field + '" value="' + (v == null ? '' : v) + '" aria-label="' +
      esc(r.name + ' PFF ' + (field === 'pff_ol' ? 'OL' : 'DL') + ' rank') + '"' + (dup ? ' title="Another team has this rank"' : '') + '>';
  }

  function dupes(list, field) {
    var seen = {}, out = {};
    list.forEach(function (r) {
      if (r[field] == null) return;
      if (seen[r[field]]) { out[r[field]] = true; }
      seen[r[field]] = true;
    });
    return out;
  }

  function renderBoard() {
    var hist = rankedSeasons().slice(0, state.n);
    var grid = byRank();
    var list = rows.filter(function (r) { return r.season === CUR; }).sort(function (a, b) {
      var x = a.pff_ol == null ? 99 : a.pff_ol, y = b.pff_ol == null ? 99 : b.pff_ol;
      return x - y || a.name.localeCompare(b.name);
    });
    var dupOl = dupes(list, 'pff_ol'), dupDl = dupes(list, 'pff_dl');
    var basis = BASES.filter(function (b) { return b.key === state.basis; })[0];
    var showPos = !!inPosition;

    var head = '<tr><th scope="col" class="ol-rk">OL</th><th scope="col" class="ol-team">Team</th>' +
      (state.edit ? '<th scope="col">DL</th>' : '<th scope="col" class="ol-dl">DL</th>') +
      '<th scope="col" title="Playoff rate, ' + esc(basis.label) + '">Hist</th>' +
      '<th scope="col" class="ol-odds">Make</th><th scope="col" class="ol-edge">Edge</th>' +
      '<th scope="col" class="ol-odds">Miss</th><th scope="col" class="ol-edge">Edge</th>' +
      (showPos ? '<th scope="col" class="ol-pos" title="In playoff position now">Now</th>' : '') + '</tr>';

    var body = list.map(function (r) {
      var t = r.pff_ol == null ? { rate: null, total: 0, made: 0 } : rateFor(grid, hist, r.pff_ol, state.basis);
      var o = odds[r.team] || {};
      var seed = showPos ? inPosition[r.team] : null;
      return '<tr>' +
        '<td class="ol-rk">' + (state.edit ? rankInput(r, 'pff_ol', dupOl[r.pff_ol]) : (r.pff_ol == null ? '\u2014' : r.pff_ol)) + '</td>' +
        '<td class="ol-team"><span class="srs-name"><img ' + nflLogo(r.team, 20) + ' alt="" loading="lazy">' +
          '<span class="srs-full">' + esc(r.name) + '</span><span class="srs-abbr">' + esc(r.team) + '</span></span></td>' +
        '<td class="ol-dl">' + (state.edit ? rankInput(r, 'pff_dl', dupDl[r.pff_dl]) : (r.pff_dl == null ? '' : r.pff_dl)) + '</td>' +
        rateCell(t) +
        edgeCell(t.rate, o.make) +
        edgeCell(t.rate == null ? null : 1 - t.rate, o.miss) +
        (showPos ? '<td class="ol-pos">' + (seed ? '<span class="ol-seed" title="' + esc('Seed ' + seed) + '">' + seed + '</span>' : '') + '</td>' : '') +
        '</tr>';
    }).join('');

    els.board.innerHTML = '<div class="ol-wrap"><table class="ol-board' + (state.edit ? ' is-editing' : '') + '"><thead>' + head +
      '</thead><tbody>' + body + '</tbody></table></div>';

    var bits = ['Hist is how often teams PFF ranked there made the playoffs, ' + basis.label + ' pooled' +
      (basis.key === 'r' ? ' (rank alone)' : '') + '. Edge is that rate less the price\u2019s implied chance; the Miss edge uses one minus the rate.'];
    if (oddsSource) bits.push('Prices: ' + oddsSource + '.');
    if (showPos) bits.push('Now is the seed a team holds in today\u2019s standings, 1-7 in its conference.');
    var missing = list.filter(function (r) { return r.pff_ol == null; }).length;
    if (missing) bits.push(missing + ' team' + (missing === 1 ? ' has' : 's have') + ' no ' + CUR + ' PFF rank yet.');
    els.boardNote.textContent = bits.join(' ');
  }

  function render() {
    Array.prototype.forEach.call(els.n.querySelectorAll('button'), function (b) {
      b.setAttribute('aria-pressed', String(Number(b.getAttribute('data-n')) === state.n));
    });
    Array.prototype.forEach.call(els.basis.querySelectorAll('button'), function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-basis') === state.basis));
    });
    els.edit.hidden = !D.canEdit();
    els.edit.setAttribute('aria-pressed', String(state.edit));
    els.edit.textContent = state.edit ? 'Done' : 'Edit ranks';
    writeParams();
    if (!rows) return;
    renderGrid();
    renderBoard();
  }

  /* ---------- params ---------- */

  function readParams() {
    var q = new URLSearchParams(location.search);
    var n = Number(q.get('n'));
    if (LOOKBACKS.indexOf(n) >= 0) state.n = n;
    var b = q.get('basis');
    if (BASES.some(function (x) { return x.key === b; })) state.basis = b;
  }

  function writeParams() {
    var q = new URLSearchParams();
    if (state.n !== 10) q.set('n', String(state.n));
    if (state.basis !== 'q') q.set('basis', state.basis);
    var qs = q.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
  }

  /* ---------- editing ---------- */

  function saveRank(input) {
    var team = input.getAttribute('data-team');
    var field = input.getAttribute('data-field');
    var row = rows.filter(function (r) { return r.season === CUR && r.team === team; })[0];
    if (!row) return;
    var raw = input.value.trim();
    var v = raw === '' ? null : Number(raw);
    if (v != null && (!/^\d+$/.test(raw) || v < 1 || v > RANKS)) {
      input.classList.add('is-err');
      input.title = 'A rank from 1 to 32';
      return;
    }
    if (v === row[field]) return;
    var fields = {};
    fields[field] = v;
    input.disabled = true;
    D.save(CUR, team, fields).then(function (saved) {
      row[field] = saved[field];
      if (!row.name && saved.name) row.name = saved.name;
      var focus = document.activeElement && document.activeElement.getAttribute
        ? [document.activeElement.getAttribute('data-team'), document.activeElement.getAttribute('data-field')] : null;
      render();
      // The board re-sorts by rank; keep the editor where they were typing.
      if (focus && focus[0]) {
        var back = els.board.querySelector('input[data-team="' + focus[0] + '"][data-field="' + focus[1] + '"]');
        if (back) back.focus();
      }
    }, function (e) {
      input.disabled = false;
      input.classList.add('is-err');
      input.title = e.message;
    });
  }

  /* ---------- loading ---------- */

  function loadOdds() {
    return fetch('/data/nfl_projections_' + CUR + '.json').then(function (r) {
      return r.ok ? r.json() : null;
    }).then(function (doc) {
      if (!doc) return;
      var byName = {};
      rows.forEach(function (r) { if (r.season === CUR) byName[r.name] = r.team; });
      (doc.teams || []).forEach(function (t) {
        var abbr = byName[t.team];
        if (abbr && t.odds) odds[abbr] = { make: t.odds.make, miss: t.odds.miss };
      });
      if (Object.keys(odds).length) oddsSource = 'Baker\u2019s Buns preseason make/miss playoff prices';
    }).catch(function () {});
  }

  function wire() {
    els.n.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-n]') : null;
      if (b) { state.n = Number(b.getAttribute('data-n')); render(); }
    });
    els.basis.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-basis]') : null;
      if (b) { state.basis = b.getAttribute('data-basis'); render(); }
    });
    els.edit.addEventListener('click', function () {
      if (!D.canEdit()) return;
      state.edit = !state.edit;
      render();
    });
    els.board.addEventListener('change', function (e) {
      if (e.target.matches('input[data-field]')) saveRank(e.target);
    });
    els.board.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target.matches('input[data-field]')) e.target.blur();
    });
    window.addEventListener('resize', function () {
      var t = els.grid.querySelector('table');
      if (t) Sticky.pinColumns(t, ['.ol-rk']);
    });
  }

  readParams();
  wire();
  render();
  D.load().then(function (r) {
    rows = r;
    if (r.standings && r.standings.played) {
      inPosition = {};
      Object.keys(r.standings.conference).forEach(function (c) {
        r.standings.conference[c].slice(0, 7).forEach(function (abbr, i) { inPosition[abbr] = i + 1; });
      });
    }
    return loadOdds();
  }).then(render).catch(function (e) {
    els.grid.innerHTML = '<p class="srs-empty">Error: ' + esc(e.message) + '</p>';
  });
})();
