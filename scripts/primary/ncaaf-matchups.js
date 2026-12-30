/* NCAAF Matchups (/ncaaf/games/playoffs): the CFP bracket and the bowls,
 * side against side.
 *
 * A fork of scripts/primary/playoff-matchups.js, the NFL page. Same template,
 * same tabs, same chart. The NFL file is one IIFE with the league baked in
 * (seeds, conferences, the schedule file, the note store's NFL keys), so a
 * fork keeps that page untouched. A fix to the shared drawing code
 * (chartSvg, chartRow, the quarter table) belongs in both files.
 *
 * Everything comes off one build, data/ncaaf_playoffs_<season>.json
 * (scripts/build_ncaaf_playoffs.py): the postseason games, and for each team
 * in one its rankings, a computed SRS, turnover and sack margins, and every
 * game it played with its quarter line and the passer it faced.
 *
 * Where college football has no equivalent of what the NFL page shows, the
 * spot carries a superscript number, and the note under the board says
 * what is missing and why (FOOTNOTES below). Only the notes the open view
 * uses are listed, numbered in the order they first appear.
 *
 * Rounds: R1 and QF are the real games. SF and NC are projected until the
 * bracket fills: each quarterfinal's winner is its result, or else the SRS
 * favorite, and the semifinals pair the 1 seed's quarterfinal with the 4's
 * and the 2's with the 3's. The current round's picker also lists the
 * upcoming bowls under their own bar.
 */
(function () {
  'use strict';

  var SEASON = 2026;
  var DATA_URL = '/data/ncaaf_playoffs_' + SEASON + '.json';
  var TABS = ['metrics', 'opponents', 'quarters', 'trenches', 'notes'];
  var HFA = 2.5;            // points of home field in a campus game (CFP first round)
  var ROUNDS = [
    { key: 'r1', label: 'First Round' },
    { key: 'qf', label: 'Quarterfinal' },
    { key: 'sf', label: 'Semifinal' },
    { key: 'nc', label: 'National Championship' }
  ];

  /* What the NFL page shows that college football's sources do not, or show
   * differently. fn(key) places the number; footer() lists the notes. */
  var FOOTNOTES = {
    srs: 'SRS, OSRS and DSRS are computed for this page (PFR\'s method: margin plus opponents\' rating, iterated) over FBS-vs-FBS games only. No source publishes an official college SRS, so these are not checked against one.',
    rz: 'Red-zone touchdown rate is not available for college teams from the current source (ESPN reports it as 0 for every team). The NFL page shows it with trips and touchdowns.',
    rzd: 'Red-zone defense is not available for college teams from any source wired in.',
    ranked: 'The NFL page compares against playoff teams (the 1-7 seeds). Here that is the CFP committee\'s final top 25.',
    qb: 'The QB faced is the opposing team\'s passing-yards leader in that game, not necessarily its starter. Blank where the game\'s box score could not be fetched.',
    trenches: 'No college depth chart or injury report source is wired in, so the line-vs-front field, the injury badges and the lost-starters lists are not shown.',
    pressure: 'No college pressure or dropback data is available, so pressure rate is replaced by per-game sacks, tackles for loss and stuffs. Sack rate allowed is sacks over pass attempts plus sacks.',
    vegas: 'No market line for this game from the source yet.',
    optouts: 'Season stats do not reflect bowl opt-outs, transfers or coaching changes since the regular season.',
    notes: 'The note store is keyed to NFL teams and rounds, and some college abbreviations collide with NFL ones (MIA), so notes are not wired for college games yet.',
    stats: 'This team\'s season stats could not be fetched, so its turnover, sack and front numbers are missing.',
    quarters: 'At least one of this team\'s games has no quarter-by-quarter line, so that game is left out of the quarter splits.',
    fcs: 'Games against FCS opponents are left out of the team-total chart and the quarter splits (they are in the season log). The NFL page has no equivalent.',
    bracket: 'Semifinal pairings follow the seed bracket (the 1 seed\'s quarterfinal against the 4\'s, the 2\'s against the 3\'s). Which bowl hosts which semifinal is not in the data yet.',
    hfa: 'College home field is set at ' + HFA + ' points (the NFL page uses 1.5). Every game after the first round is at a neutral site.'
  };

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

  /* `game` is the matchup on screen: an ESPN event id, a projected game's
   * key ('P-UGA-WAKE'), or '' for the picker. `games` is the chart's sample:
   * 'all' FBS games (the default, as few college teams play many ranked ones)
   * or only those against a 'ranked' team. */
  var state = { round: '', game: '', tab: 'metrics', games: 'all', qview: 'net', tside: 'away' };
  var drawn = {};
  var chartMax = 50;
  var menuRound = null;
  var teams = {};           // abbr -> build team, plus derived fields
  var opps = {};            // abbr -> { name, logo } for log opponents not in teams
  var ranked = {};          // abbr -> true for the committee's top 25
  var doc = null;
  var fnUsed = [];          // footnote keys in order of first use, per render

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

  /* The superscript for one missing or different thing. */
  function fn(key) {
    var i = fnUsed.indexOf(key);
    if (i < 0) { fnUsed.push(key); i = fnUsed.length - 1; }
    return '<sup class="nm-fn"><a href="#nm-fn-' + key + '" title="' + esc(FOOTNOTES[key]) + '">' + (i + 1) + '</a></sup>';
  }

  function footer() {
    if (!fnUsed.length) return '';
    return '<section class="nm-footnotes" aria-label="Notes on missing data"><h3>Data notes</h3><ol>' +
      fnUsed.map(function (k) {
        return '<li id="nm-fn-' + k + '">' + esc(FOOTNOTES[k]) + '</li>';
      }).join('') + '</ol></section>';
  }

  function teamOf(a) { return teams[a] || opps[a] || null; }

  function logoSrc(a, px) {
    var t = teamOf(a);
    var l = t && t.logo;
    if (!l) return '';
    if (l.indexOf('{size}') < 0) return 'src="' + esc(l) + '"';
    var one = px <= 64 ? 64 : 128;
    return 'src="' + l.replace('{size}', one) + '"' +
      (one === 64 ? ' srcset="' + l.replace('{size}', 64) + ' 1x, ' + l.replace('{size}', 128) + ' 2x"' : '');
  }

  function logo(abbr, px, cls) {
    var t = teamOf(abbr);
    return '<img class="' + cls + '" ' + logoSrc(abbr, px) + ' alt="' +
      esc(t ? (t.team || t.name) : abbr) + '" loading="lazy">';
  }

  function colorOf(a) { return teams[a] && teams[a].color; }

  function heat(rank, of, cls) {
    var t = rank == null || !of ? 0 : (of + 1 - 2 * rank) / (of - 1);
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
    var have = list.filter(function (t) { return val(t) != null; });
    var sorted = have.sort(function (a, b) { return desc ? val(b) - val(a) : val(a) - val(b); });
    var out = {};
    sorted.forEach(function (t, i) {
      var prev = sorted[i - 1];
      out[t.abbr] = prev && val(prev) === val(t) ? out[prev.abbr] : i + 1;
    });
    return out;
  }

  function lastName(n) {
    var w = String(n || '').split(' ').filter(function (x) { return !/^(jr\.?|sr\.?|ii|iii|iv|v)$/i.test(x); });
    return w.length > 1 ? w.slice(1).join(' ') : n;
  }

  /* ---------- season logs ---------- */

  function buildLogs() {
    Object.keys(teams).forEach(function (a) {
      var t = teams[a];
      t.log = {};
      t.played = [];
      (t.games || []).forEach(function (e) {
        t.log[e.week] = e;
        if (e.result) t.played.push(e);
      });
      // The chart and the quarter splits read FBS games only.
      t.fbsGames = t.played.filter(function (e) { return !e.fcs; });
      var pf = 0, pa = 0;
      t.fbsGames.forEach(function (g) { pf += g.pf; pa += g.pa; });
      t.ppg = t.fbsGames.length ? pf / t.fbsGames.length : null;
      t.papg = t.fbsGames.length ? pa / t.fbsGames.length : null;

      var vs = t.played.filter(function (g) { return ranked[g.opp]; });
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

  function lines(away, home, neutral) {
    var hfa = neutral ? 0 : HFA;
    var a = teams[away], h = teams[home];
    var srs = (h.srs && a.srs) ? h.srs.srs - a.srs.srs + hfa : null;
    var marg = (h.vs.margin != null && a.vs.margin != null) ? h.vs.margin - a.vs.margin + hfa : null;
    var homeTT = (h.ppg + a.papg) / 2 + hfa / 2;
    var awayTT = (a.ppg + h.papg) / 2 - hfa / 2;
    return { srs: srs, margin: marg, homeTT: homeTT, awayTT: awayTT, spread: homeTT - awayTT, total: homeTT + awayTT };
  }

  /* ---------- games and the bracket ---------- */

  function fromData(d) {
    var l = lines(d.away, d.home, d.neutral);
    var winner = d.score
      ? (d.score[0] > d.score[1] ? d.away : d.home)
      : ((l.srs == null ? l.spread : l.srs) >= 0 ? d.home : d.away);
    return {
      key: d.id, away: d.away, home: d.home, neutral: !!d.neutral, round: d.round,
      name: d.name, short: d.short, venue: d.venue, date: d.date, status: d.status, score: d.score,
      vegas: d.vegas || null, lines: l, winner: winner, projected: false
    };
  }

  function projected(away, home, round) {
    var l = lines(away, home, true);
    return {
      key: 'P-' + away + '-' + home, away: away, home: home, neutral: true, round: round,
      name: roundLabel(round), short: roundLabel(round), date: null, status: 'projected', score: null,
      vegas: null, lines: l, winner: (l.srs == null ? l.spread : l.srs) >= 0 ? home : away, projected: true
    };
  }

  function seed(a) { return teams[a] && teams[a].cfpSeed; }

  function better(x, y) { return (seed(x) || 99) <= (seed(y) || 99) ? [x, y] : [y, x]; }

  /* -> { r1: [game], qf: [game], sf: [game], nc: [game], bowls: [game] } */
  function bracket() {
    var out = { r1: [], qf: [], sf: [], nc: [], bowls: [] };
    (doc.games || []).forEach(function (d) {
      if (!d.away || !d.home || !teams[d.away] || !teams[d.home]) return;
      var g = fromData(d);
      if (d.round === 'bowl') out.bowls.push(g); else out[d.round].push(g);
    });
    // The semifinals: real once set, else projected off the quarterfinals,
    // whose host (home) seeds 1-4 fix the bracket.
    if (!out.sf.length && out.qf.length === 4) {
      var byHost = {};
      out.qf.forEach(function (g) { byHost[seed(g.home) || 0] = g; });
      [[1, 4], [2, 3]].forEach(function (p) {
        var a = byHost[p[0]], b = byHost[p[1]];
        if (!a || !b) return;
        var pair = better(a.winner, b.winner);
        out.sf.push(projected(pair[1], pair[0], 'sf'));
      });
    }
    if (!out.nc.length && out.sf.length === 2) {
      var pair = better(out.sf[0].winner, out.sf[1].winner);
      out.nc.push(projected(pair[1], pair[0], 'nc'));
    }
    return out;
  }

  function roundLabel(r) {
    for (var i = 0; i < ROUNDS.length; i++) if (ROUNDS[i].key === r) return ROUNDS[i].label;
    return '';
  }

  /* The first round with a game still to play: the landing round. */
  function currentRound(b) {
    for (var i = 0; i < ROUNDS.length; i++) {
      var list = b[ROUNDS[i].key];
      if (list.some(function (g) { return g.status !== 'final'; })) return ROUNDS[i].key;
    }
    return 'nc';
  }

  /* The round's games: its CFP games, then (in the current round) the
   * upcoming bowls. Each item carries its group for the picker and menu. */
  function roundGames(b, r) {
    var out = b[r].map(function (g) { return { group: 'CFP', g: g }; });
    if (r === currentRound(b)) {
      b.bowls.filter(function (g) { return g.status !== 'final'; })
        .forEach(function (g) { out.push({ group: 'Bowls', g: g }); });
    }
    return out;
  }

  function gameKey(g) { return g.key; }

  function matchupText(g) {
    return g.away + (g.neutral ? ' vs ' : ' at ') + g.home;
  }

  /* Where it is played: the bowl's name, or for a first-round game (on the
   * higher seed's campus, with no bowl) its stadium. */
  function siteName(g) {
    return g.round === 'r1' ? (g.venue || 'Campus site') : g.name;
  }

  function gameTitle(g) {
    var site = siteName(g);
    return g.round === 'bowl' ? (site || 'Bowl') : 'CFP ' + roundLabel(g.round) +
      (site && site !== roundLabel(g.round) ? ' · ' + site : '');
  }

  function dateText(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) + ', ' +
      d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  /* ---------- render pieces ---------- */

  function teamHead(a) {
    var bg = colorOf(a);
    return '<th class="pm-team" scope="col"' + (bg ? ' style="--team-bg:' + bg + '"' : '') + '>' +
      logo(a, 64, 'pm-logo') + '</th>';
  }

  function mid(label, title) {
    return '<th scope="row" class="pm-mid"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + label + '</th>';
  }

  function sec(text) {
    return '<tr class="pm-sec-row pm-group-start"><td colspan="3"><span class="pm-sec">' + text + '</span></td></tr>';
  }

  function rowFn(g, rows) {
    return function (label, title, cell, cls) {
      rows.push('<tr class="' + (cls || '') + '">' + cell(g.away) + mid(label, title) + cell(g.home) + '</tr>');
    };
  }

  /* ---------- Metrics ---------- */

  /* A poll rank, heated against all of FBS: being ranked at all is good. */
  function rankCell(r, of) {
    return r ? '<td' + heat(r, of, 'pm-big') + '>#' + r + '</td>' : '<td class="pm-dim">—</td>';
  }

  function metricRows(g) {
    var rows = [], row = rowFn(g, rows);
    var N = doc.fbsCount;
    rows.push(sec('Rankings'));
    row('CFP seed', 'College Football Playoff seed (12-team field)', function (a) { return rankCell(teams[a].cfpSeed, 12); });
    row('CFP rank', 'The selection committee\'s final top 25', function (a) { return rankCell(teams[a].cfpRank, N); });
    row('AP', 'AP Top 25', function (a) { return rankCell(teams[a].apRank, N); });

    rows.push(sec('Simple Rating System' + fn('srs')));
    row('SRS', 'Simple Rating System: points per game better than an average FBS team, schedule-adjusted', function (a) {
      var s = teams[a].srs || {};
      return '<td' + heat(s.ranks && s.ranks.srs, N, 'pm-big') + '>' + fmt(s.srs) +
        (s.ranks ? ' <span class="pm-dim">#' + s.ranks.srs + '</span>' : '') + '</td>';
    });
    row('OSRS', 'Offensive SRS', function (a) {
      var s = teams[a].srs || {};
      return '<td' + heat(s.ranks && s.ranks.osrs, N) + '>' + fmt(s.osrs) + '</td>';
    });
    row('DSRS', 'Defensive SRS', function (a) {
      var s = teams[a].srs || {};
      return '<td' + heat(s.ranks && s.ranks.dsrs, N) + '>' + fmt(s.dsrs) + '</td>';
    });

    rows.push(sec('Key Metrics' + fn('optouts')));
    row('TO +/-', 'Turnover margin (takeaways–giveaways)', function (a) {
      var t = teams[a], r = t.raw || {};
      if (r.turnovers == null) return '<td>—' + fn('stats') + '</td>';
      return '<td' + heat(t.toRank, N) + '><b class="' + tone(r.turnovers).trim() + '">' +
        signed(r.turnovers, 0) + '</b> <span class="pm-dim">(' + r.takeaways + '–' + r.giveaways + ')</span></td>';
    });
    row('Sacks +/-', 'Sack margin (sacks made–sacks allowed)', function (a) {
      var t = teams[a], r = t.raw || {};
      if (r.sackDiff == null) return '<td>—' + fn('stats') + '</td>';
      return '<td' + heat(t.sackRank, N) + '><b class="' + tone(r.sackDiff).trim() + '">' +
        signed(r.sackDiff, 0) + '</b> <span class="pm-dim">(' + fmt(r.sacks, 0) + '–' + fmt(r.sacksAllowed, 0) + ')</span></td>';
    });
    row('RZ %', 'Red-zone efficiency: touchdowns per trip inside the 20 (offense)', function (a) {
      var z = teams[a].eff && teams[a].eff.off && teams[a].eff.off.redZone;
      if (!z || z.pct == null) return '<td class="pm-dim">—' + fn('rz') + '</td>';
      return '<td' + heat(z.rank, N) + '>' + fmt(z.pct) + '%</td>';
    });
    row('RZ % D', 'Red-zone touchdowns allowed per opponent trip inside the 20 (defense)', function () {
      return '<td class="pm-dim">—' + fn('rzd') + '</td>';
    });
    return rows.join('');
  }

  /* ---------- Metrics: the team-total chart (the NFL page's) ---------- */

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
      if (n > 1) sd = Math.sqrt(xs.reduce(function (a, b) { return a + (b - avg) * (b - avg); }, 0) / (n - 1));
    }
    return { xs: xs, n: n, lo: quantile(s, 0.1), med: quantile(s, 0.5), hi: quantile(s, 0.9), avg: avg, sd: sd };
  }

  function sample(a) {
    var list = teams[a].fbsGames;
    return state.games === 'ranked' ? list.filter(function (e) { return ranked[e.opp]; }) : list;
  }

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
      spread: ok ? home.med - away.med : null,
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

  function chartRow(o) {
    var s = '';
    var y = o.top + 27;
    if (o.band) s += '<rect class="pm-c-band" x="0" y="' + o.top + '" width="' + o.width + '" height="' + o.h + '"/>';
    s += '<text class="pm-c-cap' + (o.proj ? ' is-proj' : '') + '" x="6" y="' + (o.top + (o.proj ? 15 : 13)) + '">' + esc(o.label) + '</text>';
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

  function weekLabel(e) {
    return e.post ? (e.label || 'Bowl') : 'Wk ' + e.week;
  }

  function gameDots(list, side, who) {
    var mixed = state.games !== 'ranked';
    return list.map(function (e) {
      var v = side === 'pf' ? e.pf : e.pa;
      return {
        v: v, po: mixed && !!ranked[e.opp],
        tip: who + ' · ' + weekLabel(e) + ' ' + (e.home ? 'vs ' : '@ ') + e.opp + ': ' + v +
          (side === 'pf' ? ' scored' : ' allowed') + ' (' + e.result + ' ' + e.pf + '-' + e.pa + ')'
      };
    });
  }

  function statsOf(o) {
    return { lo: o.lo, med: o.med, hi: o.hi, avg: o.avg, sd: o.sd, n: o.n };
  }

  function chartSvg(g, width) {
    var P = projection(g);
    var xmax = chartMax;
    var rowH = 42;
    var pad = { l: 12, r: 14, t: 4, b: 24 };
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

  function markKey() {
    return '<div class="pm-c-key" aria-hidden="true">' +
      '<span><svg width="12" height="12" viewBox="0 0 12 12"><path class="pm-c-diamond" d="M6,1L11,6L6,11L1,6Z"/></svg>Median</span>' +
      '<span><svg width="6" height="14" viewBox="0 0 6 14"><line class="pm-c-mean" x1="3" x2="3" y1="1" y2="13"/></svg>Average</span>' +
      '<span><i class="pm-c-key-band"></i>8 in 10 games</span>' +
      '<span><i class="pm-c-key-dot"></i>One game</span>' +
      (state.games === 'ranked' ? '' : '<span><i class="pm-c-key-dot is-po"></i>vs ranked team</span>') +
      '<span class="pm-c-key-sd">Wider band = more volatile</span>' +
      '</div>';
  }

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
        esc(none.join(' and ')) + (none.length > 1 ? ' have' : ' has') + ' no games against ranked teams.' +
        fn('ranked') + '</p></section>';
    }
    var out = item('Spread · median', spreadText(P.spread, g.away, g.home),
        'avg ' + spreadText(P.spreadAvg, g.away, g.home), 'is-key') +
      item('Total · median', fmt(P.total), 'avg ' + fmt(P.totalAvg), 'is-key');
    var V = g.vegas;
    if (g.score) {
      out += item('Final', g.away + ' ' + g.score[0] + ' · ' + g.home + ' ' + g.score[1]);
    } else if (V && (V.spread != null || V.total != null)) {
      out += item(esc(V.provider || 'Vegas'), spreadText(V.spread, g.away, g.home) + ' · ' + fmt(V.total));
    } else {
      out += item('Vegas' + fn('vegas'), '—');
    }
    return '<section class="pm-block pm-implied" aria-label="Implied line">' + out + '</section>';
  }

  function chartBlock(g) {
    return '<section class="pm-block pm-chart-block" aria-label="Projected team totals">' +
      '<div class="pm-chart-head"><span class="pm-sec"><span class="pm-sec-title">Team Totals</span>' + fn('fcs') + ' · ' +
      (g.neutral ? 'neutral site' : '±' + (HFA / 2) + ' home field') + fn('hfa') +
      (state.games === 'ranked' ? ' · vs ranked' + fn('ranked') : '') + '</span>' +
      '<span class="pm-key"><i class="pm-sw is-away"></i>' + g.away + '<i class="pm-sw is-home"></i>' + g.home + '</span></div>' +
      '<div class="pm-chart" data-game="' + esc(gameKey(g)) + '"></div>' +
      markKey() +
      '</section>';
  }

  /* ---------- Opponents ---------- */

  function vsCell(e) {
    if (!e) return '<td class="pm-log is-empty"></td>';
    var m = e.pf - e.pa;
    return '<td class="pm-log" title="' + esc(weekLabel(e) + ' ' + (e.home ? 'vs ' : '@ ') + e.opp + ' ' + e.pf + '-' + e.pa +
      (e.qb ? ' (' + e.qb + ')' : '')) + '">' +
      '<span class="pm-slots"><span class="pm-res r-' + e.result + '">' + e.result + '</span>' +
      '<span class="pm-mgn' + tone(m) + '">' + (m > 0 ? '+' : '') + m + '</span>' +
      logo(e.opp, 14, 'pm-opp') +
      '<span class="pm-qb">' + esc(e.qb ? lastName(e.qb) : e.opp) + '</span></span></td>';
  }

  function opponentRows(g) {
    var rows = [], row = rowFn(g, rows);
    rows.push(sec('vs Ranked Teams' + fn('ranked')));
    row('Record', 'Record against the CFP committee\'s top 25', function (a) {
      var v = teams[a].vs;
      var cls = v.w > v.l ? ' is-pos' : v.w < v.l ? ' is-neg' : '';
      return '<td class="pm-big' + cls + '">' + (v.n ? recordOf(v.w, v.l, v.t) : '—') + '</td>';
    });
    row('Points', 'Average margin against ranked teams (points for – points against per game)', function (a) {
      var v = teams[a].vs;
      if (!v.n) return '<td>—</td>';
      return '<td><b class="' + tone(v.margin).trim() + '">' + signed(v.margin) + '</b> ' +
        '<span class="pm-dim">(' + fmt(v.pf) + '–' + fmt(v.pa) + ')</span></td>';
    });
    rows.push(sec('Games · margin and QB faced' + fn('qb')));
    var A = teams[g.away].vs.games, H = teams[g.home].vs.games;
    var n = Math.max(A.length, H.length);
    for (var i = 0; i < n; i++) rows.push('<tr>' + vsCell(A[i]) + mid(String(i + 1)) + vsCell(H[i]) + '</tr>');
    if (!n) rows.push('<tr><td colspan="3" class="pm-dim">No games against ranked teams.</td></tr>');
    return rows.join('');
  }

  function logCell(a, w) {
    var e = teams[a].log[w];
    if (!e) return '<td class="pm-log is-bye">' + (w > doc.regWeeks ? '' : 'BYE') + '</td>';
    var shade = ranked[e.opp] ? ' is-po' : '';
    function slots(res, score, who) {
      return '<span class="pm-slots">' + res +
        '<span class="pm-score">' + score + '</span>' +
        logo(e.opp, 14, 'pm-opp') +
        '<span class="pm-qb">' + who + '</span></span>';
    }
    var tip = weekLabel(e) + ' ' + (e.home ? 'vs ' : e.neutral ? 'vs ' : '@ ') + e.opp +
      (e.fcs ? ' (FCS)' : '') + (e.qb ? ' — QB ' + e.qb : '');
    return '<td class="pm-log' + shade + '" title="' + esc(tip) + '">' +
      slots('<span class="pm-res r-' + e.result + '">' + e.result + '</span>', e.pf + '-' + e.pa,
        esc(e.qb ? lastName(e.qb) : e.opp)) + '</td>';
  }

  function logTable(g) {
    var weeks = {};
    [g.away, g.home].forEach(function (a) {
      Object.keys(teams[a].log).forEach(function (w) { weeks[w] = true; });
    });
    var maxW = Math.max.apply(null, Object.keys(weeks).map(Number).concat([doc.regWeeks]));
    var rows = [];
    for (var w = 1; w <= maxW; w++) {
      if (w > doc.regWeeks && !weeks[w]) continue;
      rows.push('<tr>' + logCell(g.away, w) + mid(w > doc.regWeeks ? 'P' + (w - doc.regWeeks) : String(w),
        w > doc.regWeeks ? 'Postseason game ' + (w - doc.regWeeks) : '') + logCell(g.home, w) + '</tr>');
    }
    return '<section class="pm-block pm-log-block" aria-label="QBs faced: ' + esc(g.away + ' and ' + g.home) + '">' +
      '<table class="pm-table">' +
      '<colgroup><col><col class="pm-col-label"><col></colgroup>' +
      '<thead><tr>' + teamHead(g.away) + '<th scope="col" class="pm-mid">Wk</th>' + teamHead(g.home) + '</tr></thead>' +
      '<tbody>' + rows.join('') + '</tbody></table></section>';
  }

  /* ---------- Quarter Splits (the NFL page's table, off the build's lines) ---------- */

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

  function qLine(g, side) {
    if (side === 'net') return g.pf.map(function (x, i) { return x - g.pa[i]; });
    return g[side];
  }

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
      (abbr ? '<img ' + logoSrc(abbr, 18) + ' alt="">' + '<b>' + esc(abbr) + '</b> ' : '') + esc(word) +
      (sub ? '<span class="qs-sub">' + sub + '</span>' : '') + '</span></th></tr>';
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

  // A team's FBS games with a quarter line, as the NFL table reads them.
  function qGames(a) {
    return teams[a].fbsGames.filter(function (e) { return e.q; }).map(function (e) { return e.q; });
  }

  function quarterTable(g) {
    var v = state.qview, net = v === 'net';
    var games = {};
    [g.away, g.home].forEach(function (a) { games[a] = qGames(a); });
    var sides = v === 'od'
      ? [{ a: g.away, side: 'pf', word: 'offense', dir: 1 }, { a: g.home, side: 'pa', word: 'defense', dir: 1 }]
      : v === 'do'
        ? [{ a: g.away, side: 'pa', word: 'defense', dir: -1 }, { a: g.home, side: 'pf', word: 'offense', dir: -1 }]
        : [{ a: g.away, side: 'net', word: 'net', dir: 1 }, { a: g.home, side: 'net', word: 'net', dir: 1 }];
    var body = '';
    sides.forEach(function (s) {
      s.agg = qAgg(games[s.a], s.side);
      var miss = (teams[s.a].missing || []).indexOf('quarters') >= 0 ? fn('quarters') : '';
      body += qGroup(s.a, s.word, (miss ? miss : '') + '<span class="qs-sub-n"> · ' + s.agg.n + ' FBS games' + fn('fcs') + '</span>');
      body += s.agg.n
        ? qRow('Average', s.agg.avg, s.dir, net, s.agg.ot > 0) + qRow('Median', s.agg.med, s.dir, net, s.agg.ot > 0)
        : qMsg('No completed games yet for ' + s.a + '.');
    });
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
    body += qGroup('', 'Projected', word ? '· ' + esc(word) + ', no home field' : '');
    body += proj ? qRow('Projected', proj, sides[0].dir, net, false) : qMsg('Needs both sides\' games.');
    return '<div class="qs-scroll pm-qs"><table class="qs-table">' +
      '<thead><tr><th class="qs-rowhead"></th>' +
      QCOLS.map(function (c, i) { return '<th' + (QTOT[i] ? ' class="qs-tot"' : '') + '>' + c + '</th>'; }).join('') +
      '</tr></thead><tbody>' + body + '</tbody></table></div>';
  }

  /* ---------- Trenches: no depth charts, so the front's numbers alone ---------- */

  var frontRanks = null;

  function frontRank(key, desc) {
    frontRanks = frontRanks || {};
    if (!frontRanks[key]) {
      frontRanks[key] = rankAll(Object.keys(teams).map(function (a) { return teams[a]; }),
        function (t) { return t.front ? t.front[key] : null; }, desc);
    }
    return frontRanks[key];
  }

  function trenchesBlock(g) {
    var off = state.tside === 'home' ? g.home : g.away;
    var def = off === g.home ? g.away : g.home;
    var O = teams[off].front || {}, D = teams[def].front || {};
    var N = Object.keys(teams).length;
    var rows = [];
    function row(label, title, o, d) { rows.push('<tr>' + o + mid(label, title) + d + '</tr>'); }
    function cell(x, rank, unit, d) {
      if (x == null) return '<td>—' + fn('stats') + '</td>';
      return '<td' + heat(rank, N, 'pm-big') + '>' + fmt(x, d == null ? 2 : d) + (unit || '') +
        (rank ? ' <span class="pm-dim">#' + rank + '</span>' : '') + '</td>';
    }
    function blank() { return '<td class="pm-dim">—</td>'; }
    rows.push(sec('Season · ' + esc(off) + ' allowed vs ' + esc(def) + ' generated' + fn('pressure')));
    row('Pressure', 'Dropbacks ending in a sack or a QB hit', '<td class="pm-dim">—' + fn('pressure') + '</td>',
      '<td class="pm-dim">—' + fn('pressure') + '</td>');
    row('Sack %', 'Offense: sacks over pass attempts plus sacks', cell(O.sackRateAllowed, frontRank('sackRateAllowed', false)[off], '%', 1),
      '<td class="pm-dim">—' + fn('pressure') + '</td>');
    row('Sacks/g', 'Sacks per game: allowed by the offense, made by the defense',
      cell(O.sacksAllowedPg, frontRank('sacksAllowedPg', false)[off]), cell(D.sacksPg, frontRank('sacksPg', true)[def]));
    row('TFL/g', 'Tackles for loss per game by the defense', blank(), cell(D.tflPg, frontRank('tflPg', true)[def]));
    row('Stuffs/g', 'Run stuffs (runs stopped at or behind the line) per game', blank(), cell(D.stuffsPg, frontRank('stuffsPg', true)[def]));

    return '<section class="pm-block pm-tr" aria-label="' + esc(off + ' offensive line against the ' + def + ' front seven') + '">' +
      '<div class="pm-chart-head"><span class="pm-sec"><span class="pm-sec-title">' + esc(off) + ' line vs ' + esc(def) + ' front</span></span></div>' +
      '<div class="nm-missing">' + logo(def, 32, 'nm-missing-logo') + '<p>No depth chart or injury report for college teams' +
      fn('trenches') + '</p>' + logo(off, 32, 'nm-missing-logo') + '</div>' +
      '</section>' +
      '<section class="pm-block" aria-label="Sacks and tackles for loss">' +
      '<table class="pm-table">' +
      '<colgroup><col><col class="pm-col-label"><col></colgroup>' +
      '<thead><tr>' + teamHead(off) + '<th scope="col" class="pm-mid">O vs D</th>' + teamHead(def) + '</tr></thead>' +
      '<tbody>' + rows.join('') + '</tbody></table></section>';
  }

  /* ---------- Notes: not wired for college games ---------- */

  function notesBlock(g) {
    return '<section class="pm-block pm-notes" aria-label="Notes">' +
      '<div class="pm-chart-head"><span class="pm-sec">Notes · ' + esc(gameTitle(g)) + '</span></div>' +
      '<p class="pm-note-none pm-note-msg">Notes are not available for college games yet.' + fn('notes') + '</p></section>';
  }

  /* ---------- the matchup card ---------- */

  function card(g) {
    var head = '<tr>' + teamHead(g.away) +
      '<th class="pm-mid pm-corner" scope="col">' + (g.neutral ? 'vs' : 'at') + '</th>' +
      teamHead(g.home) + '</tr>';
    var body = state.tab === 'opponents' ? opponentRows(g)
      : state.tab === 'metrics' ? metricRows(g)
      : '';
    var after = state.tab === 'metrics' ? impliedHtml(g) + chartBlock(g)
      : state.tab === 'opponents' ? logTable(g)
      : state.tab === 'notes' ? notesBlock(g)
      : state.tab === 'trenches' ? trenchesBlock(g)
      : quarterTable(g);
    var meta = '<p class="nm-game-meta"><b>' + esc(gameTitle(g)) + '</b>' +
      (g.date ? ' · ' + esc(dateText(g.date)) : '') +
      (g.projected ? ' · projected' : '') + '</p>';
    return '<div class="pm-game">' + meta +
      '<section class="pm-block" aria-label="' + esc(gameTitle(g) + ': ' + matchupText(g)) + '">' +
      '<table class="pm-table">' +
      '<colgroup><col><col class="pm-col-label"><col></colgroup>' +
      '<thead>' + head + '</thead><tbody>' + body +
      '</tbody></table></section>' + after + '</div>';
  }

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

  function syncGameMenu(list) {
    var sig = state.round + ':' + list.length;
    if (menuRound !== sig) {
      var prev = null;
      buildOptionMenu(gameMenu, list.map(function (it, i) {
        var o = {
          value: gameKey(it.g),
          label: matchupText(it.g),
          note: it.group === 'CFP' ? (it.g.short || 'CFP') : (it.g.short || 'Bowl'),
          groupStart: i > 0 && prev !== it.group
        };
        prev = it.group;
        return o;
      }), 'game');
      menuRound = sig;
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
    teams[a].played.forEach(function (e) {
      if (e.result === 'W') w++; else if (e.result === 'L') l++; else t++;
    });
    return recordOf(w, l, t);
  }

  function tag(a, cfp) {
    var t = teams[a];
    if (cfp && t.cfpSeed) return '#' + t.cfpSeed + ' ';
    var r = t.cfpRank || t.apRank;
    return r ? '<span class="nm-rank">' + r + '</span> ' : '';
  }

  function pickSide(a, cfp, score) {
    var bg = colorOf(a);
    return '<span class="pm-pick-side"' + (bg ? ' style="--team-bg:' + bg + '"' : '') + '>' +
      logo(a, 64, 'pm-pick-logo') +
      '<span class="pm-pick-name"><b>' + tag(a, cfp) + esc(a) + '</b>' +
      '<span class="pm-pick-rec">' + (score != null ? '<b class="nm-score">' + score + '</b> · ' : '') + recordText(a) + '</span></span></span>';
  }

  function pickTile(it) {
    var g = it.g, cfp = it.group === 'CFP';
    var meta = [siteName(g) || g.short, g.date ? dateText(g.date) : (g.projected ? 'Projected' : '')]
      .filter(Boolean).map(esc).join(' · ');
    if (g.status === 'final') meta = 'Final · ' + meta;
    if (g.status === 'live') meta = 'In progress · ' + meta;
    return '<button type="button" class="pm-pick nm-pick" data-pick="' + esc(gameKey(g)) + '" aria-label="' +
      esc(teams[g.away].full + (g.neutral ? ' vs ' : ' at ') + teams[g.home].full + (g.name ? ', ' + g.name : '')) + '">' +
      pickSide(g.away, cfp, g.score ? g.score[0] : null) +
      '<span class="pm-pick-at">' + (g.neutral ? 'vs' : 'at') + '</span>' +
      pickSide(g.home, cfp, g.score ? g.score[1] : null) +
      '<span class="nm-pick-meta">' + meta + '</span></button>';
  }

  function pickerHtml(list, r) {
    if (!list.length) return '<p class="pm-empty">No games in this round yet.</p>';
    var groups = [];
    list.forEach(function (it) {
      var last = groups[groups.length - 1];
      if (!last || last.group !== it.group) groups.push(last = { group: it.group, items: [] });
      last.items.push(it);
    });
    return groups.map(function (grp) {
      var name = grp.group === 'CFP' ? 'CFP ' + ({ r1: 'First Round', qf: 'Quarterfinals', sf: 'Semifinals', nc: 'National Championship' })[r] : 'Bowls';
      var note = grp.group === 'CFP' && (r === 'sf' || r === 'nc') && grp.items.some(function (it) { return it.g.projected; })
        ? fn('bracket') : '';
      return '<section class="pm-conf" aria-label="' + esc(name) + '">' +
        '<h3 class="pm-conf-bar nm-bar is-' + grp.group.toLowerCase() + '">' + esc(name) + note + '</h3>' +
        '<div class="pm-picks">' + grp.items.map(pickTile).join('') + '</div></section>';
    }).join('');
  }

  function render() {
    fnUsed = [];
    var b = bracket();
    if (!state.round) state.round = currentRound(b);
    var r = state.round;
    var list = roundGames(b, r);
    var pick = syncGameMenu(list);
    syncSeg('pm-round', 'data-round', r);

    var projectedRound = list.some(function (it) { return it.g.projected; });
    var banner = projectedRound
      ? '<p class="pm-banner">Projected. The bracket isn\'t set, so this round assumes every earlier game still to play goes to the SRS favorite.</p>'
      : '';

    viewbar.hidden = !pick;
    document.getElementById('pm-games').hidden = !pick || state.tab !== 'metrics';
    document.getElementById('pm-qview').hidden = !pick || state.tab !== 'quarters';
    var tside = document.getElementById('pm-tside');
    tside.hidden = !pick || state.tab !== 'trenches';
    if (pick) {
      var tb = tside.querySelectorAll('button');
      tb[0].textContent = pick.g.away + ' O vs ' + pick.g.home + ' D';
      tb[1].textContent = pick.g.home + ' O vs ' + pick.g.away + ' D';
    }
    drawn = {};
    if (!pick) {
      board.innerHTML = banner + pickerHtml(list, r) + footer();
      return;
    }
    drawn[gameKey(pick.g)] = pick.g;
    var top = 30;
    [pick.g.away, pick.g.home].forEach(function (a) {
      sample(a).forEach(function (e) { top = Math.max(top, e.pf, e.pa); });
    });
    chartMax = niceMax(top + 1);
    var html = card(pick.g);
    board.innerHTML = banner + '<div class="pm-grid">' + html + '</div>' + footer();
    syncInfo();
    drawCharts();
  }

  function syncInfo() {
    infoTitle.textContent = TAB_NAMES[state.tab];
    infoBody.innerHTML = '<p class="pm-note">' + pageNote() + '</p>';
  }

  function pageNote() {
    if (state.tab === 'metrics') {
      return (state.games === 'ranked'
        ? 'Only games against the CFP committee\'s top 25 feed the chart, its team totals, spread and total. '
        : 'Every FBS game feeds the chart; games against FCS teams are left out. ') +
        'Each row shows expected value two ways, the average (|) and the median (◆), and volatility as the band, ' +
        'which spans the middle 8 in 10 games. Hover a band for its exact numbers. ' +
        (state.games === 'ranked' ? '' : 'Ringed dots are games against ranked teams. ') +
        'A projected row averages each number of its offense\'s row and the other defense\'s, ±' + (HFA / 2) +
        ' for home field (none at a neutral site); its TT is the projected median. ' +
        'Ranks and heat run over all ' + doc.fbsCount + ' FBS teams. Built ' + String(doc.builtAt).slice(0, 10) + '.';
    }
    if (state.tab === 'notes') return 'Notes are not wired for college games yet. See the data notes under the board.';
    if (state.tab === 'trenches') {
      return 'There is no college depth chart or injury source, so this tab is the two units\' season numbers: ' +
        'the offense\'s sacks allowed against the defense\'s sacks, tackles for loss and run stuffs, per game. ' +
        'Ranks run 1-' + Object.keys(teams).length + ' over the postseason teams; the offense\'s 1 is the fewest allowed.';
    }
    if (state.tab === 'opponents') {
      return 'Ranked teams are the CFP committee\'s final top 25. Margin is points for minus against; ' +
        'hover a game for its score. The QB is the other side\'s passing leader that day. ' +
        'The season log under it shades games against ranked teams; P rows are postseason games.';
    }
    var v = state.qview;
    return 'Points per game by quarter over each team\'s FBS games. ' +
      (v === 'od' ? 'Offense vs Defense sets the away offense against the home defense: green favors the offense. '
        : v === 'do' ? 'Defense vs Offense sets the away defense against the home offense: green favors the defense. '
        : 'Net is points scored minus allowed, green when in that side\'s favor; Projected is the away side\'s margin. ') +
      'Colors use the NFL Quarter Splits page\'s scale. 1H, 2H and FT are totals; OT points are in FT only, marked *.';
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
  var SWAP_MS = 160;
  var swapTimer = null;

  function syncGamesToggle() {
    var btn = document.getElementById('pm-games');
    var on = state.games === 'ranked';
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on ? 'Switch to all FBS games' : 'Switch to games vs ranked teams';
    btn.querySelector('.is-on').setAttribute('aria-hidden', String(!on));
    btn.querySelector('.is-off').setAttribute('aria-hidden', String(on));
  }

  function syncSeg(groupId, attr, val) {
    [].forEach.call(document.querySelectorAll('#' + groupId + ' button'), function (btn) {
      btn.setAttribute('aria-pressed', String(btn.getAttribute(attr) === val));
    });
  }

  var defaultRound = '';

  function writeUrl() {
    var q = new URLSearchParams();
    if (state.round && state.round !== defaultRound) q.set('round', state.round);
    if (state.game) q.set('game', state.game);
    if (state.tab !== 'metrics') q.set('tab', state.tab);
    if (state.games !== 'all') q.set('games', state.games);
    if (state.qview !== 'net') q.set('qview', state.qview);
    if (state.tside !== 'away') q.set('side', state.tside);
    var s = q.toString();
    history.replaceState(null, '', location.pathname + (s ? '?' + s : ''));
  }

  function readUrl() {
    var q = new URLSearchParams(location.search);
    var r = (q.get('round') || '').toLowerCase();
    if (ROUNDS.some(function (x) { return x.key === r; })) state.round = r;
    var k = (q.get('game') || '').toUpperCase();
    if (/^(\d+|P-[A-Z0-9&-]+)$/.test(k)) state.game = k;
    var t = (q.get('tab') || '').toLowerCase();
    if (TABS.indexOf(t) >= 0) state.tab = t;
    if (q.get('games') === 'ranked') state.games = 'ranked';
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
    document.getElementById('pm-games').addEventListener('click', function () {
      state.games = state.games === 'ranked' ? 'all' : 'ranked';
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
    infoModal.addEventListener('click', function (e) {
      if (e.target === infoModal || e.target.closest('[data-close]')) infoModal.close();
    });
    views.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('[data-tab]') : null;
      if (t) showTab(t.getAttribute('data-tab'));
    });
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
      if (!btn || btn.getAttribute('data-round') === state.round) return;
      state.round = btn.getAttribute('data-round');
      state.game = '';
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

  // /ncaaf/games/{week}: only the postseason is built.
  var week = (location.pathname.split('/')[3] || '').toLowerCase();
  if (week !== 'playoffs') {
    document.getElementById('pm-viewbar').hidden = true;
    document.getElementById('pm-tools').hidden = true;
    document.querySelector('.pm-controls').hidden = true;
    board.innerHTML = '<p class="pm-empty">Only <a href="/ncaaf/games/playoffs">/ncaaf/games/playoffs</a> is built so far.</p>';
    return;
  }

  readUrl();
  syncGamesToggle();
  syncSeg('pm-qview', 'data-qview', state.qview);
  syncSeg('pm-tside', 'data-tside', state.tside);
  syncTabs();
  wire();

  fetch(DATA_URL, { cache: 'no-store' }).then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }).then(function (d) {
    doc = d;
    teams = d.teams || {};
    opps = d.opps || {};
    (d.ranked || []).forEach(function (a) { ranked[a] = true; });
    buildLogs();
    defaultRound = currentRound(bracket());
    render();
    writeUrl();
  }).catch(function (err) {
    console.error(err);
    board.innerHTML = '<p class="pm-empty">Could not load the matchups.</p>';
  });
})();
