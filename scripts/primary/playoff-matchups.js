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
 *
 * With no matchup picked, the page is a picker: the round's games by
 * conference, each a tile that opens it. The title brings the picker back.
 *
 * Three tabs over the picked game: Metrics (ratings, and each side's
 * projected team total as a range chart, with the implied spread and total
 * off its medians), Opponents (every game against a playoff team, its margin
 * and the QB faced, then the whole season's log), and Quarter Splits
 * (points by quarter off /api/quarter-splits, fetched the first time the tab
 * opens).
 */
(function () {
  'use strict';

  var SEASON = 2026;
  var DATA_URL = '/data/playoff_manifesto_' + SEASON + '.json';
  var SCHED_URL = '/data/nfl_schedule_' + SEASON + '.json';
  var QUARTERS_URL = '/api/quarter-splits?season=' + SEASON;
  var TABS = ['metrics', 'opponents', 'quarters'];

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
  var views = document.getElementById('pm-views');

  /* `game` is the matchup on screen: one game's key ("NE-DEN"), or '' for
   * none, which shows the round's matchup picker instead. */
  /* `games` is the chart's sample: 'all' of a team's games, or only those
   * against a 'playoff' team. */
  var state = { round: 'wc', game: '', tab: 'metrics', games: 'all', qview: 'od' };
  var quarters = null;      // /api/quarter-splits for the season, once fetched
  var quartersErr = false;
  var quartersLoading = false;
  var drawn = {};           // game key -> game, for the charts on screen
  var chartMax = 50;        // the charts' shared x-axis, set per render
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
        games: vs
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
    // vegas: the market line, null until a playoff-lines source exists (see impliedHtml).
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
    var bg = teamColor('nfl', a);
    return '<th class="pm-team" scope="col"' + (bg ? ' style="--team-bg:' + bg + '"' : '') + '>' +
      logo(a, 64, 'pm-logo') + '</th>';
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

  /* ---------- Metrics: the ratings table ---------- */

  function rowFn(g, rows) {
    return function (label, title, cell, cls) {
      rows.push('<tr class="' + (cls || '') + '">' + cell(g.away) + mid(label, title) + cell(g.home) + '</tr>');
    };
  }

  function metricRows(g) {
    var rows = [], row = rowFn(g, rows);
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

  /* ---------- Metrics: the team-total chart ----------
   * Each side's projected team total, built in the open: the offense's
   * points scored this season and the other defense's points allowed, each
   * as its games (dots), its 80% range (the band) and its median (◆). The
   * projected total is the mean of those two medians, plus or minus half the
   * home field; its range is the mean of the two ranges. The implied spread
   * and game total under the chart come off the two projected medians. */

  function quantile(sorted, p) {
    if (!sorted.length) return null;
    var i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }

  function spreadOf(xs) {
    var s = xs.slice().sort(function (a, b) { return a - b; });
    return { xs: xs, lo: quantile(s, 0.1), med: quantile(s, 0.5), hi: quantile(s, 0.9) };
  }

  // A team's games in the chart's sample.
  function sample(a) {
    var list = teams[a].games;
    return state.games === 'playoff' ? list.filter(function (e) { return playoff[e.opp]; }) : list;
  }

  /* `shift` is this side's share of home field: +hfa/2 at home, -hfa/2 away.
   * `neutral` is the median before it. */
  function sideTotal(off, def, shift) {
    var og = sample(off), dg = sample(def);
    var o = spreadOf(og.map(function (x) { return x.pf; }));
    var d = spreadOf(dg.map(function (x) { return x.pa; }));
    var ok = o.med != null && d.med != null;
    return {
      off: off, def: def, o: o, d: d, shift: shift,
      lo: ok ? (o.lo + d.lo) / 2 + shift : null,
      med: ok ? (o.med + d.med) / 2 + shift : null,
      hi: ok ? (o.hi + d.hi) / 2 + shift : null,
      neutral: ok ? (o.med + d.med) / 2 : null,
      games: { off: og, def: dg }
    };
  }

  function projection(g) {
    var hfa = g.neutral ? 0 : HFA;
    var away = sideTotal(g.away, g.home, -hfa / 2);
    var home = sideTotal(g.home, g.away, hfa / 2);
    var ok = away.med != null && home.med != null;
    return {
      away: away, home: home, hfa: hfa,
      spread: ok ? home.med - away.med : null,   // the home side's edge
      neutral: ok ? home.neutral - away.neutral : null,
      total: ok ? home.med + away.med : null
    };
  }

  function niceMax(x) {
    var steps = [10, 20, 30, 40, 50, 60, 70, 80];
    for (var i = 0; i < steps.length; i++) if (x <= steps[i]) return steps[i];
    return Math.ceil(x / 10) * 10;
  }

  /* One row: a caption across its top left (and its numbers top right),
   * then the band, the games and the median on one line. `cls` is the
   * team's series class; a projected row has no games and a heavier band. */
  function chartRow(o) {
    var s = '';
    var y = o.top + 26;
    if (o.band) s += '<rect class="pm-c-band" x="0" y="' + o.top + '" width="' + o.width + '" height="' + o.h + '"/>';
    s += '<text class="pm-c-cap' + (o.proj ? ' is-proj' : '') + '" x="4" y="' + (o.top + 12) + '">' + esc(o.label) + '</text>';
    if (o.med != null) {
      s += '<text class="pm-c-val' + (o.proj ? ' is-proj' : '') + '" x="' + (o.width - 4) + '" y="' + (o.top + 12) +
        '" text-anchor="end">' + (o.proj ? '<tspan class="pm-c-big">' + fmt(o.med) + '</tspan>' : fmt(o.med, 0)) +
        '<tspan class="pm-c-rng"> ' + fmt(o.lo, o.proj ? 1 : 0) + '–' + fmt(o.hi, o.proj ? 1 : 0) + '</tspan></text>';
      var x1 = o.x(o.lo), x2 = o.x(o.hi);
      if (o.proj) {
        s += '<line class="pm-c-range ' + o.cls + '" x1="' + x1 + '" x2="' + x2 + '" y1="' + y + '" y2="' + y + '">' +
          '<title>' + esc('8 in 10 games: ' + fmt(o.lo) + '–' + fmt(o.hi)) + '</title></line>';
      } else {
        s += '<rect class="pm-c-box ' + o.cls + '" x="' + x1 + '" y="' + (y - 8) + '" width="' + Math.max(2, x2 - x1) +
          '" height="16" rx="4"><title>' + esc('8 in 10 games: ' + fmt(o.lo, 0) + '–' + fmt(o.hi, 0)) + '</title></rect>';
      }
    }
    // The games, as a small beeswarm so equal scores stay countable.
    var lanes = [0, -4.5, 4.5, -9, 9], placed = [];
    (o.dots || []).slice().sort(function (a, b) { return a.v - b.v; }).forEach(function (d) {
      var cx = o.x(d.v), lane = 0;
      for (var li = 0; li < lanes.length; li++) {
        lane = li;
        if (!placed.some(function (p) { return p.lane === li && Math.abs(p.x - cx) < 6.5; })) break;
      }
      placed.push({ x: cx, lane: lane });
      s += '<circle class="pm-c-dot ' + o.cls + (d.po ? ' is-po' : '') + '" cx="' + cx.toFixed(1) + '" cy="' + (y + lanes[lane]) +
        '" r="3"><title>' + esc(d.tip) + '</title></circle>';
    });
    if (o.med != null) {
      var mx = o.x(o.med), r = o.proj ? 6.5 : 5;
      s += '<path class="pm-c-diamond' + (o.proj ? ' is-proj' : '') + '" d="M' + mx + ',' + (y - r) + 'L' + (mx + r) + ',' + y +
        'L' + mx + ',' + (y + r) + 'L' + (mx - r) + ',' + y + 'Z"><title>' + esc('Median ' + fmt(o.med)) + '</title></path>';
    }
    return s;
  }

  function gameDots(list, side, who) {
    return list.map(function (e) {
      var v = side === 'pf' ? e.pf : e.pa;
      return {
        v: v, po: !!playoff[e.opp],
        tip: who + ' · Wk ' + e.week + ' ' + (e.home ? 'vs ' : '@ ') + e.opp + ': ' + v +
          (side === 'pf' ? ' scored' : ' allowed') + ' (' + e.result + ' ' + e.pf + '-' + e.pa + ')'
      };
    });
  }

  function chartSvg(g, width) {
    var P = projection(g);
    var xmax = chartMax;
    var pad = { l: 10, r: 12, t: 4, b: 24 }, rowH = 40;
    var pw = width - pad.l - pad.r;
    var x = function (v) { return pad.l + Math.max(0, Math.min(xmax, v)) / xmax * pw; };
    var sides = [
      { t: P.away, cls: 'is-away', ocls: 'is-home' },
      { t: P.home, cls: 'is-home', ocls: 'is-away' }
    ];
    var hgt = pad.t + sides.length * 3 * rowH + pad.b;
    var s = '<svg class="pm-c-svg" width="' + width + '" height="' + hgt + '" viewBox="0 0 ' + width + ' ' + hgt +
      '" role="img" aria-label="' + esc('Projected team totals: ' + g.away + ' ' + fmt(P.away.med) + ', ' + g.home + ' ' + fmt(P.home.med)) + '">';
    // Gridlines every 10 behind everything.
    var y0 = hgt - pad.b;
    for (var gx = 10; gx < xmax; gx += 10) {
      s += '<line class="pm-c-grid" x1="' + x(gx) + '" x2="' + x(gx) + '" y1="' + pad.t + '" y2="' + y0 + '"/>';
    }
    sides.forEach(function (sd, i) {
      var t = sd.t, top = pad.t + i * 3 * rowH;
      var band = i % 2 === 1;
      if (i) s += '<line class="pm-c-rule" x1="0" x2="' + width + '" y1="' + top + '" y2="' + top + '"/>';
      s += chartRow({ top: top, h: rowH, width: width, x: x, band: band, cls: sd.cls,
        label: t.off + ' offense · scored · ' + t.games.off.length + ' g', lo: t.o.lo, med: t.o.med, hi: t.o.hi,
        dots: gameDots(t.games.off, 'pf', t.off) });
      s += chartRow({ top: top + rowH, h: rowH, width: width, x: x, band: band, cls: sd.ocls,
        label: t.def + ' defense · allowed · ' + t.games.def.length + ' g', lo: t.d.lo, med: t.d.med, hi: t.d.hi,
        dots: gameDots(t.games.def, 'pa', t.def) });
      s += chartRow({ top: top + 2 * rowH, h: rowH, width: width, x: x, band: band, cls: sd.cls, proj: true,
        label: t.off + ' team total' + (t.shift ? ' (' + (t.shift > 0 ? '+' : '−') + Math.abs(t.shift) + ' home field)' : ''), lo: t.lo, med: t.med, hi: t.hi });
    });
    s += '<line class="pm-c-axis" x1="' + pad.l + '" x2="' + (width - pad.r) + '" y1="' + y0 + '" y2="' + y0 + '"/>';
    for (var tx = 0; tx <= xmax; tx += 10) {
      s += '<text class="pm-c-tick" x="' + x(tx) + '" y="' + (y0 + 15) + '" text-anchor="middle">' + tx + '</text>';
    }
    return s + '</svg>';
  }

  /* A spread from the favorite's side: "DEN −3.5", or PK. */
  function spreadText(edge, away, home) {
    if (edge == null) return '—';
    if (Math.abs(edge) < 0.05) return 'PK';
    return (edge > 0 ? home : away) + ' −' + fmt(Math.abs(edge));
  }

  function impliedHtml(g) {
    var P = projection(g);
    function item(k, v, cls) {
      return '<div class="pm-imp' + (cls ? ' ' + cls : '') + '"><span class="pm-k">' + k + '</span><b>' + v + '</b></div>';
    }
    if (P.spread == null) {
      var none = [g.away, g.home].filter(function (a) { return !sample(a).length; });
      return '<div class="pm-implied"><p class="pm-imp-none">' +
        esc(none.join(' and ')) + (none.length > 1 ? ' have' : ' has') + ' no games against playoff teams.</p></div>';
    }
    // Home field shown beside the spread, so its swing can be read off.
    var out = item('Spread', spreadText(P.spread, g.away, g.home), 'is-key') +
      (g.neutral ? '' : item('Neutral', spreadText(P.neutral, g.away, g.home))) +
      item('Total', fmt(P.total), 'is-key');
    // The market's numbers, once a game has them: `g.vegas` holds spread
    // (home side's edge, positive when home is favored) and total. Nothing
    // fills it until a source for playoff lines is wired in.
    var V = g.vegas;
    if (V && V.spread != null) {
      out += item('Vegas', spreadText(V.spread, g.away, g.home) + ' · ' + fmt(V.total));
    }
    return '<div class="pm-implied">' + out + '</div>';
  }

  function chartBlock(g) {
    return '<section class="pm-block pm-chart-block" aria-label="Projected team totals">' +
      '<div class="pm-chart-head"><span class="pm-sec">Team totals · ' +
      (g.neutral ? 'neutral site' : g.home + ' +' + (HFA / 2) + ', ' + g.away + ' −' + (HFA / 2)) +
      (state.games === 'playoff' ? ' · vs playoff teams' : '') + '</span>' +
      '<span class="pm-key"><i class="pm-sw is-away"></i>' + g.away + '<i class="pm-sw is-home"></i>' + g.home + '</span></div>' +
      '<div class="pm-chart" data-game="' + gameKey(g) + '"></div>' +
      impliedHtml(g) +
      '</section>';
  }

  /* ---------- Opponents: margins against playoff teams ---------- */

  function shortQb(name) {
    return name ? name.replace(/^[A-Z][a-z]?\./, '') : '';
  }

  /* One game against a playoff team, in fixed slots: result, margin, the
   * opponent's logo and the QB faced. The score is in the tooltip. */
  function vsCell(e) {
    if (!e) return '<td class="pm-log is-empty"></td>';
    var m = e.pf - e.pa;
    return '<td class="pm-log" title="Wk ' + e.week + ' ' + (e.home ? 'vs ' : '@ ') + e.opp + ' ' + e.pf + '-' + e.pa +
      (e.qb ? ' (' + esc(e.qb) + ')' : '') + '">' +
      '<span class="pm-slots"><span class="pm-res r-' + e.result + '">' + e.result + '</span>' +
      '<span class="pm-mgn' + tone(m) + '">' + (m > 0 ? '+' : '') + m + '</span>' +
      logo(e.opp, 14, 'pm-opp') +
      '<span class="pm-qb">' + esc(shortQb(e.qb) || e.opp) + '</span></span></td>';
  }

  function opponentRows(g) {
    var rows = [], row = rowFn(g, rows);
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
    rows.push(sec('Games · margin and QB faced'));
    var A = teams[g.away].vs.games, H = teams[g.home].vs.games;
    var n = Math.max(A.length, H.length);
    for (var i = 0; i < n; i++) {
      rows.push('<tr>' + vsCell(A[i]) + mid(String(i + 1)) + vsCell(H[i]) + '</tr>');
    }
    if (!n) rows.push('<tr><td colspan="3" class="pm-dim">No games against playoff teams.</td></tr>');
    return rows.join('');
  }

  /* ---------- Quarter Splits ----------
   * The Quarter Splits page's table, set side against side. Periods run
   * across (1st, 2nd, 1H, 3rd, 4th, 2H, FT); each side's average and median
   * per game run down, off the weekly quarter_splits build
   * (/api/quarter-splits). The toggle picks which units meet, in the card's
   * away-then-home order:
   *
   *   od   Offense vs Defense: the away offense's points scored against the
   *        home defense's points allowed. Green favors the offense.
   *   do   Defense vs Offense: the away defense's points allowed against the
   *        home offense's points scored. Green favors the defense.
   *   net  Each side's points scored minus allowed, green when in its favor.
   *
   * Under the two, the projection: the mean of the two averages (in Net, the
   * away side's projected margin). Quarters are tinted on the page's fixed
   * league-wide scale; 1H, 2H and FT are totals and are not. */

  var QVIEWS = ['od', 'do', 'net'];
  var QCOLS = ['1st', '2nd', '1H', '3rd', '4th', '2H', 'FT'];
  var QTOT = [false, false, true, false, false, true, true];
  var PTS_STEPS = [[0, -1], [5.5, 0], [7, 0.3], [10, 0.7], [13, 1]];
  var DIFF_STEPS = [[-10, -1], [-7, -0.7], [-3, -0.3], [0, 0], [3, 0.3], [7, 0.7], [10, 1]];

  function interp(steps, x) {
    if (x <= steps[0][0]) return steps[0][1];
    for (var i = 1; i < steps.length; i++) {
      var a = steps[i - 1], b = steps[i];
      if (x <= b[0]) return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]);
    }
    return steps[steps.length - 1][1];
  }

  function median(xs) {
    if (!xs.length) return 0;
    var s = xs.slice().sort(function (a, b) { return a - b; });
    var m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // A game's line, read one way: 'pf' scored, 'pa' allowed, 'net' the two.
  function qLine(g, side) {
    if (side === 'net') return g.pf.map(function (x, i) { return x - g.pa[i]; });
    return g[side];
  }

  // -> { avg: [7], med: [7], n, ot } for one team read one way. Each column's
  // median is its own, as on the Quarter Splits page.
  function qAgg(games, side) {
    var cols = QCOLS.map(function () { return []; }), ot = 0;
    games.forEach(function (g) {
      var l = qLine(g, side);
      [l[0], l[1], l[0] + l[1], l[2], l[3], l[2] + l[3], l[0] + l[1] + l[2] + l[3] + l[4]]
        .forEach(function (x, i) { cols[i].push(x); });
      if (side === 'pf' ? g.pf[4] > 0 : side === 'pa' ? g.pa[4] > 0 : g.pf[4] > 0 || g.pa[4] > 0) ot++;
    });
    var n = games.length;
    return {
      avg: cols.map(function (c) { return n ? c.reduce(function (a, b) { return a + b; }, 0) / n : null; }),
      med: cols.map(function (c) { return n ? median(c) : null; }),
      n: n, ot: ot
    };
  }

  /* One period. `dir` turns a value into goodness from the side the view
   * favors: +1 high is green, -1 low is green; `net` reads the diff scale. */
  function qCell(x, i, dir, net) {
    if (x == null) return '<td class="is-zero">—</td>';
    var txt = (net && x > 0.05 ? '+' : '') + fmt(x);
    if (QTOT[i]) {
      var tcls = net && Math.abs(x) > 0.05 ? (x * dir > 0 ? ' is-pos' : ' is-neg') : '';
      return '<td class="qs-tot' + tcls + '">' + txt + '</td>';
    }
    var g = (net ? interp(DIFF_STEPS, x) : interp(PTS_STEPS, x)) * dir;
    if (Math.abs(g) < 0.001) return '<td>' + txt + '</td>';
    return '<td class="heat ' + (g > 0 ? 'is-pos' : 'is-neg') + '" style="--heat:' + Math.min(1, Math.abs(g)).toFixed(3) + '">' + txt + '</td>';
  }

  function qGroup(abbr, word, sub) {
    return '<tr class="qs-group"><th colspan="' + (QCOLS.length + 1) + '"><span class="qs-glabel">' +
      (abbr ? '<img ' + nflLogo(abbr, 18) + ' alt="">' + '<b>' + esc(abbr) + '</b> ' : '') + esc(word) +
      (sub ? '<span class="qs-sub">' + esc(sub) + '</span>' : '') + '</span></th></tr>';
  }

  function qRow(label, vals, dir, net, star) {
    return '<tr class="qs-aggrow"><th class="qs-rowhead qs-agg">' + esc(label) + '</th>' +
      vals.map(function (x, i) {
        return qCell(x, i, dir, net).replace('</td>', star && i === QCOLS.length - 1 ? '<span class="qs-ot">*</span></td>' : '</td>');
      }).join('') + '</tr>';
  }

  function qMsg(text) {
    return '<tr><td class="qs-none" colspan="' + (QCOLS.length + 1) + '">' + esc(text) + '</td></tr>';
  }

  function quarterTable(g) {
    var Q = quarters && quarters.teams;
    var body;
    if (!Q) {
      body = qMsg(quartersErr ? 'Could not load the quarter splits.' : 'Loading quarter splits…');
    } else {
      var v = state.qview, net = v === 'net';
      var games = {};
      [g.away, g.home].forEach(function (a) { games[a] = (Q[a] && Q[a].games) || []; });
      // Each side: which way it is read, and which way is green.
      //   od: away scored (high green) vs home allowed (high green: good for the offense)
      //   do: away allowed (low green) vs home scored (low green: good for the defense)
      var sides = v === 'od'
        ? [{ a: g.away, side: 'pf', word: 'offense · scored', dir: 1 }, { a: g.home, side: 'pa', word: 'defense · allowed', dir: 1 }]
        : v === 'do'
          ? [{ a: g.away, side: 'pa', word: 'defense · allowed', dir: -1 }, { a: g.home, side: 'pf', word: 'offense · scored', dir: -1 }]
          : [{ a: g.away, side: 'net', word: 'net', dir: 1 }, { a: g.home, side: 'net', word: 'net', dir: 1 }];
      body = '';
      sides.forEach(function (s) {
        s.agg = qAgg(games[s.a], s.side);
        body += qGroup(s.a, s.word, s.agg.n + ' games');
        body += s.agg.n
          ? qRow('Average', s.agg.avg, s.dir, net, s.agg.ot > 0) + qRow('Median', s.agg.med, s.dir, net, s.agg.ot > 0)
          : qMsg('No completed games yet for ' + s.a + '.');
      });
      // The projection: the two averages met halfway. In Net, the away
      // side's margin: its offense against the home defense, less the home
      // offense against its defense.
      var proj = null, word = '';
      if (sides[0].agg.n && sides[1].agg.n) {
        if (net) {
          var aO = qAgg(games[g.away], 'pf').avg, aD = qAgg(games[g.away], 'pa').avg;
          var hO = qAgg(games[g.home], 'pf').avg, hD = qAgg(games[g.home], 'pa').avg;
          proj = QCOLS.map(function (c, i) { return (aO[i] + hD[i]) / 2 - (hO[i] + aD[i]) / 2; });
          word = g.away + ' margin';
        } else {
          proj = QCOLS.map(function (c, i) { return (sides[0].agg.avg[i] + sides[1].agg.avg[i]) / 2; });
          word = (v === 'od' ? g.away : g.home) + ' points';
        }
      }
      body += qGroup('', 'Projected', word ? '· ' + word + ', no home field' : '');
      body += proj ? qRow('Projected', proj, sides[0].dir, net, false) : qMsg('Needs both sides\' games.');
    }
    return '<div class="qs-scroll pm-qs"><table class="qs-table">' +
      '<thead><tr><th class="qs-rowhead"></th>' +
      QCOLS.map(function (c, i) { return '<th' + (QTOT[i] ? ' class="qs-tot"' : '') + '>' + c + '</th>'; }).join('') +
      '</tr></thead><tbody>' + body + '</tbody></table></div>';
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

  /* One matchup, on its own: a label column and the two teams, its rows
   * the open tab's. */
  function card(item, r) {
    var g = item.g;
    var head = '<tr>' + teamHead(g.away) +
      '<th class="pm-mid pm-corner" scope="col">' + (g.neutral ? 'vs' : 'at') + '</th>' +
      teamHead(g.home) + '</tr>';
    var title = (item.conf === 'SB' ? '' : item.conf + ' ') + roundLabel(r) + ' · #' +
      seed(g.away) + ' ' + g.away + (g.neutral ? ' vs #' : ' at #') + seed(g.home) + ' ' + g.home;
    var body = state.tab === 'opponents' ? opponentRows(g)
      : state.tab === 'quarters' ? ''
      : metricRows(g);
    var after = state.tab === 'metrics' ? chartBlock(g)
      : state.tab === 'opponents' ? logTable(g)
      : quarterTable(g);
    return '<div class="pm-game">' +
      '<section class="pm-block" aria-label="' + esc(title) + '">' +
      '<table class="pm-table">' +
      '<colgroup><col><col class="pm-col-label"><col></colgroup>' +
      '<thead>' + head + '</thead><tbody>' + body +
      '</tbody></table></section>' + after + '</div>';
  }

  /* The charts are drawn to their box's width, so after the cards are in. */
  function drawCharts() {
    [].forEach.call(board.querySelectorAll('.pm-chart'), function (el) {
      var g = drawn[el.getAttribute('data-game')];
      var w = el.clientWidth;
      if (!g || !w || el.getAttribute('data-w') === String(w)) return;
      el.setAttribute('data-w', String(w));
      el.innerHTML = chartSvg(g, w);
    });
  }

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(drawCharts, 120);
  });

  function loadQuarters() {
    if (quarters || quartersLoading) return;
    quartersLoading = true;
    quartersErr = false;
    getJson(QUARTERS_URL).then(function (d) {
      quarters = d && d.teams ? d : { teams: {} };
    }).catch(function () {
      quartersErr = true;
    }).then(function () {
      quartersLoading = false;
      if (state.tab === 'quarters') render();
    });
  }

  /* The matchup menu lists the round on screen, so it is rebuilt whenever the
   * round changes; a pick that is not in the new round falls back to the
   * picker. Returns the picked game, or null. */
  function syncGameMenu(list) {
    if (menuRound !== state.round) {
      var prevConf = null;
      buildOptionMenu(gameMenu, list.map(function (it, i) {
        var o = {
          value: gameKey(it.g),
          label: matchupText(it.g),
          note: it.conf === 'SB' ? '' : it.conf,
          groupStart: i > 0 && prevConf !== it.conf
        };
        prevConf = it.conf;
        return o;
      }), 'game');
      menuRound = state.round;
    }
    var pick = null;
    list.forEach(function (it) { if (gameKey(it.g) === state.game) pick = it; });
    if (!pick) state.game = '';
    syncOptionMenu(gameBtn, gameMenu, state.game, pick ? matchupText(pick.g) : 'Choose a matchup', 'game');
    return pick;
  }

  /* ---------- the picker ---------- */

  function recordText(a) {
    var w = 0, l = 0, t = 0;
    teams[a].games.forEach(function (e) {
      if (e.result === 'W') w++; else if (e.result === 'L') l++; else t++;
    });
    return recordOf(w, l, t);
  }

  // One side of a tile: the team's color behind its logo, seed and record.
  function pickSide(a) {
    var bg = teamColor('nfl', a);
    return '<span class="pm-pick-side"' + (bg ? ' style="--team-bg:' + bg + '"' : '') + '>' +
      logo(a, 64, 'pm-pick-logo') +
      '<span class="pm-pick-name"><b>#' + seed(a) + ' ' + esc(a) + '</b>' +
      '<span class="pm-pick-rec">' + recordText(a) + '</span></span></span>';
  }

  function pickTile(it) {
    var g = it.g;
    return '<button type="button" class="pm-pick" data-pick="' + gameKey(g) + '" aria-label="' +
      esc(teams[g.away].team + (g.neutral ? ' vs ' : ' at ') + teams[g.home].team) + '">' +
      pickSide(g.away) +
      '<span class="pm-pick-at">' + (g.neutral ? 'vs' : 'at') + '</span>' +
      pickSide(g.home) + '</button>';
  }

  /* The round's games under a bar per conference (one for the Super Bowl). */
  function pickerHtml(list) {
    if (!list.length) return '<p class="pm-empty">No games in this round yet.</p>';
    var groups = [];
    list.forEach(function (it) {
      var last = groups[groups.length - 1];
      if (!last || last.conf !== it.conf) groups.push(last = { conf: it.conf, items: [] });
      last.items.push(it);
    });
    return groups.map(function (grp) {
      var name = grp.conf === 'SB' ? 'Super Bowl' : grp.conf;
      return '<section class="pm-conf" aria-label="' + name + '">' +
        '<h3 class="pm-conf-bar' + (grp.conf === 'SB' ? '' : ' is-' + grp.conf.toLowerCase()) + '">' + name + '</h3>' +
        '<div class="pm-picks">' + grp.items.map(pickTile).join('') + '</div></section>';
    }).join('');
  }

  function render() {
    var b = bracket();
    var r = state.round;
    var list = roundGames(b, r);
    var pick = syncGameMenu(list);

    var banner = r !== 'wc'
      ? '<p class="pm-banner">Projected. The Wild Card hasn\'t been played, so this round assumes the SRS favorite wins every game before it, and the 1 seed hosts the lowest seed left.</p>'
      : '';

    // The tabs and their tools are for a picked game only.
    views.hidden = !pick;
    document.getElementById('pm-games').hidden = !pick || state.tab !== 'metrics';
    document.getElementById('pm-qview').hidden = !pick || state.tab !== 'quarters';
    drawn = {};
    if (!pick) {
      board.innerHTML = banner + pickerHtml(list);
      return;
    }
    if (state.tab === 'quarters') loadQuarters();
    drawn[gameKey(pick.g)] = pick.g;
    var top = 30;
    [pick.g.away, pick.g.home].forEach(function (a) {
      sample(a).forEach(function (e) { top = Math.max(top, e.pf, e.pa); });
    });
    chartMax = niceMax(top + 1);
    board.innerHTML = banner +
      '<div class="pm-grid">' + card(pick, r) + '</div>' + pageNote();
    drawCharts();
  }

  /* The tab's key, once under the cards rather than in each. */
  function pageNote() {
    var t = '';
    if (state.tab === 'metrics') {
      t = (state.games === 'playoff'
        ? 'Only games against the current 1-7 seeds feed the chart, its team totals, spread and total. '
        : '') +
        'Each band spans 8 in 10 games and ◆ is the median; ringed dots are games against playoff teams. ' +
        'A team total is the mean of its offense\'s median and the other defense\'s, ±' + (HFA / 2) +
        ' for home field (none in the Super Bowl). The spread and total come off the two team totals.';
    } else if (state.tab === 'opponents') {
      t = 'Playoff teams are the current 1-7 seeds in either conference. Margin is points for minus against; ' +
        'hover a game for its score. The season log under it shades games against playoff teams.';
    } else if (quarters && quarters.teams) {
      var wk = 0;
      Object.keys(quarters.teams).forEach(function (a) {
        (quarters.teams[a].games || []).forEach(function (g) { if (!g.postseason) wk = Math.max(wk, g.week || 0); });
      });
      var v = state.qview;
      t = 'Points per game by quarter' + (wk ? ', through week ' + wk : '') + ' (rebuilt Tuesdays). ' +
        (v === 'od' ? 'Offense vs Defense sets the away offense against the home defense: green favors the offense. '
          : v === 'do' ? 'Defense vs Offense sets the away defense against the home offense: green favors the defense. '
          : 'Net is points scored minus allowed, green when in that side\'s favor; Projected is the away side\'s margin. ') +
        'Colors run on the Quarter Splits page\'s fixed league-wide range' +
        (v === 'net' ? ', deepest at ±10 in a quarter' : ': 0 points in a quarter, 5.5 average (uncolored), 13+ the most') +
        '. 1H, 2H and FT are totals and are not heatmapped; OT points are in FT only, marked *. ' +
        'Projected meets the two averages halfway, with no home field.';
    }
    return t ? '<p class="pm-note">' + t + '</p>' : '';
  }

  function syncTabs() {
    TABS.forEach(function (k) {
      var t = document.getElementById('tab-' + k);
      t.setAttribute('aria-selected', String(k === state.tab));
      t.tabIndex = k === state.tab ? 0 : -1;
    });
    board.setAttribute('aria-labelledby', 'tab-' + state.tab);
  }

  function showTab(k) {
    if (k === state.tab) return;
    state.tab = k;
    syncTabs();
    render();
    writeUrl();
  }

  /* ---------- controls ---------- */

  var REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');
  var SWAP_MS = 160;        // matches the fade in playoff-matchups.css
  var swapTimer = null;

  // The label on screen is the one read out; the other is hidden from AT.
  function syncGamesToggle() {
    var btn = document.getElementById('pm-games');
    var on = state.games === 'playoff';
    btn.setAttribute('aria-pressed', String(on));
    btn.querySelector('.is-on').setAttribute('aria-hidden', String(!on));
    btn.querySelector('.is-off').setAttribute('aria-hidden', String(on));
  }

  function syncSeg(groupId, attr, val) {
    [].forEach.call(document.querySelectorAll('#' + groupId + ' button'), function (btn) {
      btn.setAttribute('aria-pressed', String(btn.getAttribute(attr) === val));
    });
  }

  function writeUrl() {
    var q = new URLSearchParams();
    if (state.round !== 'wc') q.set('round', state.round);
    if (state.game) q.set('game', state.game);
    if (state.tab !== 'metrics') q.set('tab', state.tab);
    if (state.games !== 'all') q.set('games', state.games);
    if (state.qview !== 'od') q.set('qview', state.qview);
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
    var t = (q.get('tab') || '').toLowerCase();
    if (TABS.indexOf(t) >= 0) state.tab = t;
    if (q.get('games') === 'playoff') state.games = 'playoff';
    var qv = (q.get('qview') || '').toLowerCase();
    if (QVIEWS.indexOf(qv) >= 0) state.qview = qv;
  }

  function wire() {
    document.getElementById('pm-qview').addEventListener('click', function (e) {
      var btn = e.target.closest('button');
      if (!btn || btn.getAttribute('data-qview') === state.qview) return;
      state.qview = btn.getAttribute('data-qview');
      syncSeg('pm-qview', 'data-qview', state.qview);
      render();
      writeUrl();
    });
    // One toggle: pressed reads only games against playoff teams. The chart
    // fades out, redraws on the new sample, and fades back in.
    document.getElementById('pm-games').addEventListener('click', function () {
      state.games = state.games === 'playoff' ? 'all' : 'playoff';
      syncGamesToggle();
      writeUrl();
      if (REDUCED_MOTION.matches) { render(); return; }
      board.classList.add('is-swapping');
      clearTimeout(swapTimer);
      swapTimer = setTimeout(function () {
        render();
        requestAnimationFrame(function () {
          requestAnimationFrame(function () { board.classList.remove('is-swapping'); });
        });
      }, SWAP_MS);
    });
    document.getElementById('pm-home').addEventListener('click', function () {
      if (!state.game) return;
      state.game = '';
      render();
      writeUrl();
    });
    board.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('[data-pick]') : null;
      if (!t) return;
      state.game = t.getAttribute('data-pick');
      render();
      writeUrl();
      window.scrollTo(0, 0);
    });
    views.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('[data-tab]') : null;
      if (t) showTab(t.getAttribute('data-tab'));
    });
    // Arrow keys move between the tabs, as a tablist's should.
    views.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      var i = TABS.indexOf(state.tab);
      i = (i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length;
      showTab(TABS[i]);
      document.getElementById('tab-' + TABS[i]).focus();
      e.preventDefault();
    });
    document.getElementById('pm-round').addEventListener('click', function (e) {
      var btn = e.target.closest('button');
      if (!btn) return;
      if (btn.getAttribute('data-round') === state.round) return;
      state.round = btn.getAttribute('data-round');
      state.game = '';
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
  syncGamesToggle();
  syncSeg('pm-qview', 'data-qview', state.qview);
  syncTabs();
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
