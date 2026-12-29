/* Playoff Matchups — one round's games, side against side.
 *
 * Seeds, SRS, turnovers, sacks, red-zone rates and the QBs faced come off the Playoff Manifesto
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
 * opens), Trenches (one offensive line against the other front seven, with
 * injuries and pressure rates; see the Trenches section), and Notes (the game page's notes, in three sections: the game
 * itself, then each side's).
 */
(function () {
  'use strict';

  var SEASON = 2026;
  var DATA_URL = '/data/playoff_manifesto_' + SEASON + '.json';
  var SCHED_URL = '/data/nfl_schedule_' + SEASON + '.json';
  var QUARTERS_URL = '/api/quarter-splits?season=' + SEASON;
  var TRENCHES_URL = '/data/nfl_trenches_' + SEASON + '.json';
  var LIVE_URL = '/api/trenches?teams=';
  var TABS = ['metrics', 'opponents', 'quarters', 'trenches', 'notes'];
  // The postseason notebook, as the Playoff Manifesto files it.
  var NOTE_BOOK = 'playoffs-' + SEASON;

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
  var viewbar = document.getElementById('pm-viewbar');
  var infoBtn = document.getElementById('pm-info');
  var infoModal = document.getElementById('pm-info-modal');
  var infoBody = document.getElementById('pm-info-body');
  var infoTitle = document.getElementById('pm-info-title');
  var TAB_NAMES = { metrics: 'Metrics', opponents: 'Opponents', quarters: 'Quarter Splits', trenches: 'Trenches', notes: 'Notes' };

  /* `game` is the matchup on screen: one game's key ("NE-DEN"), or '' for
   * none, which shows the round's matchup picker instead. */
  /* `games` is the chart's sample: 'all' of a team's games, or only those
   * against a 'playoff' team (the default; ?games=all for the rest). */
  /* `tside` is whose offense the Trenches tab puts on the field. */
  var state = { round: 'wc', game: '', tab: 'metrics', games: 'playoff', qview: 'net', tside: 'away' };
  var quarters = null;      // /api/quarter-splits for the season, once fetched
  var quartersErr = false;
  var quartersLoading = false;
  var trenches = null;       // data/nfl_trenches_<season>.json, once fetched
  var trenchesErr = false;
  var trenchesLoading = false;
  var live = {};            // abbr -> this hour's injury report rows (/api/trenches)
  var liveTried = {};       // game key -> true once asked
  var notesLoading = false;  // the note store, fetched the first time Notes opens
  var notesTried = false;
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
    rows.push(sec('Key Metrics'));
    row('TO +/-', 'Turnover margin (takeaways–giveaways)', function (a) {
      var r = teams[a].raw || {};
      return '<td' + heat(teams[a].toRank, 32) + '><b class="' + tone(r.turnovers).trim() + '">' +
        signed(r.turnovers, 0) + '</b> <span class="pm-dim">(' + r.takeaways + '–' + r.giveaways + ')</span></td>';
    });
    row('Sacks +/-', 'Sack margin (sacks made–sacks allowed)', function (a) {
      var r = teams[a].raw || {};
      if (r.sackDiff == null) return '<td>—</td>';
      return '<td' + heat(teams[a].sackRank, 32) + '><b class="' + tone(r.sackDiff).trim() + '">' +
        signed(r.sackDiff, 0) + '</b> <span class="pm-dim">(' + r.sacks + '–' + r.sacksAllowed + ')</span></td>';
    });
    row('RZ %', 'Red-zone efficiency: touchdowns per trip inside the 20 (offense)', function (a) {
      return rzCell(teams[a].eff && teams[a].eff.off);
    });
    row('RZ % D', 'Red-zone touchdowns allowed per opponent trip inside the 20 (defense)', function (a) {
      return rzCell(teams[a].eff && teams[a].eff.def);
    });
    return rows.join('');
  }

  /* One side's red-zone line: TD %, tinted by its league rank, with the
   * touchdowns and trips behind it. */
  function rzCell(side) {
    var z = side && side.redZone;
    if (!z || z.pct == null) return '<td>—</td>';
    return '<td' + heat(z.rank, 32) + '>' + fmt(z.pct) + '% <span class="pm-dim">(' +
      z.conv + '/' + z.att + ')</span></td>';
  }

  /* ---------- Metrics: the team-total chart ----------
   * Each side's projected team total, built in the open: the offense's
   * points scored this season and the other defense's points allowed. Every
   * row answers the same three questions, in the same marks and columns:
   *   expected value -- the average (| tick) and the median (◆);
   *   volatility     -- the band spanning 8 in 10 games, and the SD column;
   *   the games      -- one dot each.
   * The projected row is the mean of its two input rows (each statistic
   * averaged), plus or minus half the home field. The implied spread and
   * game total above the chart come off the two projected rows, by median
   * and by average. */

  function quantile(sorted, p) {
    if (!sorted.length) return null;
    var i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }

  function spreadOf(xs) {
    var s = xs.slice().sort(function (a, b) { return a - b; });
    var n = xs.length, avg = null, sd = null;
    if (n) {
      avg = xs.reduce(function (a, b) { return a + b; }, 0) / n;
      if (n > 1) {
        sd = Math.sqrt(xs.reduce(function (a, b) { return a + (b - avg) * (b - avg); }, 0) / (n - 1));
      }
    }
    return { xs: xs, n: n, lo: quantile(s, 0.1), med: quantile(s, 0.5), hi: quantile(s, 0.9), avg: avg, sd: sd };
  }

  // A team's games in the chart's sample.
  function sample(a) {
    var list = teams[a].games;
    return state.games === 'playoff' ? list.filter(function (e) { return playoff[e.opp]; }) : list;
  }

  /* `shift` is this side's share of home field: +hfa/2 at home, -hfa/2 away.
   * Every statistic of the projection is the mean of the offense's and the
   * other defense's; SD is not shifted. */
  function sideTotal(off, def, shift) {
    var og = sample(off), dg = sample(def);
    var o = spreadOf(og.map(function (x) { return x.pf; }));
    var d = spreadOf(dg.map(function (x) { return x.pa; }));
    var ok = o.med != null && d.med != null;
    function mix(k, sh) { return ok && o[k] != null && d[k] != null ? (o[k] + d[k]) / 2 + sh : null; }
    return {
      off: off, def: def, o: o, d: d,
      lo: mix('lo', shift), med: mix('med', shift), hi: mix('hi', shift),
      avg: mix('avg', shift), sd: mix('sd', 0),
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
      spread: ok ? home.med - away.med : null,   // the home side's edge, home field included
      total: ok ? home.med + away.med : null,
      spreadAvg: ok ? home.avg - away.avg : null,
      totalAvg: ok ? home.avg + away.avg : null
    };
  }

  function niceMax(x) {
    var steps = [10, 20, 30, 40, 50, 60, 70, 80];
    for (var i = 0; i < steps.length; i++) if (x <= steps[i]) return steps[i];
    return Math.ceil(x / 10) * 10;
  }

  function statTip(label, o) {
    return label + ' · avg ' + fmt(o.avg) + ', median ' + fmt(o.med) + ', SD ' + fmt(o.sd) +
      ' · 8 in 10 games ' + fmt(o.lo) + '–' + fmt(o.hi) + (o.n != null ? ' (' + o.n + ' games)' : '');
  }

  /* One row: a caption across the top (the projected row adds its TT), then the
   * 8-in-10 band, the games, the average tick and the median diamond on one
   * line. `cls` is the team's series class; a projected row has no games and
   * a solid band. */
  function chartRow(o) {
    var s = '';
    var y = o.top + 27;
    if (o.band) s += '<rect class="pm-c-band" x="0" y="' + o.top + '" width="' + o.width + '" height="' + o.h + '"/>';
    s += '<text class="pm-c-cap' + (o.proj ? ' is-proj' : '') + '" x="6" y="' + (o.top + (o.proj ? 15 : 13)) + '">' + esc(o.label) + '</text>';
    // The projected team total (its median, which the spread and total use).
    if (o.proj && o.med != null) {
      s += '<text class="pm-c-tt" x="' + (o.width - 6) + '" y="' + (o.top + 15) + '" text-anchor="end">' +
        '<tspan class="pm-c-tt-k">TT </tspan>' + fmt(o.med) + '</text>';
    }
    var tip = '<title>' + esc(statTip(o.label, o)) + '</title>';
    if (o.med != null) {
      var x1 = o.x(o.lo), x2 = o.x(o.hi);
      s += '<rect class="pm-c-box ' + o.cls + (o.proj ? ' is-proj' : '') + '" x="' + x1.toFixed(1) + '" y="' + (y - 7) +
        '" width="' + Math.max(2, x2 - x1).toFixed(1) + '" height="14" rx="4">' + tip + '</rect>';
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
    // The average: a tick through the band, ringed in the surface.
    if (o.avg != null) {
      var ax = o.x(o.avg).toFixed(1), th = o.proj ? 11 : 10;
      s += '<line class="pm-c-mean-ring" x1="' + ax + '" x2="' + ax + '" y1="' + (y - th) + '" y2="' + (y + th) + '"/>' +
        '<line class="pm-c-mean" x1="' + ax + '" x2="' + ax + '" y1="' + (y - th) + '" y2="' + (y + th) + '">' +
        '<title>' + esc(o.label + ' · average ' + fmt(o.avg)) + '</title></line>';
    }
    if (o.med != null) {
      var mx = o.x(o.med), r = o.proj ? 6.5 : 5;
      s += '<path class="pm-c-diamond' + (o.proj ? ' is-proj' : '') + '" d="M' + mx + ',' + (y - r) + 'L' + (mx + r) + ',' + y +
        'L' + mx + ',' + (y + r) + 'L' + (mx - r) + ',' + y + 'Z"><title>' + esc(o.label + ' · median ' + fmt(o.med)) + '</title></path>';
    }
    return s;
  }

  function gameDots(list, side, who) {
    // Rings mark playoff opponents only when the sample has other games.
    var mixed = state.games !== 'playoff';
    return list.map(function (e) {
      var v = side === 'pf' ? e.pf : e.pa;
      return {
        v: v, po: mixed && !!playoff[e.opp],
        tip: who + ' · Wk ' + e.week + ' ' + (e.home ? 'vs ' : '@ ') + e.opp + ': ' + v +
          (side === 'pf' ? ' scored' : ' allowed') + ' (' + e.result + ' ' + e.pf + '-' + e.pa + ')'
      };
    });
  }

  function chartSvg(g, width) {
    var P = projection(g);
    var xmax = chartMax;
    var headH = 4, rowH = 42;
    var pad = { l: 12, r: 14, t: headH, b: 24 };
    var pw = width - pad.l - pad.r;
    var x = function (v) { return pad.l + Math.max(0, Math.min(xmax, v)) / xmax * pw; };
    var sides = [
      { t: P.away, cls: 'is-away', ocls: 'is-home' },
      { t: P.home, cls: 'is-home', ocls: 'is-away' }
    ];
    var hgt = pad.t + sides.length * 3 * rowH + pad.b;
    var s = '<svg class="pm-c-svg" width="' + width + '" height="' + hgt + '" viewBox="0 0 ' + width + ' ' + hgt +
      '" role="img" aria-label="' + esc('Projected team totals: ' +
        g.away + ' average ' + fmt(P.away.avg) + ', median ' + fmt(P.away.med) + ', SD ' + fmt(P.away.sd) + '; ' +
        g.home + ' average ' + fmt(P.home.avg) + ', median ' + fmt(P.home.med) + ', SD ' + fmt(P.home.sd)) + '">';
    // Gridlines every 10 behind everything.
    var y0 = hgt - pad.b;
    for (var gx = 10; gx < xmax; gx += 10) {
      s += '<line class="pm-c-grid" x1="' + x(gx) + '" x2="' + x(gx) + '" y1="' + pad.t + '" y2="' + y0 + '"/>';
    }
    sides.forEach(function (sd, i) {
      var t = sd.t, top = pad.t + i * 3 * rowH;
      var band = i % 2 === 1;
      if (i) s += '<line class="pm-c-rule" x1="0" x2="' + width + '" y1="' + top + '" y2="' + top + '"/>';
      s += chartRow(Object.assign({ top: top, h: rowH, width: width, x: x, band: band, cls: sd.cls,
        label: t.off + ' OFF', dots: gameDots(t.games.off, 'pf', t.off) }, statsOf(t.o)));
      s += chartRow(Object.assign({ top: top + rowH, h: rowH, width: width, x: x, band: band, cls: sd.ocls,
        label: t.def + ' DEF', dots: gameDots(t.games.def, 'pa', t.def) }, statsOf(t.d)));
      s += '<line class="pm-c-sum" x1="' + pad.l + '" x2="' + (width - pad.r) + '" y1="' + (top + 2 * rowH) + '" y2="' + (top + 2 * rowH) + '"/>';
      s += chartRow(Object.assign({ top: top + 2 * rowH, h: rowH, width: width, x: x, band: band, cls: sd.cls, proj: true,
        label: t.off + ' projected' }, statsOf(t)));
    });
    s += '<line class="pm-c-axis" x1="' + pad.l + '" x2="' + (width - pad.r) + '" y1="' + y0 + '" y2="' + y0 + '"/>';
    for (var tx = 0; tx <= xmax; tx += 10) {
      s += '<text class="pm-c-tick" x="' + x(tx) + '" y="' + (y0 + 15) + '" text-anchor="' +
        (tx === 0 ? 'start' : tx === xmax ? 'end' : 'middle') + '">' + tx + (tx === xmax ? ' pts' : '') + '</text>';
    }
    return s + '</svg>';
  }

  function statsOf(o) {
    return { lo: o.lo, med: o.med, hi: o.hi, avg: o.avg, sd: o.sd, n: o.n };
  }

  /* The marks' key, under the chart. */
  function markKey() {
    return '<div class="pm-c-key" aria-hidden="true">' +
      '<span><svg width="12" height="12" viewBox="0 0 12 12"><path class="pm-c-diamond" d="M6,1L11,6L6,11L1,6Z"/></svg>Median</span>' +
      '<span><svg width="6" height="14" viewBox="0 0 6 14"><line class="pm-c-mean" x1="3" x2="3" y1="1" y2="13"/></svg>Average</span>' +
      '<span><i class="pm-c-key-band"></i>8 in 10 games</span>' +
      '<span><i class="pm-c-key-dot"></i>One game</span>' +
      (state.games === 'playoff' ? '' : '<span><i class="pm-c-key-dot is-po"></i>vs playoff team</span>') +
      '<span class="pm-c-key-sd">Wider band = more volatile</span>' +
      '</div>';
  }

  /* A spread from the favorite's side: "DEN −3.5", or PK. */
  function spreadText(edge, away, home) {
    if (edge == null) return '—';
    if (Math.abs(edge) < 0.05) return 'PK';
    return (edge > 0 ? home : away) + ' −' + fmt(Math.abs(edge));
  }

  function impliedHtml(g) {
    var P = projection(g);
    function item(k, v, sub, cls) {
      return '<div class="pm-imp' + (cls ? ' ' + cls : '') + '"><span class="pm-k">' + k + '</span><b>' + v + '</b>' +
        (sub ? '<span class="pm-imp-sub">' + sub + '</span>' : '') + '</div>';
    }
    if (P.spread == null) {
      var none = [g.away, g.home].filter(function (a) { return !sample(a).length; });
      return '<section class="pm-block pm-implied" aria-label="Implied line"><p class="pm-imp-none">' +
        esc(none.join(' and ')) + (none.length > 1 ? ' have' : ' has') + ' no games against playoff teams.</p></section>';
    }
    var out = item('Spread · median', spreadText(P.spread, g.away, g.home),
        'avg ' + spreadText(P.spreadAvg, g.away, g.home), 'is-key') +
      item('Total · median', fmt(P.total), 'avg ' + fmt(P.totalAvg), 'is-key');
    // The market's numbers, once a game has them: `g.vegas` holds spread
    // (home side's edge, positive when home is favored) and total. Nothing
    // fills it until a source for playoff lines is wired in.
    var V = g.vegas;
    if (V && V.spread != null) {
      out += item('Vegas', spreadText(V.spread, g.away, g.home) + ' · ' + fmt(V.total));
    }
    return '<section class="pm-block pm-implied" aria-label="Implied line">' + out + '</section>';
  }

  function chartBlock(g) {
    return '<section class="pm-block pm-chart-block" aria-label="Projected team totals">' +
      '<div class="pm-chart-head"><span class="pm-sec"><span class="pm-sec-title">Team Totals</span> · ' +
      (g.neutral ? 'neutral site' : '±' + (HFA / 2) + ' home field') + '</span>' +
      '<span class="pm-key"><i class="pm-sw is-away"></i>' + g.away + '<i class="pm-sw is-home"></i>' + g.home + '</span></div>' +
      '<div class="pm-chart" data-game="' + gameKey(g) + '"></div>' +
      markKey() +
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

  var QVIEWS = ['net', 'od', 'do'];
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
        ? [{ a: g.away, side: 'pf', word: 'offense', dir: 1 }, { a: g.home, side: 'pa', word: 'defense', dir: 1 }]
        : v === 'do'
          ? [{ a: g.away, side: 'pa', word: 'defense', dir: -1 }, { a: g.home, side: 'pf', word: 'offense', dir: -1 }]
          : [{ a: g.away, side: 'net', word: 'net', dir: 1 }, { a: g.home, side: 'net', word: 'net', dir: 1 }];
      body = '';
      sides.forEach(function (s) {
        s.agg = qAgg(games[s.a], s.side);
        body += qGroup(s.a, s.word);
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

  /* ---------- Trenches ----------
   * One offensive line against the other side's front seven, drawn as the
   * snap sees it from behind the offense: the line at the bottom, the front
   * across the ball. The defense faces the camera, so its right side (RDE,
   * RILB) is on the viewer's left, over the left tackle. The toggle swaps
   * which offense is on the field.
   *
   * The structure (slots, depth, 3-4 or 4-3) is the newest depth chart; snap
   * counts say who has actually been starting, which is how a starter the
   * chart has already demoted -- an IR placement -- still shows up as lost.
   * Statuses are balldontlie's report, live through /api/trenches when it
   * answers, then Sleeper's (its "Coach's Decision" scratches are not
   * injuries). A slot whose listed starter is out shows the next healthy man,
   * with a note on whom he replaces. Built by scripts/build_trenches.py. */

  var SEASON_END = (SEASON + 1) + '-02-14';   // the Super Bowl, near enough
  // Each slot's place on the field: x as a % of the width (the offense's
  // left at 0), row 0 the second level, 1 the defensive line, 2 the OL.
  var FIELD = {
    '3-4': { WLB: [9, 1], RDE: [29.5, 1], NT: [50, 1], LDE: [70.5, 1], SLB: [91, 1], RILB: [35, 0], LILB: [65, 0] },
    '4-3': { RDE: [13, 1], RDT: [37.5, 1], LDT: [62.5, 1], LDE: [87, 1], WLB: [20, 0], MLB: [50, 0], SLB: [80, 0] },
    OL: { LT: [9, 2], LG: [29.5, 2], C: [50, 2], RG: [70.5, 2], RT: [91, 2] }
  };
  var SLOT_NAMES = {
    LT: 'Left tackle', LG: 'Left guard', C: 'Center', RG: 'Right guard', RT: 'Right tackle',
    LDE: 'Left end', RDE: 'Right end', NT: 'Nose tackle', LDT: 'Left tackle', RDT: 'Right tackle',
    WLB: 'Weak-side LB', SLB: 'Strong-side LB', MLB: 'Middle LB', LILB: 'Inside LB', RILB: 'Inside LB'
  };

  function nameKey(n) {
    return String(n || '').toLowerCase().replace(/-/g, ' ').replace(/[^a-z0-9 ]/g, '')
      .split(/\s+/).filter(function (w) { return w && !/^(jr|sr|ii|iii|iv|v)$/.test(w); }).join(' ');
  }

  function looseKey(n) {
    var w = nameKey(n).split(' ');
    return w.length > 1 ? w[0][0] + ' ' + w[w.length - 1] : w[0];
  }

  /* This hour's report for one team, by name, or null until it lands. */
  function liveFor(a) {
    var rows = live[a];
    if (!rows) return null;
    if (!rows._idx) {
      var idx = {}, lc = {};
      rows.forEach(function (r) { lc[looseKey(r.name)] = (lc[looseKey(r.name)] || 0) + 1; });
      rows.forEach(function (r) {
        idx[nameKey(r.name)] = r;
        if (lc[looseKey(r.name)] === 1) idx['~' + looseKey(r.name)] = r;
      });
      rows._idx = idx;
    }
    return rows._idx;
  }

  /* -> null, or { cls: 'out'|'doubt'|'q', tag, label, detail, season } */
  function injOf(p, a) {
    var inj = p.inj || {};
    var L = liveFor(a);
    var b = L ? (L[nameKey(p.name)] || L['~' + looseKey(p.name)] || null) : inj.bdl;
    var s = inj.sleeper;
    if (s && /coach/i.test((s.part || '') + ' ' + (s.note || ''))) s = null;
    var status = b ? b.status : s ? s.status : null;
    if (!status) return null;
    var st = String(status);
    var cls = /^(ir|out|pup|nfi|susp|cov)/i.test(st) ? 'out' : /^doub/i.test(st) ? 'doubt' : /^ques/i.test(st) ? 'q' : null;
    if (!cls) return null;
    var part = (s && s.part) || ((b && b.comment || '').match(/\(([a-z ,\/-]+)\)/i) || [])[1] || '';
    part = part ? part.charAt(0).toUpperCase() + part.slice(1) : '';
    var season = /^ir$/i.test(st) && s && s.ret && s.ret >= SEASON_END;
    var tag = cls === 'q' ? 'Q' : cls === 'doubt' ? 'D' : /^ir/i.test(st) ? 'IR' : /^pup/i.test(st) ? 'PUP' : 'OUT';
    var label = st.replace(/-R$/, '') + (/-R$/.test(st) ? ' · designated to return' : '') +
      (part ? ' · ' + part : '') + (season ? ' · out for the season' : '');
    var detail = (b && b.comment && !/^[a-z ]+$/.test(b.comment) ? b.comment : '') +
      (b && b.date ? ' (' + b.date + ')' : '') + (s && s.ret && !season ? ' Expected back ~' + s.ret + '.' : '');
    return { cls: cls, tag: tag, label: label, detail: detail.trim(), season: season };
  }

  function lastName(n) {
    var w = String(n || '').split(' ').filter(function (x) { return !/^(jr\.?|sr\.?|ii|iii|iv|v)$/i.test(x); });
    return w.length > 1 ? w.slice(1).join(' ') : n;
  }

  function sackText(x) {
    return x == null ? '0' : (x % 1 ? x.toFixed(1) : String(x));
  }

  /* The chip's second line: the front's pass rush, the line's availability.
   * The part after the dot drops on a phone. */
  function chipLine(p) {
    var sn = p.snaps, st = p.stats || {};
    var main, more;
    if (p.unit === 'def') {
      main = sackText(st.sacks) + ' sk';
      more = (st.hits || 0) + ' hit' + (st.hits === 1 ? '' : 's');
    } else if (sn && sn.gp) {
      main = sn.starts + ' GS';
      more = sn.pct + '%';
    } else {
      return esc('no snaps');
    }
    return esc(main) + '<span class="pm-tr-more"> · ' + esc(more) + '</span>';
  }

  function playerTip(p, slot, inj, replaced, T) {
    var sn = p.snaps, st = p.stats || {};
    var out = [(p.num != null ? '#' + p.num + ' ' : '') + p.name + ' · ' + (SLOT_NAMES[slot] || slot) + ' (' + slot + ')'];
    if (inj) out.push(inj.label + (inj.detail ? ' — ' + inj.detail : ''));
    if (replaced) out.push('Filling in for ' + replaced.p.name + ' (' + replaced.inj.label + ')');
    if (sn && sn.gp) {
      out.push(sn.starts + ' starts, ' + sn.gp + ' of ' + sn.teamGames + ' games, ' + sn.pct + '% of snaps when active');
      out.push('Last ' + sn.recent.length + ' games: ' + sn.recent.map(function (x) { return x == null ? '—' : x + '%'; }).join(' / '));
    } else {
      out.push('No ' + (p.unit === 'def' ? 'defensive' : 'offensive') + ' snaps this season');
    }
    if (p.unit === 'def') out.push(sackText(st.sacks) + ' sacks, ' + (st.hits || 0) + ' QB hits (not sacks), ' + sackText(st.tfl) + ' TFL');
    else out.push((st.pen || 0) + ' accepted penalties');
    return out.join('\n');
  }

  /* One slot: the listed starter, or the first healthy man behind him. */
  function slotPick(T, a, s) {
    var ids = s.depth || [];
    var first = ids[0] && T.players[ids[0]];
    if (!first) return null;
    var fi = injOf(first, a);
    if (!fi || fi.cls !== 'out') return { p: first, inj: fi, slot: s.slot };
    for (var i = 1; i < ids.length; i++) {
      var p = T.players[ids[i]], pi = p && injOf(p, a);
      if (p && (!pi || pi.cls !== 'out')) {
        return { p: p, inj: pi, slot: s.slot, replaced: { p: first, inj: fi } };
      }
    }
    return { p: first, inj: fi, slot: s.slot };
  }

  function chip(pick, x, row, a, T) {
    var p = pick.p, inj = pick.inj;
    var bg = teamColor('nfl', a);
    var cls = 'pm-tr-chip is-row' + row + (inj ? ' is-' + inj.cls : '') + (pick.replaced ? ' is-fill' : '');
    return '<div class="' + cls + '" style="left:' + x + '%' + (bg ? ';--team:' + bg : '') + '" tabindex="0" title="' +
      esc(playerTip(p, pick.slot, inj, pick.replaced, T)) + '">' +
      '<span class="pm-tr-slot">' + esc(pick.slot) + '</span>' +
      '<span class="pm-tr-num">' + (p.num != null ? esc(p.num) : '') + '</span>' +
      '<span class="pm-tr-name">' + esc(lastName(p.name)) + '</span>' +
      '<span class="pm-tr-line">' + chipLine(p) + '</span>' +
      (inj ? '<span class="pm-tr-badge">' + inj.tag + '</span>' : '') +
      (pick.replaced ? '<span class="pm-tr-for">for ' + esc(lastName(pick.replaced.p.name)) + '</span>' : '') +
      '</div>';
  }

  /* The field: the front over the ball, the line under it. */
  function fieldHtml(off, def, O, D) {
    var front = D.front && FIELD[D.front] ? D.front : '3-4';
    var chips = '';
    D.slots.def.forEach(function (s) {
      var pos = FIELD[front][s.slot], pick = pos && slotPick(D, def, s);
      if (pick) chips += chip(pick, pos[0], pos[1], def, D);
    });
    O.slots.off.forEach(function (s) {
      var pos = FIELD.OL[s.slot], pick = pos && slotPick(O, off, s);
      if (pick) chips += chip(pick, pos[0], pos[1], off, O);
    });
    function side(a, word) {
      return '<span class="pm-tr-side">' + logo(a, 18, 'pm-tr-logo') + '<b>' + esc(a) + '</b> ' + word + '</span>';
    }
    return '<div class="pm-tr-field" role="img" aria-label="' + esc(def + ' ' + front + ' front against the ' + off + ' offensive line') + '">' +
      '<div class="pm-tr-label is-top">' + side(def, 'defense · ' + front) + '</div>' +
      '<div class="pm-tr-los" aria-hidden="true"></div><div class="pm-tr-ball" aria-hidden="true"></div>' +
      chips +
      '<div class="pm-tr-qb" aria-hidden="true">QB</div>' +
      '<div class="pm-tr-label is-bottom">' + side(off, 'offensive line') + '</div>' +
      '</div>';
  }

  /* Regulars (3+ starts) now out, and the listed starters on the report. */
  function reportHtml(a, T, unit) {
    var seen = {}, lost = [], hurt = [];
    T.slots[unit].forEach(function (s) {
      var id = s.depth && s.depth[0], p = id && T.players[id];
      if (!p) return;
      seen[id] = true;
      var inj = injOf(p, a);
      if (inj) (inj.cls === 'out' ? lost : hurt).push({ p: p, inj: inj, slot: s.slot });
    });
    (T.regulars[unit] || []).forEach(function (id) {
      if (seen[id]) return;
      var p = T.players[id], inj = p && injOf(p, a);
      if (inj && inj.cls === 'out') lost.push({ p: p, inj: inj, slot: p.pos });
    });
    lost.sort(function (x, y) { return ((y.p.snaps || {}).starts || 0) - ((x.p.snaps || {}).starts || 0); });
    function item(r) {
      var sn = r.p.snaps, st = r.p.stats || {};
      var bits = [];
      if (sn && sn.gp) bits.push(sn.starts + ' starts · ' + sn.pct + '% snaps');
      if (unit === 'def' && (st.sacks || st.hits)) bits.push(sackText(st.sacks) + ' sack' + (st.sacks === 1 ? '' : 's') + ' · ' + (st.hits || 0) + ' hit' + (st.hits === 1 ? '' : 's'));
      if (sn && sn.lastGame === 0 && r.inj.cls === 'out') {
        var missed = 0;
        for (var i = sn.recent.length - 1; i >= 0 && sn.recent[i] == null; i--) missed++;
        if (missed) bits.push('missed last ' + (missed === sn.recent.length ? missed + '+' : missed));
      }
      return '<li class="pm-tr-rep is-' + r.inj.cls + '" title="' + esc(r.inj.detail || r.inj.label) + '">' +
        '<span class="pm-tr-badge">' + r.inj.tag + '</span>' +
        '<span class="pm-tr-rep-who"><b>' + esc(r.p.name) + '</b> <span class="pm-dim">' + esc(r.slot || '') + '</span></span>' +
        '<span class="pm-tr-rep-st">' + esc(r.inj.label) + '</span>' +
        (bits.length ? '<span class="pm-tr-rep-sn">' + esc(bits.join(' · ')) + '</span>' : '') +
        '</li>';
    }
    var word = unit === 'def' ? 'front seven' : 'offensive line';
    return '<div class="pm-tr-report">' +
      '<div class="pm-tr-rep-head">' + logo(a, 16, 'pm-tr-logo') + '<b>' + esc(a) + '</b> ' + word + '</div>' +
      (lost.length || hurt.length
        ? '<ul>' + lost.map(item).join('') + hurt.map(item).join('') + '</ul>'
        : '<p class="pm-note-none">No starters on the injury report.</p>') +
      '</div>';
  }

  /* League pressure rate, for the projected line. */
  function leaguePress() {
    var db = 0, pr = 0;
    Object.keys(trenches.teams).forEach(function (a) {
      var d = trenches.teams[a].pressure;
      if (d) { db += d.def.season.dropbacks; pr += d.def.season.pressures; }
    });
    return db ? 100 * pr / db : null;
  }

  /* Offense | label | defense, each tinted by its league rank: the offense's
   * 1 is the lowest rate allowed, the defense's the highest. */
  function pressureTable(off, def, O, D) {
    var po = O.pressure, pd = D.pressure;
    if (!po || !pd) return '';
    var rows = [];
    function row(label, title, o, d) {
      rows.push('<tr>' + o + mid(label, title) + d + '</tr>');
    }
    function rate(x, rank) {
      return '<td' + heat(rank, 32, 'pm-big') + '>' + fmt(x) + '% <span class="pm-dim">#' + rank + '</span></td>';
    }
    function count(x, of) {
      return '<td>' + x + (of ? ' <span class="pm-dim">/ ' + of + ' db</span>' : '') + '</td>';
    }
    [['season', 'Season'], ['recent', 'Last ' + (trenches.lastN || 4) + ' games']].forEach(function (span) {
      var o = po.off[span[0]], d = pd.def[span[0]];
      rows.push(sec(span[1] + ' · ' + esc(off) + ' allowed vs ' + esc(def) + ' generated'));
      row('Pressure', 'Dropbacks ending in a sack or a QB hit', rate(o.pressRate, o.pressRateRank), rate(d.pressRate, d.pressRateRank));
      row('Sack %', 'Sacks per dropback', rate(o.sackRate, o.sackRateRank), rate(d.sackRate, d.sackRateRank));
      row('Sacks', 'Sacks, and the dropbacks they came from', count(o.sacks, o.dropbacks), count(d.sacks, d.dropbacks));
      row('QB hits', 'Hits on the quarterback that were not sacks', count(o.hits), count(d.hits));
    });
    // The projection: the two season rates met halfway, as the page's other
    // projections are, against the league's.
    var lg = leaguePress();
    var proj = (po.off.season.pressRate + pd.def.season.pressRate) / 2;
    var projRecent = (po.off.recent.pressRate + pd.def.recent.pressRate) / 2;
    var edge = lg == null ? null : proj - lg;
    var verdict = edge == null ? '' : Math.abs(edge) < 1 ? 'about league average'
      : edge > 0 ? esc(def) + ' front has the edge' : esc(off) + ' line has the edge';
    return '<section class="pm-block pm-tr-proj" aria-label="Projected pressure">' +
      '<div class="pm-imp is-key"><span class="pm-k">Projected pressure</span><b>' + fmt(proj) + '%</b>' +
      '<span class="pm-imp-sub">last ' + (trenches.lastN || 4) + ': ' + fmt(projRecent) + '%</span></div>' +
      '<div class="pm-imp"><span class="pm-k">League avg</span><b>' + fmt(lg) + '%</b>' +
      '<span class="pm-imp-sub">' + verdict + '</span></div>' +
      '</section>' +
      '<section class="pm-block" aria-label="Pressure and sacks">' +
      '<table class="pm-table">' +
      '<colgroup><col><col class="pm-col-label"><col></colgroup>' +
      '<thead><tr>' + teamHead(off) + '<th scope="col" class="pm-mid">' +
      'O vs D</th>' + teamHead(def) + '</tr></thead>' +
      '<tbody>' + rows.join('') + '</tbody></table></section>';
  }

  function trenchesBlock(g) {
    if (!trenches) {
      return '<section class="pm-block"><p class="pm-note-none pm-note-msg">' +
        (trenchesErr ? 'Could not load the trenches data.' : 'Loading the trenches…') + '</p></section>';
    }
    var off = state.tside === 'home' ? g.home : g.away;
    var def = off === g.home ? g.away : g.home;
    var O = trenches.teams[off], D = trenches.teams[def];
    if (!O || !D) {
      return '<section class="pm-block"><p class="pm-note-none pm-note-msg">No depth chart for ' +
        esc(!O ? off : def) + '.</p></section>';
    }
    return '<section class="pm-block pm-tr" aria-label="' + esc(off + ' offensive line against the ' + def + ' front seven') + '">' +
      '<div class="pm-chart-head"><span class="pm-sec"><span class="pm-sec-title">' + esc(off) + ' line vs ' + esc(def) + ' front</span>' +
      ' · ' + esc(D.front || '') + '</span>' +
      '<span class="pm-key">' + (live[off] && live[def] ? 'Injuries live' : 'Injuries as of build') + '</span></div>' +
      fieldHtml(off, def, O, D) +
      '<div class="pm-tr-reports">' + reportHtml(def, D, 'def') + reportHtml(off, O, 'off') + '</div>' +
      '</section>' +
      pressureTable(off, def, O, D);
  }

  /* ---------- Notes ----------
   * The game page's notes card, with a third section: the matchup's own
   * notes ahead of each side's. A team's are its notes filed against this
   * round, the same pair (team, week) the game page and the Manifesto read,
   * so a note filed here shows there too. A game's are filed with no team
   * and the matchup's key ('NE-DEN'), and appear nowhere else. */

  function notesReady() {
    return typeof bunNotesLoaded === 'function' && bunNotesLoaded();
  }

  function canAddNotes() {
    return notesReady() && typeof canAddNote === 'function' && canAddNote();
  }

  function noteSection(head, list, add) {
    return '<div class="pm-note-sec">' +
      '<div class="pm-note-head">' + head + '</div>' +
      (list.length
        ? '<ul class="tc-notes">' + list.map(bunNoteBullet).join('') + '</ul>'
        : '<p class="pm-note-none">Nothing filed.</p>') +
      (canAddNotes() ? '<button type="button" class="tc-note-add" ' + add + '>+ Add note</button>' : '') +
      '</div>';
  }

  function notesBlock(g) {
    var wk = state.round;
    if (notesLoading) {
      return '<section class="pm-block pm-notes"><p class="pm-note-none pm-note-msg">Loading notes…</p></section>';
    }
    if (!notesReady()) {
      return '<section class="pm-block pm-notes"><p class="pm-note-none pm-note-msg">' +
        'The note store could not be reached.</p></section>';
    }
    var key = gameKey(g);
    function team(a) {
      var list = bunNotesFor(a).filter(function (n) { return String(n.week) === wk; });
      var t = teams[a];
      return noteSection(logo(a, 20, 'pm-note-logo') + '<span>' + esc(t ? t.team : a) + '</span>', list,
        'data-note-add="' + esc(a) + '" data-note-week="' + esc(wk) + '"');
    }
    return '<section class="pm-block pm-notes" aria-label="Notes">' +
      '<div class="pm-chart-head"><span class="pm-sec">Notes · ' + esc(roundLabel(wk)) + '</span></div>' +
      noteSection('<span>Game</span><span class="pm-note-sub">' + esc(matchupText(g)) + '</span>',
        bunNotesForGame(key),
        'data-note-add="" data-note-week="' + esc(wk) + '" data-note-game="' + esc(key) + '"') +
      '<div class="pm-note-teams">' + team(g.away) + team(g.home) + '</div>' +
      '</section>';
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
      : state.tab === 'metrics' ? metricRows(g)
      : '';
    var after = state.tab === 'metrics' ? impliedHtml(g) + chartBlock(g)
      : state.tab === 'opponents' ? logTable(g)
      : state.tab === 'notes' ? notesBlock(g)
      : state.tab === 'trenches' ? trenchesBlock(g)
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

  /* The trenches build, the first time the tab opens; then this hour's
   * injury report for the game's two teams, once per game. A failed report
   * leaves the build's copy in place. */
  function loadTrenches(g) {
    if (!trenches && !trenchesLoading) {
      trenchesLoading = true;
      trenchesErr = false;
      getJson(TRENCHES_URL).then(function (d) {
        trenches = d && d.teams ? d : null;
        trenchesErr = !trenches;
      }).catch(function () {
        trenchesErr = true;
      }).then(function () {
        trenchesLoading = false;
        if (state.tab === 'trenches') render();
      });
    }
    var key = gameKey(g);
    if (liveTried[key]) return;
    liveTried[key] = true;
    getJson(LIVE_URL + encodeURIComponent(g.away + ',' + g.home)).then(function (d) {
      Object.keys((d && d.teams) || {}).forEach(function (a) { live[a] = d.teams[a]; });
      if (state.tab === 'trenches') render();
    }).catch(function () { /* the build's report stands */ });
  }

  /* The note store, the first time the Notes tab opens. The dialog is wired
   * once it lands, for a reader who can write. */
  function loadNotes() {
    if (notesTried) return;
    notesTried = true;
    notesLoading = true;
    bunNotesConfigure({ book: NOTE_BOOK });
    bunNotesLoad().then(function () {
      notesLoading = false;
      if (canAddNotes()) {
        initBunNotes({
          teams: Object.keys(teams).map(function (a) { return { abbr: a, name: teams[a].team }; }),
          onSaved: render
        });
      }
      if (state.tab === 'notes') render();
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
    viewbar.hidden = !pick;
    document.getElementById('pm-games').hidden = !pick || state.tab !== 'metrics';
    document.getElementById('pm-qview').hidden = !pick || state.tab !== 'quarters';
    var tside = document.getElementById('pm-tside');
    tside.hidden = !pick || state.tab !== 'trenches';
    if (pick) {
      var tb = tside.querySelectorAll('button');
      tb[0].textContent = pick.g.away + ' O vs ' + pick.g.home + ' D';
      tb[1].textContent = pick.g.home + ' O vs ' + pick.g.away + ' D';
      tb[0].title = pick.g.away + ' offensive line against the ' + pick.g.home + ' front seven';
      tb[1].title = pick.g.home + ' offensive line against the ' + pick.g.away + ' front seven';
    }
    drawn = {};
    if (!pick) {
      board.innerHTML = banner + pickerHtml(list);
      return;
    }
    if (state.tab === 'quarters') loadQuarters();
    if (state.tab === 'notes') loadNotes();
    if (state.tab === 'trenches') loadTrenches(pick.g);
    drawn[gameKey(pick.g)] = pick.g;
    var top = 30;
    [pick.g.away, pick.g.home].forEach(function (a) {
      sample(a).forEach(function (e) { top = Math.max(top, e.pf, e.pa); });
    });
    chartMax = niceMax(top + 1);
    board.innerHTML = banner +
      '<div class="pm-grid">' + card(pick, r) + '</div>';
    syncInfo();
    drawCharts();
  }

  /* The tab's key, in the info modal rather than under the cards. Refilled
   * on every render, so an open modal follows the toggles and the Quarter
   * Splits load. */
  function syncInfo() {
    var t = pageNote();
    infoTitle.textContent = TAB_NAMES[state.tab];
    infoBody.innerHTML = t ? '<p class="pm-note">' + t + '</p>' : '<p class="pm-note">Loading…</p>';
  }

  function pageNote() {
    var t = '';
    if (state.tab === 'metrics') {
      t = (state.games === 'playoff'
        ? 'Only games against the current 1-7 seeds feed the chart, its team totals, spread and total. '
        : '') +
        'Each row shows expected value two ways, the average (|) and the median (◆), and volatility as the band, ' +
        'which spans the middle 8 in 10 games: the wider it is, the less a team\'s output can be counted on. ' +
        'Hover a band for its exact numbers. ' +
        'A median well off the average means a few blowouts are pulling the average. ' +
        (state.games === 'playoff' ? '' : 'Ringed dots are games against playoff teams. ') +
        'A projected row averages each number of its offense\'s row and the other defense\'s, ±' + (HFA / 2) +
        ' for home field (none in the Super Bowl); its TT is the projected median. The spread and total come off the two projected rows, by median and by average.';
    } else if (state.tab === 'notes') {
      t = 'Game notes are about this matchup alone. A team\'s are its notes filed against the ' +
        roundLabel(state.round) + ' round, the same ones the game page and the Playoff Manifesto show. ' +
        'Signed in, add one under any section; the pencil on your own note edits it.';
    } else if (state.tab === 'trenches') {
      t = 'The field is drawn from behind the offense: its line at the bottom, the defense\'s base front (' +
        '3-4 or 4-3) across the ball, so the defense\'s right end lines up over the left tackle. ' +
        'Slots and depth are the newest ESPN depth chart (nflverse). A starter who is out is replaced by the next ' +
        'healthy man at his slot, marked "for" whom he replaces. Badges: Q questionable, D doubtful, OUT, IR, PUP; ' +
        'hover or focus a player for the injury news, his snaps over the last four games and his numbers. ' +
        'Statuses are balldontlie\'s injury report (live), then Sleeper\'s. ' +
        'Lost starters are linemen and front-seven players with ' + ((trenches && trenches.regularStarts) || 3) +
        '+ starts (half the unit\'s snaps or more, off PFR snap counts) who are now out, even if the depth chart has dropped them. ' +
        'Front-seven chips show sacks and QB hits that were not sacks; line chips show starts and snap share when active. ' +
        'Pressure is a dropback ending in a sack or a QB hit, the Playoff Manifesto\'s definition, off nflverse play-by-play; ' +
        'ranks are 1-32, the offense\'s 1 the fewest allowed. Projected pressure meets the offense\'s rate allowed ' +
        'and the defense\'s rate generated halfway.' +
        (trenches && trenches.builtAt ? ' Built ' + trenches.builtAt.slice(0, 10) + '.' : '');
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
    return t;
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
    btn.title = on ? 'Switch to games vs all teams' : 'Switch to games vs playoff teams';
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
    if (state.games !== 'playoff') q.set('games', state.games);
    if (state.qview !== 'net') q.set('qview', state.qview);
    if (state.tside !== 'away') q.set('side', state.tside);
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
    if (q.get('games') === 'all') state.games = 'all';
    var qv = (q.get('qview') || '').toLowerCase();
    if (QVIEWS.indexOf(qv) >= 0) state.qview = qv;
    if (q.get('side') === 'home') state.tside = 'home';
  }

  function wire() {
    document.getElementById('pm-tside').addEventListener('click', function (e) {
      var btn = e.target.closest('button');
      if (!btn || btn.getAttribute('data-tside') === state.tside) return;
      state.tside = btn.getAttribute('data-tside');
      syncSeg('pm-tside', 'data-tside', state.tside);
      render();
      writeUrl();
    });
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
    infoBtn.addEventListener('click', function () {
      if (!infoModal.open) infoModal.showModal();
    });
    // The ×, or a click on the dialog itself (the backdrop), shuts it.
    infoModal.addEventListener('click', function (e) {
      if (e.target === infoModal || e.target.closest('[data-close]')) infoModal.close();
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
  syncSeg('pm-tside', 'data-tside', state.tside);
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
    var sk = rankAll(list, function (t) { return (t.raw && t.raw.sackDiff) || 0; }, true);
    list.forEach(function (t) { t.toRank = to[t.abbr]; t.sackRank = sk[t.abbr]; });

    buildLogs(res[1]);
    render();
    writeUrl();   // drops any ?game= that is not in the round

  }).catch(function () {
    board.innerHTML = '<p class="pm-empty">Could not load the matchups.</p>';
  });
})();
