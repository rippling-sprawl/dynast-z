/* SRS data — the rows behind /football/srs and /football/preseason-olines
 * (window.SrsData).
 *
 * One table, `srs_seasons`, one row per team per season (api/srs.py):
 * Pro Football Reference's Simple Rating System, where the season finished,
 * the record, and PFF's preseason line ranks. Both pages read the whole
 * table: ~900 rows, small enough that every filter is a client-side one.
 *
 *   SrsData.load()            -> Promise<rows>, the season in progress topped
 *                                up with every franchise and its live record
 *   SrsData.save(season, team, fields) -> Promise<row>   (admin)
 *   SrsData.FINISHES          the finish codes, worst to best
 *
 * The season in progress has no stored record: its W-L-T is the Standings
 * page's own tally (nflLoadStandings), so the two pages can never disagree.
 * Needs nfl-schedule.js, nfl-pickers.js and standings.js loaded first.
 *
 * ES5 globals, like the rest of scripts/.
 */
(function (global) {
  'use strict';

  // Worst to best, the order a sort by finish wants. `label` is the chip's
  // text, `long` the tooltip.
  var FINISHES = [
    { code: '--', label: 'Missed', short: '—', long: 'Missed the playoffs' },
    { code: 'WC', label: 'WC', short: 'WC', long: 'Lost in the wild-card round' },
    { code: 'DIV', label: 'DIV', short: 'DIV', long: 'Lost in the divisional round' },
    { code: 'CONF', label: 'CONF', short: 'CONF', long: 'Lost the conference championship' },
    { code: 'SB 2nd', label: 'SB loss', short: 'SB-L', long: 'Lost the Super Bowl' },
    { code: 'SB 1st', label: 'SB win', short: 'SB-W', long: 'Won the Super Bowl' }
  ];
  var FINISH_RANK = {};
  FINISHES.forEach(function (f, i) { FINISH_RANK[f.code] = i; });

  function finishInfo(code) {
    return code == null ? null : FINISHES[FINISH_RANK[code]] || null;
  }

  // A class-safe slug for a finish code: 'SB 1st' -> 'sb1'.
  function finishSlug(code) {
    return { '--': 'out', WC: 'wc', DIV: 'div', CONF: 'conf', 'SB 2nd': 'sb2', 'SB 1st': 'sb1' }[code] || 'none';
  }

  function madePlayoffs(code) { return code != null && code !== '--'; }

  function confOf(abbr) {
    var out = null;
    (global.NFL_CONFERENCES || []).forEach(function (c) {
      c.divisions.forEach(function (d) { if (d.teams.indexOf(abbr) >= 0) out = c.name; });
    });
    return out;
  }

  function fetchRows() {
    return fetch('/api/srs', { cache: 'no-store' }).then(function (r) {
      return r.json().then(function (body) {
        if (!r.ok) throw new Error(body.error || 'Could not load SRS (' + r.status + ')');
        return body.rows || [];
      });
    });
  }

  /* The season in progress: one row per franchise whether or not it has been
   * stored yet (an admin's first edit creates it), with the record the
   * Standings page shows. A standings failure costs the live record, not the
   * page. */
  function topUp(rows) {
    var season = global.SCHED_CURRENT_SEASON;
    if (!season || !global.nflLoadStandings) return Promise.resolve(rows);
    return global.nflLoadStandings(season).then(function (r) {
      var have = {};
      rows.forEach(function (x) { if (x.season === season) have[x.team] = x; });
      (r.doc.teams || []).forEach(function (t) {
        var row = have[t.abbr];
        if (!row) {
          row = { season: season, team: t.abbr, name: t.name, conf: confOf(t.abbr), finish: null,
                  sos: null, srs: null, osrs: null, dsrs: null, pff_ol: null, pff_dl: null };
          rows.push(row);
        }
        var rec = r.table.rec[t.abbr];
        if (rec) {
          row.w = rec.w; row.l = rec.l; row.t = rec.t;
          row.record_src = 'live';
        }
      });
      rows.standings = r.table;
      return rows;
    }, function () { return rows; });
  }

  function load() {
    return fetchRows().then(topUp);
  }

  function save(season, team, fields) {
    var me = typeof getUser === 'function' ? getUser() : null;
    if (!me) return Promise.reject(new Error('Not signed in'));
    return fetch('/api/srs', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': me.user_id },
      body: JSON.stringify({ season: season, team: team, fields: fields })
    }).then(function (r) {
      return r.json().then(function (body) {
        if (!r.ok) throw new Error(body.error || 'Save failed (' + r.status + ')');
        return body.row;
      });
    });
  }

  function canEdit() {
    return typeof isLoggedIn === 'function' && isLoggedIn() &&
      typeof isAdmin === 'function' && isAdmin();
  }

  // American odds -> implied probability, 0-1. Accepts "+114", "-134", 114.
  function implied(american) {
    var n = Number(String(american).replace(/[^0-9.+-]/g, ''));
    if (!n || isNaN(n)) return null;
    return n > 0 ? 100 / (n + 100) : -n / (-n + 100);
  }

  function fmtOdds(american) {
    var n = Number(american);
    if (american == null || isNaN(n)) return '';
    return n > 0 ? '+' + n : String(n);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  global.SrsData = {
    FINISHES: FINISHES, FINISH_RANK: FINISH_RANK, finishInfo: finishInfo,
    finishSlug: finishSlug, madePlayoffs: madePlayoffs, confOf: confOf,
    load: load, save: save, canEdit: canEdit, implied: implied, fmtOdds: fmtOdds, esc: esc
  };
})(window);
