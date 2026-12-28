/* /football/srs — every team's season by Pro Football Reference's Simple
 * Rating System, filterable and sortable, back to 1985.
 *
 * MVC the way the rest of scripts/ does it: `state` is the model (and the
 * URL), render() the view, the listeners at the bottom the controller. Rows
 * come from SrsData (srs-data.js); the sort is table-sort.js'.
 *
 * Admins get an Edit toggle: Finish and SoS/SRS/OSRS/DSRS become inputs, each
 * saved on change. The record is never edited here (it is the schedule's
 * tally), and the PFF ranks are edited on /football/preseason-olines.
 */
(function () {
  'use strict';

  var D = window.SrsData;
  var esc = D.esc;

  /* The columns, left to right. `num` sorts numerically, `asc` sorts low to
   * high first (a rank, a name), `heat` is the scale a rating's tint reaches
   * full strength at, `edit` makes it an input in edit mode. */
  var COLS = [
    { key: 'season', label: 'Year', num: true, cls: 'c-season' },
    { key: 'team', label: 'Team', asc: true, cls: 'c-team' },
    { key: 'conf', label: 'Conf', asc: true, cls: 'c-conf' },
    { key: 'finish', label: 'Finish', num: true, cls: 'c-finish', edit: 'finish' },
    { key: 'w', label: 'W', num: true, cls: 'c-rec' },
    { key: 'l', label: 'L', num: true, cls: 'c-rec' },
    { key: 't', label: 'T', num: true, cls: 'c-rec' },
    { key: 'sos', label: 'SoS', num: true, heat: 4, cls: 'c-rate', edit: 'rating' },
    { key: 'srs', label: 'SRS', num: true, heat: 12, cls: 'c-rate c-srs', edit: 'rating' },
    { key: 'osrs', label: 'OSRS', num: true, heat: 10, cls: 'c-rate', edit: 'rating' },
    { key: 'dsrs', label: 'DSRS', num: true, heat: 10, cls: 'c-rate', edit: 'rating' },
    { key: 'pff_ol', label: 'PFF OL', num: true, asc: true, cls: 'c-rank' },
    { key: 'pff_dl', label: 'PFF DL', num: true, asc: true, cls: 'c-rank' }
  ];
  var COL = {};
  COLS.forEach(function (c) { COL[c.key] = c; });

  var DEFAULT_SORT = { key: 'season', dir: 'desc' };

  /* The finish filter's codes are the stored finishes plus UNKNOWN, a
   * team-season with no finish yet: the season in progress, for every team
   * an admin has not marked Missed. PLAYOFFS_PLUS is the preset that reads
   * "who made it, and who still might": every playoff finish, and Unknown. */
  var UNKNOWN = 'unknown';
  var PRESET = 'playoffs+';
  var PLAYOFFS_PLUS = D.FINISHES.filter(function (f) { return D.madePlayoffs(f.code); })
    .map(function (f) { return f.code; }).concat([UNKNOWN]);

  function finishCode(r) { return r.finish == null ? UNKNOWN : r.finish; }

  function sameSet(a, b) {
    return a.length === b.length && a.every(function (x) { return b.indexOf(x) >= 0; });
  }
  var SEASON_PRESETS = [
    { value: 'all', label: 'All seasons' },
    { value: 'last5', label: 'Last 5', n: 5 },
    { value: 'last10', label: 'Last 10', n: 10 }
  ];

  var state = {
    season: 'all', team: '', conf: 'all', finish: [],
    sort: { key: DEFAULT_SORT.key, dir: DEFAULT_SORT.dir }, edit: false
  };
  var rows = null;
  var seasons = [];

  var els = {
    board: document.getElementById('srs-board'),
    count: document.getElementById('srs-count'),
    seasonBtn: document.getElementById('f-season'),
    seasonMenu: document.getElementById('season-menu'),
    teamBtn: document.getElementById('f-team'),
    teamGrid: document.getElementById('team-grid'),
    conf: document.querySelector('.srs-conf'),
    finish: document.getElementById('srs-finish'),
    edit: document.getElementById('srs-edit'),
    reset: document.getElementById('srs-reset'),
    note: document.getElementById('srs-note')
  };

  /* ---------- the model ---------- */

  function sortValue(key) {
    if (key === 'team') return function (r) { return r.name; };
    if (key === 'finish') return function (r) { return r.finish == null ? null : D.FINISH_RANK[r.finish]; };
    return function (r) { return r[key]; };
  }

  // The sorted column, then the newest season, then the best rating, then
  // the best record (all a season in progress has before PFR rates it): the
  // order a reader expects ties in whichever column they picked.
  function sorted(list) {
    var c = COL[state.sort.key] || COL.season;
    var primary = Sort.comparator(state.sort.dir, { numeric: !!c.num, accessor: sortValue(c.key) });
    var bySeason = Sort.comparator('desc', { numeric: true, accessor: sortValue('season') });
    var bySrs = Sort.comparator('desc', { numeric: true, accessor: sortValue('srs') });
    var byPct = Sort.comparator('desc', { numeric: true, accessor: winPct });
    return list.slice().sort(function (a, b) {
      return primary(a, b) || bySeason(a, b) || bySrs(a, b) || byPct(a, b);
    });
  }

  function winPct(r) {
    var gp = (r.w || 0) + (r.l || 0) + (r.t || 0);
    return gp ? ((r.w || 0) + (r.t || 0) / 2) / gp : null;
  }

  function seasonSet() {
    var preset = SEASON_PRESETS.filter(function (p) { return p.value === state.season; })[0];
    if (preset && preset.n) return seasons.slice(0, preset.n);
    if (preset) return null;
    return [Number(state.season)];
  }

  function filtered() {
    var keep = seasonSet();
    var fin = state.finish;
    return rows.filter(function (r) {
      if (keep && keep.indexOf(r.season) < 0) return false;
      if (state.team && r.team !== state.team) return false;
      if (state.conf !== 'all' && r.conf !== state.conf) return false;
      if (fin.length && fin.indexOf(finishCode(r)) < 0) return false;
      return true;
    });
  }

  /* ---------- the view ---------- */

  function num1(v) {
    if (v == null) return '';
    var s = Math.abs(v).toFixed(1);
    return v < 0 ? '\u2212' + s : v > 0 ? '+' + s : s;
  }

  function finishBadge(code) {
    var f = D.finishInfo(code);
    if (!f) return '';
    return '<span class="srs-fin is-' + D.finishSlug(code) + '" title="' + esc(f.long) + '">' + esc(f.short) + '</span>';
  }

  function heatStyle(c, v) {
    if (!c.heat || v == null || v === 0) return '';
    var h = Math.min(1, Math.abs(v) / c.heat).toFixed(2);
    return ' style="--h:' + h + '"';
  }

  function cell(c, r) {
    var v = r[c.key];
    var cls = c.cls;
    var inner;
    if (state.edit && c.edit && r.season) return editCell(c, r);
    if (c.key === 'season') {
      inner = String(v);
    } else if (c.key === 'team') {
      inner = '<span class="srs-name"><img ' + nflLogo(r.team, 20) + ' alt="" loading="lazy">' +
        '<span class="srs-full">' + esc(r.name) + '</span><span class="srs-abbr" title="' + esc(r.name) + '">' + esc(r.team) + '</span></span>';
    } else if (c.key === 'finish') {
      inner = finishBadge(v);
    } else if (c.key === 'conf') {
      inner = v ? '<span class="srs-conf-badge is-' + esc(v.toLowerCase()) + '">' + esc(v) + '</span>' : '';
    } else if (c.heat) {
      inner = num1(v);
      if (v != null) cls += v > 0 ? ' is-pos' : v < 0 ? ' is-neg' : '';
      return '<td class="' + cls + '"' + heatStyle(c, v) + '>' + inner + '</td>';
    } else {
      inner = v == null ? '' : esc(v);
      if (c.key === 'w' && r.record_src === 'live') cls += ' is-live';
    }
    return '<td class="' + cls + '">' + inner + '</td>';
  }

  function editCell(c, r) {
    var id = r.season + ':' + r.team;
    if (c.edit === 'finish') {
      return '<td class="' + c.cls + ' is-edit"><select data-id="' + id + '" data-field="finish" aria-label="' +
        esc(r.season + ' ' + r.name + ' finish') + '"><option value=""' + (r.finish == null ? ' selected' : '') + '></option>' +
        D.FINISHES.map(function (f) {
          return '<option value="' + esc(f.code) + '"' + (r.finish === f.code ? ' selected' : '') + '>' + esc(f.label) + '</option>';
        }).join('') + '</select></td>';
    }
    var v = r[c.key];
    return '<td class="' + c.cls + ' is-edit"><input type="number" step="0.1" inputmode="decimal" data-id="' + id +
      '" data-field="' + c.key + '" value="' + (v == null ? '' : v) + '" aria-label="' +
      esc(r.season + ' ' + r.name + ' ' + c.label) + '"></td>';
  }

  function headHtml() {
    return '<tr>' + COLS.map(function (c) {
      var on = state.sort.key === c.key;
      var aria = on ? ' aria-sort="' + (state.sort.dir === 'asc' ? 'ascending' : 'descending') + '"' : '';
      var arrow = on ? (state.sort.dir === 'asc' ? ' \u25B2' : ' \u25BC') : '';
      return '<th scope="col" class="' + c.cls + '"' + aria + '><button type="button" class="srs-sort" data-sort="' +
        c.key + '">' + esc(c.label) + '<span class="srs-arrow" aria-hidden="true">' + arrow + '</span></button></th>';
    }).join('') + '</tr>';
  }

  // Rows render in pages: the whole table is ~900 rows, and a phone that has
  // to lay all of them out before the first paint is a phone that stalls.
  var PAGE = 200;
  var shown = PAGE;
  var lastList = [];

  function render() {
    syncControls();
    writeParams();
    if (!rows) return;
    var list = sorted(filtered());
    lastList = list;
    els.count.textContent = list.length === 1 ? '1 team-season' : list.length.toLocaleString() + ' team-seasons';
    if (!list.length) {
      els.board.innerHTML = '<p class="srs-empty">No team-seasons match these filters.</p>';
      return;
    }
    var body = list.slice(0, shown).map(function (r) {
      return '<tr data-id="' + r.season + ':' + r.team + '">' + COLS.map(function (c) { return cell(c, r); }).join('') + '</tr>';
    }).join('');
    var more = list.length > shown
      ? '<button type="button" class="srs-more" id="srs-more">Show ' + Math.min(PAGE, list.length - shown) +
        ' more <span>(' + (list.length - shown).toLocaleString() + ' left)</span></button>'
      : '';
    els.board.innerHTML = '<div class="srs-wrap"><table class="srs-table' + (state.edit ? ' is-editing' : '') + '">' +
      '<thead>' + headHtml() + '</thead><tbody>' + body + '</tbody></table></div>' + more;
    pin();
  }

  function pin() {
    var table = els.board.querySelector('.srs-table');
    if (!table) return;
    Sticky.pinColumns(table, ['.c-season', '.c-team']);
    pinHead();
  }

  /* The wrap scrolls sideways, which makes it the box a `position: sticky`
   * head would stick to, so the head is slid down by transform instead —
   * the same as the Action Ledger's (ledger-kit.js pinHead). */
  function pinHead() {
    var table = els.board.querySelector('.srs-table');
    if (!table) return;
    var head = table.tHead;
    var top = Sticky.topOf([document.querySelector('header.site-header')]);
    var box = table.getBoundingClientRect();
    var dy = Math.max(0, Math.min(top - box.top, box.height - head.offsetHeight));
    var t = dy ? 'translateY(' + dy + 'px)' : '';
    Array.prototype.forEach.call(head.querySelectorAll('th'), function (th) { th.style.transform = t; });
  }

  function seasonLabel() {
    var p = SEASON_PRESETS.filter(function (x) { return x.value === state.season; })[0];
    return p ? p.label : String(state.season);
  }

  function syncControls() {
    syncOptionMenu(els.seasonBtn, els.seasonMenu, state.season, seasonLabel(), 'season');
    if (rows) syncTeamPicker(els.teamBtn, els.teamGrid, state.team, teamList(), { nicknameOnly: true });
    Array.prototype.forEach.call(els.conf.querySelectorAll('button'), function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-conf') === state.conf));
    });
    Array.prototype.forEach.call(els.finish.querySelectorAll('button'), function (b) {
      var code = b.getAttribute('data-finish');
      var on = code === '' ? !state.finish.length
        : code === PRESET ? sameSet(state.finish, PLAYOFFS_PLUS)
        : state.finish.indexOf(code) >= 0;
      b.setAttribute('aria-pressed', String(on));
    });
    if (els.edit) {
      els.edit.hidden = !D.canEdit();
      els.edit.setAttribute('aria-pressed', String(state.edit));
      els.edit.textContent = state.edit ? 'Done' : 'Edit';
    }
    var dirty = state.season !== 'all' || state.team || state.conf !== 'all' || state.finish.length;
    els.reset.hidden = !dirty;
  }

  function teamList() {
    var seen = {};
    var out = [];
    rows.forEach(function (r) {
      if (seen[r.team]) return;
      seen[r.team] = true;
      // The newest name a franchise has had: the picker shows today's team.
      out.push({ abbr: r.team, name: r.name });
    });
    rows.forEach(function (r) {
      if (r.season === seasons[0]) out.forEach(function (t) { if (t.abbr === r.team) t.name = r.name; });
    });
    return out;
  }

  /* ---------- params ---------- */

  function readParams() {
    var q = new URLSearchParams(location.search);
    var s = q.get('season');
    if (s) state.season = s;
    var t = q.get('team');
    if (t && /^[A-Z]{2,3}$/.test(t)) state.team = t;
    var c = q.get('conf');
    if (c === 'AFC' || c === 'NFC') state.conf = c;
    var f = q.get('finish');
    if (f === PRESET) state.finish = PLAYOFFS_PLUS.slice();
    else if (f) state.finish = f.split(',').filter(function (x) { return x === UNKNOWN || D.FINISH_RANK[x] != null; });
    var k = q.get('sort');
    if (k && COL[k]) state.sort = { key: k, dir: q.get('dir') === 'asc' ? 'asc' : 'desc' };
  }

  // Defaults stay out of the URL, so the page's plain address is its usual one.
  function writeParams() {
    var q = new URLSearchParams();
    if (state.season !== 'all') q.set('season', state.season);
    if (state.team) q.set('team', state.team);
    if (state.conf !== 'all') q.set('conf', state.conf);
    if (state.finish.length) {
      q.set('finish', sameSet(state.finish, PLAYOFFS_PLUS) ? PRESET : state.finish.join(','));
    }
    if (state.sort.key !== DEFAULT_SORT.key || state.sort.dir !== DEFAULT_SORT.dir) {
      q.set('sort', state.sort.key);
      q.set('dir', state.sort.dir);
    }
    var qs = q.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
  }

  /* ---------- editing ---------- */

  function findRow(id) {
    var p = id.split(':');
    var season = Number(p[0]);
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].season === season && rows[i].team === p[1]) return rows[i];
    }
    return null;
  }

  function saveInput(input) {
    var row = findRow(input.getAttribute('data-id'));
    var field = input.getAttribute('data-field');
    if (!row) return;
    var raw = input.value.trim();
    var value;
    if (field === 'finish') {
      value = raw || null;
    } else {
      value = raw === '' ? null : Math.round(Number(raw) * 10) / 10;
      if (value != null && (isNaN(value) || Math.abs(value) > 30)) {
        flash(input, 'is-err', 'Must be a number within ±30');
        return;
      }
    }
    if (value === row[field]) return;
    var fields = {};
    fields[field] = value;
    input.disabled = true;
    D.save(row.season, row.team, fields).then(function (saved) {
      row[field] = saved[field];
      input.disabled = false;
      flash(input, 'is-saved', 'Saved');
    }, function (e) {
      input.disabled = false;
      flash(input, 'is-err', e.message);
    });
  }

  function flash(input, cls, title) {
    var td = input.closest('td');
    td.classList.remove('is-saved', 'is-err');
    td.classList.add(cls);
    td.title = title;
    if (cls === 'is-saved') setTimeout(function () { td.classList.remove('is-saved'); }, 1400);
  }

  /* ---------- the controller ---------- */

  function update(patch) {
    Object.keys(patch).forEach(function (k) { state[k] = patch[k]; });
    shown = PAGE;
    render();
  }

  function wire() {
    var seasonDd = registerDropdown(document.getElementById('dd-season'));
    els.seasonMenu.addEventListener('click', function (e) {
      var opt = e.target.closest ? e.target.closest('.dd-opt') : null;
      if (!opt) return;
      closeDropdown(seasonDd, true);
      update({ season: opt.getAttribute('data-season') });
    });

    var teamDd = registerDropdown(document.getElementById('dd-team'));
    els.teamGrid.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-team]') : null;
      if (!b) return;
      var team = b.getAttribute('data-team');
      closeDropdown(teamDd, true);
      update({ team: team === state.team ? '' : team });
    });

    els.conf.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-conf]') : null;
      if (b) update({ conf: b.getAttribute('data-conf') });
    });

    els.finish.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-finish]') : null;
      if (!b) return;
      var code = b.getAttribute('data-finish');
      if (code === '') { update({ finish: [] }); return; }
      // The preset toggles as a whole: on replaces the selection, and a
      // second tap clears it.
      if (code === PRESET) {
        update({ finish: sameSet(state.finish, PLAYOFFS_PLUS) ? [] : PLAYOFFS_PLUS.slice() });
        return;
      }
      var next = state.finish.slice();
      var i = next.indexOf(code);
      if (i >= 0) next.splice(i, 1); else next.push(code);
      update({ finish: next });
    });

    els.reset.addEventListener('click', function () {
      update({ season: 'all', team: '', conf: 'all', finish: [] });
    });

    if (els.edit) {
      els.edit.addEventListener('click', function () {
        if (!D.canEdit()) return;
        update({ edit: !state.edit });
      });
    }

    els.board.addEventListener('click', function (e) {
      var s = e.target.closest ? e.target.closest('.srs-sort') : null;
      if (s) {
        var key = s.getAttribute('data-sort');
        state.sort = Sort.toggle(state.sort, key, function (k) { return COL[k].asc ? 'asc' : 'desc'; });
        render();
        return;
      }
      if (e.target.id === 'srs-more' || (e.target.closest && e.target.closest('#srs-more'))) {
        shown += PAGE;
        render();
      }
    });

    els.board.addEventListener('change', function (e) {
      if (e.target.matches('input[data-field], select[data-field]')) saveInput(e.target);
    });
    els.board.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target.matches('input[data-field]')) e.target.blur();
    });

    var frame = 0;
    window.addEventListener('scroll', function () {
      if (!frame) frame = requestAnimationFrame(function () { frame = 0; pinHead(); });
    }, { passive: true });
    window.addEventListener('resize', pin);
  }

  function buildMenus() {
    buildOptionMenu(els.seasonMenu, SEASON_PRESETS.map(function (p) {
      return { value: p.value, label: p.label };
    }).concat(seasons.map(function (s, i) {
      return { value: String(s), label: String(s), groupStart: i === 0,
               note: s === SCHED_CURRENT_SEASON ? 'current' : '' };
    })), 'season');
    buildTeamPicker(els.teamGrid, teamList(), { anyLabel: 'All teams' });
  }

  readParams();
  wire();
  render();
  D.load().then(function (r) {
    rows = r;
    seasons = rows.reduce(function (out, x) {
      if (out.indexOf(x.season) < 0) out.push(x.season);
      return out;
    }, []).sort(function (a, b) { return b - a; });
    buildMenus();
    render();
    els.note.textContent = 'SRS, OSRS, DSRS and SoS are Pro Football Reference\u2019s, in points per game ' +
      'against an average team. W-L-T is the Standings tally from 2002 on' +
      (rows.standings ? ', live for ' + SCHED_CURRENT_SEASON : '') +
      '. PFF ranks are each preseason\u2019s line rankings' +
      (D.canEdit() ? ', edited on Preseason O-Lines.' : '.');
  }).catch(function (e) {
    els.board.innerHTML = '<p class="srs-empty">Error: ' + esc(e.message) + '</p>';
  });
})();
