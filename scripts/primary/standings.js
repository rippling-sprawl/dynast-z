/* NFL standings — the records, and the league's tiebreaking procedures.
 *
 * Used by /football/standings. Takes the season's final scores and returns
 * every team's record plus three orders: each division, each conference by
 * playoff seed, and the league.
 *
 *   var s = nflStandings(teams, games, NFL_CONFERENCES);
 *   s.rec.BUF            // { w, l, t, pf, pa, ... }
 *   s.division['AFC East'] // ['BUF', 'NE', 'NYJ', 'MIA']
 *   s.conference.AFC     // seeds 1-16: division winners 1-4, then the rest
 *   s.nfl                // all 32
 *
 * The procedures are the league's (operations.nfl.com, "Tiebreaking
 * Procedures"), in their four forms: division and wild card, each for two clubs
 * and for three or more. Two steps cannot be run from scores alone and fall
 * through to the next: net touchdowns, which needs scoring plays, and the coin
 * toss, which is settled alphabetically so the order is at least stable.
 *
 * How a tie is broken, in every form: run the steps in order until one
 * separates the clubs. A step that leaves exactly one club on top names it. A
 * step that knocks some clubs out but leaves several level starts the
 * procedure over with those — the two-club form if two are left, as the rules
 * say. The club named takes the next place, and the rest of the group is
 * broken again from step 1. So a three-way tie is broken for first, and the
 * two left are a two-club tie for second.
 *
 * ES5 globals, like the rest of scripts/.
 */
(function (global) {
  'use strict';

  var EPS = 1e-9;

  function pctOf(w, t, gp) { return gp ? (w + t / 2) / gp : 0; }

  // A club's record in some of its games: [w, t, gp].
  function recIn(team, keep) {
    var w = 0, t = 0, gp = 0;
    team.games.forEach(function (g) {
      if (!keep(g)) return;
      gp++;
      if (g.res === 1) w++;
      else if (g.res === 0.5) t++;
    });
    return { w: w, t: t, gp: gp, pct: pctOf(w, t, gp) };
  }

  function netIn(team, keep) {
    return team.games.reduce(function (n, g) { return keep(g) ? n + g.pf - g.pa : n; }, 0);
  }

  function nfl(teams, games, conferences) {
    var T = {};
    conferences.forEach(function (c) {
      c.divisions.forEach(function (d) {
        d.teams.forEach(function (abbr) {
          T[abbr] = { abbr: abbr, conf: c.name, div: c.name + ' ' + d.name,
                      w: 0, l: 0, t: 0, pf: 0, pa: 0, games: [] };
        });
      });
    });
    (teams || []).forEach(function (t) { if (T[t.abbr]) T[t.abbr].name = t.short || t.name; });

    games.forEach(function (g) {
      var a = T[g.away], h = T[g.home];
      if (!a || !h) return;
      var as = g.score[0], hs = g.score[1];
      var ar = as > hs ? 1 : as < hs ? 0 : 0.5;
      a.games.push({ opp: h.abbr, pf: as, pa: hs, res: ar });
      h.games.push({ opp: a.abbr, pf: hs, pa: as, res: 1 - ar });
      a.pf += as; a.pa += hs; h.pf += hs; h.pa += as;
      if (ar === 1) { a.w++; h.l++; } else if (ar === 0) { a.l++; h.w++; } else { a.t++; h.t++; }
    });

    var all = Object.keys(T).map(function (k) { return T[k]; });
    all.forEach(function (x) { x.pct = pctOf(x.w, x.t, x.w + x.l + x.t); });

    /* ---------- the steps ----------
     * Each takes the tied clubs and returns a value per club, higher better,
     * or null when the step does not apply to this group. */

    function sameDiv(x) { return function (g) { return T[g.opp].div === x.div; }; }
    function sameConf(x) { return function (g) { return T[g.opp].conf === x.conf; }; }
    function always() { return true; }

    function inGroup(group) {
      var set = {};
      group.forEach(function (x) { set[x.abbr] = true; });
      return function (g) { return set[g.opp]; };
    }

    // Opponents every club in the group has played. The clubs themselves drop
    // out on their own: no club has played itself.
    function commonOpps(group) {
      var sets = group.map(function (x) {
        var s = {};
        x.games.forEach(function (g) { s[g.opp] = true; });
        return s;
      });
      var out = {};
      Object.keys(sets[0]).forEach(function (o) {
        if (sets.every(function (s) { return s[o]; })) out[o] = true;
      });
      return function (g) { return out[g.opp]; };
    }

    function values(group, f) { return group.map(f); }

    // Head-to-head: the record in games among the tied clubs. Applies only if
    // they have played; in a division they always will have by the end.
    function headToHead(group) {
      var keep = inGroup(group);
      var r = group.map(function (x) { return recIn(x, keep); });
      if (r.some(function (y) { return !y.gp; })) return null;
      return r.map(function (y) { return y.pct; });
    }

    // Wild card, three or more: head-to-head only counts as a sweep — one club
    // beat each of the others, or lost to each of them.
    function sweep(group) {
      function vs(x, y) {
        return recIn(x, function (g) { return g.opp === y.abbr; });
      }
      function all(x, want) {
        return group.every(function (y) {
          if (y === x) return true;
          var r = vs(x, y);
          return r.gp && r.pct === want;
        });
      }
      for (var i = 0; i < group.length; i++) {
        if (all(group[i], 1)) return group.map(function (x, j) { return j === i ? 1 : 0; });
      }
      var lost = group.map(function (x) { return all(x, 0) ? 0 : 1; });
      var n = lost.filter(function (v) { return !v; }).length;
      return n && n < group.length ? lost : null;
    }

    function divRecord(group) { return values(group, function (x) { return recIn(x, sameDiv(x)).pct; }); }
    function confRecord(group) { return values(group, function (x) { return recIn(x, sameConf(x)).pct; }); }

    // Common games. The wild-card forms need at least four for every club.
    function common(min) {
      return function (group) {
        var keep = commonOpps(group);
        var r = group.map(function (x) { return recIn(x, keep); });
        if (r.some(function (y) { return y.gp < Math.max(min, 1); })) return null;
        return r.map(function (y) { return y.pct; });
      };
    }

    // The combined record of the clubs beaten (strength of victory) or of every
    // club played (strength of schedule), once per game.
    function strength(onlyWins) {
      return function (group) {
        return values(group, function (x) {
          var w = 0, t = 0, gp = 0;
          x.games.forEach(function (g) {
            if (onlyWins && g.res !== 1) return;
            var o = T[g.opp];
            w += o.w; t += o.t; gp += o.w + o.l + o.t;
          });
          return pctOf(w, t, gp);
        });
      };
    }

    // Best combined rank in points scored and points allowed, among the
    // conference or the league. Lower is better, so it is negated.
    function pointsRank(inConf) {
      return function (group) {
        return values(group, function (x) {
          var field = inConf ? all.filter(function (y) { return y.conf === x.conf; }) : all;
          var rf = 1, ra = 1;
          field.forEach(function (y) {
            if (y.pf > x.pf) rf++;
            if (y.pa < x.pa) ra++;
          });
          return -(rf + ra);
        });
      };
    }

    function net(keepFor) {
      return function (group) {
        var keep = keepFor === 'common' ? commonOpps(group) : null;
        return values(group, function (x) {
          return netIn(x, keep || (keepFor === 'conf' ? sameConf(x) : always));
        });
      };
    }

    var DIVISION = [headToHead, divRecord, common(0), confRecord, strength(true),
      strength(false), pointsRank(true), pointsRank(false), net('common'), net('all')];
    var WILD_CARD_2 = [headToHead, confRecord, common(4), strength(true), strength(false),
      pointsRank(true), pointsRank(false), net('conf'), net('all')];
    var WILD_CARD_3 = [sweep].concat(WILD_CARD_2.slice(1));
    // Clubs in different conferences, for the league view only. The league
    // publishes no such order — the draft runs its own — so this is the wild-card
    // procedure with the conference steps taken out.
    var INTER = [headToHead, common(4), strength(true), strength(false),
      pointsRank(false), net('all')];

    function byAbbr(a, b) { return a.abbr < b.abbr ? -1 : 1; }

    /* The club that comes first out of a tied group. `steps(n)` is the
     * procedure for a group of n. */
    function best(group, steps) {
      if (group.length === 1) return group[0];
      var list = steps(group.length);
      for (var i = 0; i < list.length; i++) {
        var v = list[i](group);
        if (!v) continue;
        var top = Math.max.apply(null, v);
        var left = group.filter(function (x, j) { return v[j] > top - EPS; });
        if (left.length === group.length) continue;
        return best(left, steps);
      }
      return group.slice().sort(byAbbr)[0]; // the coin toss
    }

    var divSteps = function () { return DIVISION; };
    var wcSteps = function (n) { return n === 2 ? WILD_CARD_2 : WILD_CARD_3; };
    var interSteps = function () { return INTER; };

    /* Orders `clubs` by percentage, breaking each run of equal percentages by
     * taking `pick(run)` first, then again from what is left. */
    function order(clubs, pick) {
      var sorted = clubs.slice().sort(function (a, b) { return b.pct - a.pct; });
      var out = [];
      var i = 0;
      while (i < sorted.length) {
        var j = i;
        while (j < sorted.length && Math.abs(sorted[j].pct - sorted[i].pct) < EPS) j++;
        var run = sorted.slice(i, j);
        while (run.length) {
          var x = pick(run);
          out.push(x);
          run.splice(run.indexOf(x), 1);
        }
        i = j;
      }
      return out;
    }

    // Among a run, only the best-placed club of each `key` takes part — the
    // wild-card rule that a division's clubs are first broken among
    // themselves, and the league view's same rule for conferences.
    function headsOf(run, key, rank) {
      var heads = {};
      run.forEach(function (x) {
        var k = x[key];
        if (!heads[k] || rank[x.abbr] < rank[heads[k].abbr]) heads[k] = x;
      });
      return Object.keys(heads).map(function (k) { return heads[k]; });
    }

    var division = {}, divRank = {};
    conferences.forEach(function (c) {
      c.divisions.forEach(function (d) {
        var name = c.name + ' ' + d.name;
        var ord = order(d.teams.map(function (a) { return T[a]; }), function (run) {
          return best(run, divSteps);
        });
        division[name] = ord.map(function (x, i) { divRank[x.abbr] = i; return x.abbr; });
      });
    });

    var conference = {}, confRank = {};
    conferences.forEach(function (c) {
      var clubs = all.filter(function (x) { return x.conf === c.name; });
      var winners = clubs.filter(function (x) { return divRank[x.abbr] === 0; });
      var rest = clubs.filter(function (x) { return divRank[x.abbr] !== 0; });
      function pick(run) { return best(headsOf(run, 'div', divRank), wcSteps); }
      var ord = order(winners, pick).concat(order(rest, pick));
      conference[c.name] = ord.map(function (x, i) { confRank[x.abbr] = i; return x.abbr; });
    });

    var league = order(all, function (run) {
      return best(headsOf(run, 'conf', confRank), interSteps);
    }).map(function (x) { return x.abbr; });

    return { rec: T, division: division, conference: conference, nfl: league };
  }

  /* ---------- loading ----------
   * A season's standings off what /football/schedule already holds, for any
   * page that wants them: /football/standings, /football/srs (the season in
   * progress) and /football/preseason-olines (who is in playoff position).
   * Needs nfl-schedule.js (schedLoad, schedLoadLines) and nfl-pickers.js
   * (NFL_CONFERENCES) loaded first.
   *
   * Nothing new is fetched. The committed schedule file is the season's
   * fixtures and the final score of every game it has captured; a game that
   * has finished since the file was last fetched is filled in from
   * /api/game-odds, one week at a time, the same listing /football/schedule
   * reads its live scores from. A game still being played counts for nobody
   * until it is final.
   *
   *   nflLoadStandings(2026).then(function (r) { r.doc; r.table; })
   *   r.table is nflStandings()' answer plus `played`, the games counted. */

  // Weeks with a game that has kicked off but has no score in the file — the
  // ones worth asking the API about. Every other week is either settled in
  // the file or has not started.
  function staleWeeks(d) {
    var now = Date.now();
    return d.weeks.filter(function (wk) {
      return wk.games.some(function (g) {
        return !g.score && Date.parse(g.kickoff) < now;
      });
    }).map(function (wk) { return wk.week; });
  }

  // -> { id: [away, home] } for every final game the file lacks a score for.
  function loadMissing(d, season) {
    return Promise.all(staleWeeks(d).map(function (w) {
      return global.schedLoadLines(season, { week: w });
    })).then(function (maps) {
      var out = {};
      maps.forEach(function (byId) {
        Object.keys(byId).forEach(function (id) {
          var g = byId[id];
          if (g.phase === 'final' && g.score) out[id] = g.score;
        });
      });
      return out;
    });
  }

  // The final games, in the [away, home] score order the file carries, with
  // whatever the API filled in.
  function finals(d, extra) {
    var out = [];
    d.weeks.forEach(function (wk) {
      wk.games.forEach(function (g) {
        var score = g.score || extra[g.id];
        if (score) out.push({ away: g.away, home: g.home, score: score });
      });
    });
    return out;
  }

  function load(season) {
    return global.schedLoad(season).then(function (d) {
      return loadMissing(d, season).then(function (extra) {
        var games = finals(d, extra);
        var table = nfl(d.teams, games, global.NFL_CONFERENCES);
        table.played = games.length;
        return { doc: d, table: table };
      });
    });
  }

  global.nflStandings = nfl;
  global.nflLoadStandings = load;
})(window);
