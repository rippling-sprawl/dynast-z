/* Playoff Matchups — one round's games, side against side.
 *
 * Seeds, SRS, turnovers and the QBs faced come off the Playoff Manifesto
 * build (data/playoff_manifesto_<season>.json); every score, record and the
 * week-by-week log comes off the committed schedule, so a result lands here as
 * soon as the schedule file has it.
 *
 * Before the playoffs start, the Wild Card round is built from the current
 * seeds (1 on bye, 7 at 2, 6 at 3, 5 at 4). Later rounds have no results to
 * build from yet, so they are projected: the SRS line's favorite advances, and
 * the bracket reseeds the way the NFL's does (the 1 seed hosts the lowest seed
 * left). Each projected round says so in its header.
 */
(function () {
  'use strict';

  var SEASON = 2026;
  var DATA_URL = '/data/playoff_manifesto_' + SEASON + '.json';
  var SCHED_URL = '/data/nfl_schedule_' + SEASON + '.json';

  var HFA = 1.5;            // points of home field in every line on the page
  var REG_WEEKS = 18;
  var ROUNDS = [
    { key: 'wc', label: 'Wild Card' },
    { key: 'div', label: 'Divisional' },
    { key: 'conf', label: 'Conference' },
    { key: 'sb', label: 'Super Bowl' }
  ];
  var CONFS = ['AFC', 'NFC'];

  var board = document.getElementById('pm-board');
  var gameBtn = document.getElementById('f-game');
  var gameMenu = document.getElementById('game-menu');

  /* `game` is the matchup filter: one game's key ("NE-DEN"), or 'all' for
   * every game in the round. */
  var state = { round: 'wc', game: 'all' };
  var menuRound = null;     // the round the matchup menu was last built for
  var teams = {};           // abbr -> manifesto team, plus derived fields
  var playoff = {};         // abbr -> true for every current top-7 seed
  var doc = null;

  /* ---------- helpers ---------- */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmt(n, d) {
    if (n == null || isNaN(n)) return '—';
    return Number(n).toFixed(d == null ? 1 : d);
  }

  function signed(n, d) {
    if (n == null || isNaN(n)) return '—';
    var s = fmt(n, d);
    return n > 0 ? '+' + s : s;
  }

  function logo(abbr, px, cls) {
    var t = teams[abbr];
    return '<img class="' + cls + '" ' + nflLogo(abbr, px) + ' alt="' +
      esc(t ? t.team : abbr) + '" loading="lazy">';
  }

  /* A cell tinted by where a rank sits in the league: green toward 1, red
   * toward `of`. Ranks are the whole field's, so the same color means the same
   * thing in every column. Returns the cell's class (plus `cls`) and style
   * attributes; the tint itself is the theme's heat tokens, in the CSS. */
  function heat(rank, of, cls) {
    var t = rank == null || !of ? 0 : (of + 1 - 2 * rank) / (of - 1);   // 1 best .. -1 worst
    t = Math.max(-1, Math.min(1, t));
    var amt = Math.abs(t);
    if (amt < 0.1) return cls ? ' class="' + cls + '"' : '';
    return ' class="pm-heat ' + (t > 0 ? 'is-good' : 'is-bad') + (cls ? ' ' + cls : '') +
      '" style="--heat:' + amt.toFixed(2) + '"';
  }

  function tone(n) {
    if (n == null || isNaN(n) || n === 0) return '';
    return n > 0 ? ' is-pos' : ' is-neg';
  }

  function recordOf(w, l, t) {
    return w + '-' + l + (t ? '-' + t : '');
  }

  function rankAll(list, val, desc) {
    var sorted = list.slice().sort(function (a, b) {
      return desc ? val(b) - val(a) : val(a) - val(b);
    });
    var out = {};
    sorted.forEach(function (t, i) {
      // Ties share the better rank.
      var prev = sorted[i - 1];
      out[t.abbr] = prev && val(prev) === val(t) ? out[prev.abbr] : i + 1;
    });
    return out;
  }

  /* ---------- season log off the schedule ---------- */

  function buildLogs(sched) {
    Object.keys(teams).forEach(function (a) {
      teams[a].log = {};
      teams[a].games = [];
    });
    (sched.weeks || []).forEach(function (wk) {
      (wk.games || []).forEach(function (g) {
        [['away', 'home'], ['home', 'away']].forEach(function (side) {
          var me = g[side[0]], opp = g[side[1]];
          var t = teams[me];
          if (!t) return;
          var entry = { week: wk.week, opp: opp, home: side[0] === 'home', neutral: !!g.neutral };
          if (g.score) {
            var pf = side[0] === 'away' ? g.score[0] : g.score[1];
            var pa = side[0] === 'away' ? g.score[1] : g.score[0];
            entry.pf = pf;
            entry.pa = pa;
            entry.result = pf > pa ? 'W' : pf < pa ? 'L' : 'T';
            t.games.push(entry);
          }
          t.log[wk.week] = entry;
        });
      });
    });
    Object.keys(teams).forEach(function (a) {
      var t = teams[a];
      var qbs = {};
      (t.qbsFaced || []).forEach(function (q) { qbs[q.week] = q.name; });
      Object.keys(t.log).forEach(function (w) {
        if (qbs[w]) t.log[w].qb = qbs[w];
      });
      var games = t.games;
      var pf = 0, pa = 0;
      games.forEach(function (g) { pf += g.pf; pa += g.pa; });
      t.ppg = games.length ? pf / games.length : null;
      t.papg = games.length ? pa / games.length : null;

      var vs = games.filter(function (g) { return playoff[g.opp]; });
      var w = 0, l = 0, ti = 0, vpf = 0, vpa = 0;
      vs.forEach(function (g) {
        if (g.result === 'W') w++; else if (g.result === 'L') l++; else ti++;
        vpf += g.pf; vpa += g.pa;
      });
      t.vs = {
        n: vs.length, w: w, l: l, t: ti,
        pf: vs.length ? vpf / vs.length : null,
        pa: vs.length ? vpa / vs.length : null,
        margin: vs.length ? (vpf - vpa) / vs.length : null,
        margins: vs.map(function (g) { return g.pf - g.pa; })
      };
    });
  }

  /* ---------- lines ---------- */

  /* Every line is from the home side's view: positive means home is better.
   * `neutral` drops home field (the Super Bowl). */
  function lines(away, home, neutral) {
    var hfa = neutral ? 0 : HFA;
    var a = teams[away], h = teams[home];
    var srs = (h.srs && a.srs) ? h.srs.srs - a.srs.srs + hfa : null;
    var marg = (h.vs.margin != null && a.vs.margin != null) ? h.vs.margin - a.vs.margin + hfa : null;
    var homeTT = (h.ppg + a.papg) / 2 + hfa / 2;
    var awayTT = (a.ppg + h.papg) / 2 - hfa / 2;
    return {
      srs: srs, margin: marg,
      homeTT: homeTT, awayTT: awayTT,
      spread: homeTT - awayTT, total: homeTT + awayTT
    };
  }

  /* ---------- bracket ---------- */

  function seedsOf(conf) {
    var bySeed = {};
    Object.keys(teams).forEach(function (a) {
      var t = teams[a];
      if (t.conf === conf && t.status && t.status.seed && t.status.seed <= 7) bySeed[t.status.seed] = a;
    });
    return bySeed;
  }

  function game(away, home, neutral) {
    var l = lines(away, home, neutral);
    // The SRS line picks who advances in a projected round.
    var winner = (l.srs == null ? l.spread : l.srs) >= 0 ? home : away;
    // vegas: the market line, null until a playoff-lines source exists (see vegasRows).
    return { away: away, home: home, neutral: !!neutral, lines: l, vegas: null, winner: winner };
  }

  function seed(a) { return teams[a].status.seed; }

  /* Each conference's games for every round, projected forward from the
   * Wild Card by the SRS favorite. */
  function bracket() {
    var out = { wc: {}, div: {}, conf: {}, sb: null };
    var champs = {};
    CONFS.forEach(function (c) {
      var s = seedsOf(c);
      var wc = [[7, 2], [6, 3], [5, 4]]
        .filter(function (p) { return s[p[0]] && s[p[1]]; })
        .map(function (p) { return game(s[p[0]], s[p[1]]); });
      out.wc[c] = wc;

      var left = [s[1]].concat(wc.map(function (g) { return g.winner; }))
        .filter(Boolean)
        .sort(function (x, y) { return seed(x) - seed(y); });
      var div = left.length === 4
        ? [game(left[3], left[0]), game(left[2], left[1])]
        : [];
      out.div[c] = div;

      var final = div.map(function (g) { return g.winner; })
        .sort(function (x, y) { return seed(x) - seed(y); });
      var cg = final.length === 2 ? [game(final[1], final[0])] : [];
      out.conf[c] = cg;
      champs[c] = cg.length ? cg[0].winner : null;
    });
    if (champs.AFC && champs.NFC) out.sb = game(champs.AFC, champs.NFC, true);
    return out;
  }

  /* ---------- render ---------- */

  /* The team is its logo, filling the cell. Used by both the matchup table
   * and the QBs-faced table under it. */
  function teamHead(a) {
    return '<th class="pm-team" scope="col">' + logo(a, 64, 'pm-logo') + '</th>';
  }

  /* Every row is away | label | home: the label column sits between the two
   * teams, so each number reads against the one across from it. */
  function mid(label, title) {
    return '<th scope="row" class="pm-mid"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + label + '</th>';
  }

  /* A section heading across all three columns. */
  function sec(text) {
    return '<tr class="pm-sec-row pm-group-start"><td colspan="3"><span class="pm-sec">' + text + '</span></td></tr>';
  }

  function statRows(g) {
    var rows = [];
    function row(label, title, cell, cls) {
      rows.push('<tr class="' + (cls || '') + '">' + cell(g.away) + mid(label, title) + cell(g.home) + '</tr>');
    }

    rows.push(sec('vs Playoff Teams'));
    row('Record', 'Record against teams currently seeded 1-7 in either conference', function (a) {
      var v = teams[a].vs;
      var cls = v.w > v.l ? ' is-pos' : v.w < v.l ? ' is-neg' : '';
      return '<td class="pm-big' + cls + '">' + (v.n ? recordOf(v.w, v.l, v.t) : '—') + '</td>';
    });
    row('Points', 'Average margin against playoff teams (points for – points against per game)', function (a) {
      var v = teams[a].vs;
      if (!v.n) return '<td>—</td>';
      return '<td><b class="' + tone(v.margin).trim() + '">' + signed(v.margin) + '</b> ' +
        '<span class="pm-dim">(' + fmt(v.pf) + '–' + fmt(v.pa) + ')</span></td>';
    });
    row('Margin', 'Each game against a playoff team, in order', function (a) {
      var m = teams[a].vs.margins;
      return '<td class="pm-margins">' + (m.length ? m.join(', ') : '—') + '</td>';
    });

    rows.push(sec('Simple Rating System'));
    row('SRS', 'Simple Rating System: points per game better than average, schedule-adjusted', function (a) {
      var s = teams[a].srs || {};
      return '<td' + heat(s.ranks && s.ranks.srs, 32, 'pm-big') + '>' + fmt(s.srs) + '</td>';
    });
    row('OSRS', 'Offensive SRS', function (a) {
      var s = teams[a].srs || {};
      return '<td' + heat(s.ranks && s.ranks.osrs, 32) + '>' + fmt(s.osrs) + '</td>';
    });
    row('DSRS', 'Defensive SRS', function (a) {
      var s = teams[a].srs || {};
      return '<td' + heat(s.ranks && s.ranks.dsrs, 32) + '>' + fmt(s.dsrs) + '</td>';
    });

    row('TO +/-', 'Turnover margin (takeaways–giveaways)', function (a) {
      var r = teams[a].raw || {};
      return '<td' + heat(teams[a].toRank, 32) + '><b class="' + tone(r.turnovers).trim() + '">' +
        signed(r.turnovers, 0) + '</b> <span class="pm-dim">(' + r.takeaways + '–' + r.giveaways + ')</span></td>';
    }, 'pm-group-start');
    return rows.join('');
  }

  /* A line from one side's view: the favorite lays points (-3.5), the dog
   * gets them (+3.5). `edge` is the home side's, as lines() returns it. */
  function sideLine(edge, isHome) {
    if (edge == null) return '<td class="pm-num pm-dim">—</td>';
    var v = isHome ? -edge : edge;
    if (Math.abs(v) < 0.05) return '<td class="pm-num">PK</td>';
    return '<td class="pm-num' + (v < 0 ? ' is-fav' : ' pm-dim') + '">' + (v > 0 ? '+' : '') + fmt(v) + '</td>';
  }

  function lineRows(g) {
    var L = g.lines;
    function pair(label, title, away, home) {
      return '<tr>' + away + mid(label, title) + home + '</tr>';
    }
    function whole(label, value) {
      return '<tr><td colspan="3" class="pm-line">' +
        '<span class="pm-k">' + label + '</span> ' + value + '</td></tr>';
    }
    return [
      sec('Lines · ' + (g.neutral ? 'neutral site' : HFA + ' pt home field')),
      pair('SRS', 'SRS difference plus home field', sideLine(L.srs, false), sideLine(L.srs, true)),
      pair('Margin', 'Point-margin-vs-playoff-teams difference plus home field',
        sideLine(L.margin, false), sideLine(L.margin, true)),
      sec('Projections'),
      pair('TT', 'Projected team total',
        '<td class="pm-num">' + fmt(L.awayTT) + '</td>', '<td class="pm-num">' + fmt(L.homeTT) + '</td>'),
      pair('Spread', '', sideLine(L.spread, false), sideLine(L.spread, true)),
      whole('Total', fmt(L.total))
    ].concat(vegasRows(g, sec, pair, whole)).join('');
  }

  /* The market's numbers, once a game has them: `g.vegas` holds the same
   * shape as the projections — awayTT, homeTT, spread (home side's edge,
   * positive when home is favored) and total. Nothing fills it until a source
   * for playoff lines is wired in, so until then the section is not drawn. */
  function vegasRows(g, sec, pair, whole) {
    var V = g.vegas;
    if (!V || V.spread == null) return [];
    return [
      sec('Vegas'),
      pair('TT', 'Implied team total',
        '<td class="pm-num">' + fmt(V.awayTT) + '</td>', '<td class="pm-num">' + fmt(V.homeTT) + '</td>'),
      pair('Spread', '', sideLine(V.spread, false), sideLine(V.spread, true)),
      whole('Total', fmt(V.total))
    ];
  }

  /* One week of one team's season, in fixed slots — result, score, the
   * opponent's logo, the QB faced — so the logos and names line up down the
   * column however wide the score is. An unplayed week puts "@" in the result
   * slot and the opponent where the QB goes. */
  function logCell(a, w) {
    var e = teams[a].log[w];
    if (!e) return '<td class="pm-log is-bye">BYE</td>';
    var shade = playoff[e.opp] ? ' is-po' : '';
    function slots(res, score, who) {
      return '<span class="pm-slots">' + res +
        '<span class="pm-score">' + score + '</span>' +
        logo(e.opp, 14, 'pm-opp') +
        '<span class="pm-qb">' + who + '</span></span>';
    }
    if (e.result) {
      var who = e.qb ? e.qb.replace(/^[A-Z][a-z]?\./, '') : e.opp;
      return '<td class="pm-log' + shade + '" title="Wk ' + w + ' ' + (e.home ? 'vs ' : '@ ') + e.opp +
        (e.qb ? ' (' + esc(e.qb) + ')' : '') + '">' +
        slots('<span class="pm-res r-' + e.result + '">' + e.result + '</span>', e.pf + '-' + e.pa, esc(who)) +
        '</td>';
    }
    return '<td class="pm-log is-future' + shade + '">' +
      slots('<span class="pm-res">' + (e.home ? '' : '@') + '</span>', '', e.opp) + '</td>';
  }

  /* The QBs-faced log: its own table under the matchup, the same three
   * columns, with the week number in the middle. */
  function logTable(g) {
    var rows = [];
    for (var w = 1; w <= REG_WEEKS; w++) {
      rows.push('<tr>' + logCell(g.away, w) + mid(String(w)) + logCell(g.home, w) + '</tr>');
    }
    return '<section class="pm-block pm-log-block" aria-label="QBs faced: ' + g.away + ' and ' + g.home + '">' +
      '<table class="pm-table">' +
      '<colgroup><col><col class="pm-col-label"><col></colgroup>' +
      '<thead><tr>' + teamHead(g.away) +
      '<th scope="col" class="pm-mid">Wk</th>' +
      teamHead(g.home) + '</tr></thead>' +
      '<tbody>' + rows.join('') + '</tbody></table></section>';
  }

  function gameKey(g) { return g.away + '-' + g.home; }

  /* The round's games in bracket order, each with the label its card and the
   * matchup menu share. */
  function roundGames(b, r) {
    if (r === 'sb') return b.sb ? [{ conf: 'SB', g: b.sb }] : [];
    var out = [];
    CONFS.forEach(function (c) {
      (b[r][c] || []).forEach(function (g) { out.push({ conf: c, g: g }); });
    });
    return out;
  }

  function roundLabel(r) {
    for (var i = 0; i < ROUNDS.length; i++) if (ROUNDS[i].key === r) return ROUNDS[i].label;
    return '';
  }

  function matchupText(g) {
    return g.away + (g.neutral ? ' vs ' : ' at ') + g.home;
  }

  /* One matchup, on its own: a label column and the two teams. */
  function card(item, r) {
    var g = item.g;
    var head = '<tr>' + teamHead(g.away) +
      '<th class="pm-mid pm-corner" scope="col">' + (g.neutral ? 'vs' : 'at') + '</th>' +
      teamHead(g.home) + '</tr>';
    var title = (item.conf === 'SB' ? '' : item.conf + ' ') + roundLabel(r) + ' · #' +
      seed(g.away) + ' ' + g.away + (g.neutral ? ' vs #' : ' at #') + seed(g.home) + ' ' + g.home;
    return '<div class="pm-game">' +
      '<section class="pm-block" aria-label="' + esc(title) + '">' +
      '<table class="pm-table">' +
      '<colgroup><col><col class="pm-col-label"><col></colgroup>' +
      '<thead>' + head + '</thead><tbody>' +
      statRows(g) + lineRows(g) +
      '</tbody></table></section>' +
      logTable(g) + '</div>';
  }

  /* The matchup menu lists the round on screen, so it is rebuilt whenever the
   * round changes; a pick that is not in the new round falls back to all. */
  function syncGameMenu(list) {
    if (menuRound !== state.round) {
      var prevConf = null;
      buildOptionMenu(gameMenu, [{ value: 'all', label: 'All matchups' }].concat(list.map(function (it) {
        var o = {
          value: gameKey(it.g),
          label: matchupText(it.g),
          note: it.conf === 'SB' ? '' : it.conf,
          groupStart: prevConf !== it.conf
        };
        prevConf = it.conf;
        return o;
      })), 'game');
      menuRound = state.round;
    }
    var pick = null;
    list.forEach(function (it) { if (gameKey(it.g) === state.game) pick = it; });
    if (!pick) state.game = 'all';
    syncOptionMenu(gameBtn, gameMenu, state.game, pick ? matchupText(pick.g) : 'All matchups', 'game');
  }

  function render() {
    var b = bracket();
    var r = state.round;
    var list = roundGames(b, r);
    syncGameMenu(list);

    var shown = state.game === 'all'
      ? list
      : list.filter(function (it) { return gameKey(it.g) === state.game; });

    var banner = r !== 'wc'
      ? 'Projected. The Wild Card hasn\'t been played, so this round assumes the SRS favorite wins every game before it, and the 1 seed hosts the lowest seed left.'
      : 'Seeded from the current standings. Week 18 can still change who plays whom.';

    board.innerHTML = '<p class="pm-banner">' + banner + '</p>' +
      (shown.length
        ? '<div class="pm-grid">' + shown.map(function (it) { return card(it, r); }).join('') + '</div>'
        : '<p class="pm-empty">No games in this round yet.</p>');
  }

  /* ---------- controls ---------- */

  function syncSeg(groupId, attr, val) {
    [].forEach.call(document.querySelectorAll('#' + groupId + ' button'), function (btn) {
      btn.setAttribute('aria-pressed', String(btn.getAttribute(attr) === val));
    });
  }

  function writeUrl() {
    var q = new URLSearchParams();
    if (state.round !== 'wc') q.set('round', state.round);
    if (state.game !== 'all') q.set('game', state.game);
    var s = q.toString();
    history.replaceState(null, '', location.pathname + (s ? '?' + s : ''));
  }

  function readUrl() {
    var q = new URLSearchParams(location.search);
    var r = (q.get('round') || '').toLowerCase();
    if (ROUNDS.some(function (x) { return x.key === r; })) state.round = r;
    // Checked against the round's games at first render, which drops any
    // that are not in it.
    var k = (q.get('game') || '').toUpperCase();
    if (/^[A-Z]{2,3}-[A-Z]{2,3}$/.test(k)) state.game = k;
  }

  function wire() {
    document.getElementById('pm-round').addEventListener('click', function (e) {
      var btn = e.target.closest('button');
      if (!btn) return;
      if (btn.getAttribute('data-round') === state.round) return;
      state.round = btn.getAttribute('data-round');
      state.game = 'all';
      syncSeg('pm-round', 'data-round', state.round);
      render();
      writeUrl();
    });
    var gameDd = registerDropdown(document.getElementById('dd-game'));
    gameMenu.addEventListener('click', function (e) {
      var opt = e.target.closest ? e.target.closest('.dd-opt') : null;
      if (!opt || !gameMenu.contains(opt)) return;
      state.game = opt.getAttribute('data-game');
      closeDropdown(gameDd, true);
      render();
      writeUrl();
    });
  }

  /* ---------- load ---------- */

  function getJson(url) {
    return fetch(url, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  readUrl();
  syncSeg('pm-round', 'data-round', state.round);
  wire();

  Promise.all([
    getJson(DATA_URL),
    getJson(SCHED_URL)
  ]).then(function (res) {
    doc = res[0];
    (doc.teams || []).forEach(function (t) {
      teams[t.abbr] = t;
      if (t.status && t.status.seed && t.status.seed <= 7) playoff[t.abbr] = true;
    });
    var list = Object.keys(teams).map(function (a) { return teams[a]; });
    var to = rankAll(list, function (t) { return (t.raw && t.raw.turnovers) || 0; }, true);
    list.forEach(function (t) { t.toRank = to[t.abbr]; });

    buildLogs(res[1]);
    render();
    writeUrl();   // drops any ?game= that is not in the round

  }).catch(function () {
    board.innerHTML = '<p class="pm-empty">Could not load the matchups.</p>';
  });
})();
