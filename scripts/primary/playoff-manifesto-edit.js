/* Playoff Manifesto — the raw-input editor (/football/playoff-manifesto/edit).
 * See the header of views/football/playoff-manifesto-edit.html. */
(function () {
  if (typeof requireAdmin === 'function' && !requireAdmin('/football/playoff-manifesto')) return;

  var SEASON = 2026;
  var DATA_URL = '/data/playoff_manifesto_' + SEASON + '.json';
  var API_URL = '/api/manifesto';

  /* The ten inputs. `inv` is the INVERTED set of
   * scripts/build_playoff_manifesto.py (low is good); `rk` is the field in a
   * team's `raw` where it differs from the metric key. */
  var METRICS = {
    ptDiffPlayoff: { label: 'vs Playoff', unit: 'pts/g', signed: 1 },
    oLine: { label: 'O-Line', unit: 'PFF rank', int: 1, inv: 1, rk: 'oLineRank' },
    havoc: { label: 'Havoc', unit: 'press %' },
    downs: { label: '3rd/4th', unit: 'conv %' },
    redZone: { label: 'Red zone', unit: 'TD %' },
    sos: { label: 'SoS', unit: 'SRS', signed: 1 },
    turnovers: { label: 'Turnovers', unit: 'margin', int: 1, signed: 1 },
    coaches: { label: 'Coaches', unit: 'tier', int: 1, inv: 1, rk: 'coachTier' },
    luck: { label: 'Luck', unit: 'W > pythag', signed: 1, inv: 1, rk: 'winsAbovePythag' },
    penalties: { label: 'Penalties', unit: 'yds/g', inv: 1 }
  };
  var OUTLIER_Z = 2.5;
  var SMALL_SAMPLE = 5;     // games vs the playoff field
  var STALE_DAYS = 8;

  var doc, teams = [], order = [], weights = {};
  var ranges = {};          // metric -> [low, high, integer], from the API
  var overrides = {}, meta = {};
  var pending = {};         // abbr -> { metric: number | null (null = back to built) }
  var invalid = {};         // 'ABBR:metric' -> message
  var storeOk = true;
  var state = { view: 'alive', conf: 'all', team: null };
  var scored = {};          // abbr -> { z, rank, score } for saved and preview
  var $ = function (id) { return document.getElementById(id); };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function rk(m) { return METRICS[m].rk || m; }
  function round1(x) { return Math.round(x * 10) / 10; }
  function ordinal(n) {
    var s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }
  function fmt(m, v) {
    if (v == null || v === '') return '—';
    var d = METRICS[m];
    var s = d.int ? String(v) : Number(v).toFixed(1);
    return (d.signed && v > 0 ? '+' : '') + s;
  }
  function fmtLong(m, v) {
    if (v == null) return '—';
    if (m === 'oLine') return 'PFF #' + v;
    if (m === 'coaches') return 'Tier ' + v;
    return fmt(m, v) + ' ' + METRICS[m].unit;
  }
  function signed2(x) { return (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(2); }

  /* ---------- values ---------- */

  function built(t, m) { return t.built[rk(m)]; }
  function saved(t, m) {
    var o = overrides[t.abbr];
    return o && o[m] != null ? o[m] : built(t, m);
  }
  function hasPending(a, m) { return !!pending[a] && Object.prototype.hasOwnProperty.call(pending[a], m); }
  function effective(t, m) {
    if (hasPending(t.abbr, m)) return pending[t.abbr][m] == null ? built(t, m) : pending[t.abbr][m];
    return saved(t, m);
  }
  function isOverride(t, m) { var o = overrides[t.abbr]; return !!(o && o[m] != null); }

  /* The build script's scoring, over all 32 teams, from a value getter. */
  function score(get) {
    var out = {};
    teams.forEach(function (t) { out[t.abbr] = { z: {}, rank: {}, score: 0 }; });
    order.forEach(function (m) {
      var sign = METRICS[m].inv ? -1 : 1;
      var vals = teams.map(function (t) { return get(t, m); }).filter(function (v) { return v != null; });
      var n = vals.length;
      var mean = vals.reduce(function (a, v) { return a + v; }, 0) / (n || 1);
      var sd = n > 1 ? Math.sqrt(vals.reduce(function (a, v) { return a + (v - mean) * (v - mean); }, 0) / (n - 1)) : 0;
      sd = sd || 1;
      teams.forEach(function (t) {
        var v = get(t, m), s = out[t.abbr];
        s.z[m] = v == null ? null : round1(sign * (v - mean) / sd);
        s.rank[m] = v == null ? null : 1 + vals.filter(function (x) { return sign > 0 ? x > v : x < v; }).length;
        s.score += (weights[m] || 0) * (s.z[m] || 0);
      });
    });
    teams.forEach(function (t) { out[t.abbr].score = Math.round(out[t.abbr].score * 100) / 100; });
    return out;
  }

  function rescore() {
    var anySaved = Object.keys(overrides).length > 0;
    var base = anySaved ? score(saved) : null;
    var prev = score(effective);
    scored = {};
    teams.forEach(function (t) {
      scored[t.abbr] = {
        saved: base ? base[t.abbr].score : t.score,
        preview: prev[t.abbr]
      };
    });
  }

  /* ---------- flags ----------
   * Per cell, from the values in force. The panel groups them. */

  /* Only what is particular to the cell. A whole column on preseason inputs
   * (O-Line, Coaches) is said once, on its heading and in the panel, rather
   * than flagged in every row. */
  function cellFlags(t, m) {
    var f = [];
    var over = isOverride(t, m) || hasPending(t.abbr, m) && pending[t.abbr][m] != null;
    if (m === 'oLine' && !t.raw.oLineEnd && !over) f.push('Preseason PFF rank');
    if (m === 'ptDiffPlayoff' && !over && t.raw.ptDiffPlayoffGames < SMALL_SAMPLE)
      f.push('Only ' + t.raw.ptDiffPlayoffGames + ' game' + (t.raw.ptDiffPlayoffGames === 1 ? '' : 's') + ' vs the playoff field');
    var z = scored[t.abbr] && scored[t.abbr].preview.z[m];
    if (z != null && Math.abs(z) >= OUTLIER_Z) f.push('Outlier: z ' + (z > 0 ? '+' : '') + z.toFixed(1) + ' — worth a source check');
    if (isOverride(t, m) && overrides[t.abbr][m] === built(t, m)) f.push('Override equals the built value — safe to revert');
    return f;
  }

  function buildIssues() {
    var items = [];
    var shown = teams.filter(visible);
    var ageDays = (Date.now() - new Date(doc.asOf).getTime()) / 864e5;

    if (ageDays > STALE_DAYS)
      items.push({ sev: 'warn', text: 'The build is ' + Math.floor(ageDays) + ' days old (stats through Week ' +
        doc.statsThroughWeek + '). Re-run <code>scripts/build_playoff_manifesto.py</code> before editing by hand.' });

    var olPre = teams.filter(function (t) { return !t.raw.oLineEnd && !isOverride(t, 'oLine'); });
    if (olPre.length)
      items.push({ sev: 'warn', metric: 'oLine', text: '<b>O-Line</b> (' + pct(weights.oLine) + ' of the score): ' +
        olPre.length + ' of 32 teams are still on <b>preseason</b> PFF ranks. Enter PFF\'s current ranks in the O-Line column.' });

    var coachPre = teams.filter(function (t) { return !isOverride(t, 'coaches'); });
    if (coachPre.length === teams.length)
      items.push({ sev: 'info', metric: 'coaches', text: '<b>Coaches</b>: every tier is Action Network\'s preseason tier. ' +
        'Fine if you still agree with them; worth a pass for staffs that changed or under-delivered.' });

    var small = shown.filter(function (t) { return t.raw.ptDiffPlayoffGames < SMALL_SAMPLE && !isOverride(t, 'ptDiffPlayoff'); });
    if (small.length)
      items.push({ sev: 'info', metric: 'ptDiffPlayoff', text: '<b>vs Playoff</b> (' + pct(weights.ptDiffPlayoff) +
        ', the heaviest input) rests on under ' + SMALL_SAMPLE + ' games for ' +
        small.map(function (t) { return t.abbr + ' (' + t.raw.ptDiffPlayoffGames + ')'; }).join(', ') +
        '. The field is today\'s seeds 1-7, so it also moves as seeds change.' });

    var outl = [];
    shown.forEach(function (t) {
      order.forEach(function (m) {
        var z = scored[t.abbr].preview.z[m];
        if (z != null && Math.abs(z) >= OUTLIER_Z) outl.push({ t: t, m: m, z: z });
      });
    });
    if (outl.length)
      items.push({ sev: 'info', metric: outl[0].m, team: outl[0].t.abbr, text: 'Outliers (|z| ≥ ' + OUTLIER_Z + '): ' +
        outl.map(function (o) {
          return o.t.abbr + ' ' + METRICS[o.m].label + ' ' + fmt(o.m, effective(o.t, o.m)) + ' (z ' + (o.z > 0 ? '+' : '') + o.z.toFixed(1) + ')';
        }).join(', ') + '. Probably real, but they swing the composite the most.' });

    var same = [];
    teams.forEach(function (t) {
      order.forEach(function (m) { if (isOverride(t, m) && overrides[t.abbr][m] === built(t, m)) same.push(t.abbr + ' ' + METRICS[m].label); });
    });
    if (same.length)
      items.push({ sev: 'info', text: 'Overrides that now equal the build and can be reverted: ' + same.join(', ') + '.' });

    var el = $('ed-issue-list');
    $('ed-issues').hidden = !items.length;
    el.innerHTML = items.map(function (it, i) {
      return '<li class="is-' + it.sev + '"><span class="ed-issue-dot" aria-hidden="true"></span>' +
        '<span class="ed-issue-text">' + it.text + '</span>' +
        (it.metric ? '<button type="button" class="ed-btn is-small" data-issue="' + i + '">Show</button>' : '') + '</li>';
    }).join('');
    el.onclick = function (e) {
      var b = e.target.closest('[data-issue]');
      if (!b) return;
      var it = items[+b.dataset.issue];
      highlightColumn(it.metric);
      var row = it.team && document.querySelector('tr[data-team="' + it.team + '"]');
      var cell = (row || $('ed-body')).querySelector('input[data-m="' + it.metric + '"]');
      if (cell) { cell.focus(); cell.select(); }
    };
  }
  function pct(w) { return Math.round((w || 0) * 100) + '%'; }

  function highlightColumn(m) {
    [].forEach.call(document.querySelectorAll('.is-col-hl'), function (el) { el.classList.remove('is-col-hl'); });
    [].forEach.call(document.querySelectorAll('[data-col="' + m + '"]'), function (el) { el.classList.add('is-col-hl'); });
  }

  /* ---------- the grid ---------- */

  function visible(t) {
    if (state.view === 'alive' && !(t.status && t.status.alive)) return false;
    if (state.conf !== 'all' && t.conf !== state.conf) return false;
    return true;
  }

  function renderHead() {
    $('ed-head').innerHTML = '<th scope="col" class="ed-team-h">Team</th>' + order.map(function (m) {
      var d = METRICS[m];
      var pre = m === 'coaches' || (m === 'oLine' && teams.some(function (t) { return !t.raw.oLineEnd; }));
      return '<th scope="col" data-col="' + m + '"><span class="ed-h-label">' + esc(d.label) +
        (pre ? ' <span class="ed-h-pre" title="Some or all values are preseason">pre</span>' : '') + '</span>' +
        '<span class="ed-h-sub">' + esc(d.unit) + ' · ' + pct(weights[m]) + (d.inv ? ' · low good' : '') + '</span></th>';
    }).join('') + '<th scope="col" class="ed-score-h">Score</th>';
  }

  function renderBody() {
    var rows = teams.filter(visible).sort(function (a, b) {
      return scored[b.abbr].saved - scored[a.abbr].saved;
    });
    $('ed-count').textContent = rows.length + ' team' + (rows.length === 1 ? '' : 's');
    if (!rows.length) {
      $('ed-body').innerHTML = '<tr><td class="ed-empty" colspan="99">No teams match. ' +
        '<button type="button" class="ed-btn is-small" id="ed-reset">Show all 32</button></td></tr>';
      $('ed-reset').onclick = function () { setFilter('view', 'all'); setFilter('conf', 'all'); };
      return;
    }
    $('ed-body').innerHTML = rows.map(function (t) {
      var s = t.status || {};
      var rec = s.w + '-' + s.l + (s.t ? '-' + s.t : '');
      var tag = s.alive ? (s.seed && s.seed <= 7 ? '#' + s.seed + ' seed' : 'alive') : 'out';
      return '<tr data-team="' + t.abbr + '"' + (state.team === t.abbr ? ' class="is-target"' : '') + '>' +
        '<th scope="row" class="ed-team"><div class="ed-team-in"><img ' + nflLogo(t.abbr, 22) + ' alt="" class="ed-logo">' +
        '<span class="ed-abbr">' + t.abbr + '</span><span class="ed-rec">' + rec + ' · ' + tag + '</span></div></th>' +
        order.map(function (m) {
          return '<td data-col="' + m + '" class="ed-cell">' +
            '<input class="ed-in" data-m="' + m + '" inputmode="decimal" autocomplete="off" spellcheck="false" ' +
            'aria-label="' + esc(t.abbr + ' ' + METRICS[m].label) + '" placeholder="' + esc(fmt(m, built(t, m))) + '">' +
            '<button type="button" class="ed-revert" data-revert tabindex="-1" title="Revert to the built value" ' +
            'aria-label="Revert ' + esc(t.abbr + ' ' + METRICS[m].label) + ' to the built value">↺</button>' +
            '<span class="ed-meta"></span></td>';
        }).join('') +
        '<td class="ed-score"></td></tr>';
    }).join('');
    [].forEach.call($('ed-body').querySelectorAll('tr[data-team]'), function (tr) {
      var t = byAbbr[tr.dataset.team];
      [].forEach.call(tr.querySelectorAll('.ed-in'), function (inp) {
        inp.value = fmt(inp.dataset.m, effective(t, inp.dataset.m));
      });
    });
    paint();
  }

  // Classes, ranks, z and scores, in place — the inputs keep focus and caret.
  function paint() {
    [].forEach.call($('ed-body').querySelectorAll('tr[data-team]'), function (tr) {
      var t = byAbbr[tr.dataset.team], sc = scored[t.abbr];
      [].forEach.call(tr.querySelectorAll('td.ed-cell'), function (td) {
        var m = td.dataset.col, inp = td.querySelector('.ed-in');
        var key = t.abbr + ':' + m;
        var dirty = hasPending(t.abbr, m), over = isOverride(t, m);
        var flags = cellFlags(t, m);
        td.classList.toggle('is-dirty', dirty);
        td.classList.toggle('is-over', over && !(dirty && pending[t.abbr][m] == null));
        td.classList.toggle('is-invalid', !!invalid[key]);
        td.classList.toggle('is-flag', flags.some(function (x) { return x !== 'Preseason PFF rank'; }));
        var z = sc.preview.z[m], r = sc.preview.rank[m];
        td.querySelector('.ed-meta').textContent = invalid[key] ? invalid[key] :
          (r ? ordinal(r) : '—') + ' · ' + (z == null ? '—' : (z > 0 ? '+' : '') + z.toFixed(1));
        var tip = [];
        if (over) tip.push('Override by ' + ((meta[t.abbr] || {}).updated_by || 'an admin') + '. Built: ' + fmtLong(m, built(t, m)));
        else tip.push('Built: ' + fmtLong(m, built(t, m)));
        if (dirty) tip.push('Unsaved' + (pending[t.abbr][m] == null ? ': back to the built value' : ''));
        td.title = tip.concat(flags).join('\n');
        inp.setAttribute('aria-invalid', invalid[key] ? 'true' : 'false');
      });
      var cell = tr.querySelector('.ed-score');
      var now = sc.saved, next = sc.preview.score, delta = Math.round((next - now) * 100) / 100;
      cell.innerHTML = '<span class="ed-score-v">' + signed2(Math.abs(delta) >= 0.01 ? next : now) + '</span>' +
        (Math.abs(delta) >= 0.01 ? '<span class="ed-delta ' + (delta > 0 ? 'is-up' : 'is-down') + '">' +
          (delta > 0 ? '▲ ' : '▼ ') + Math.abs(delta).toFixed(2) + '</span>' : '');
    });
    renderSaveBar();
  }

  var byAbbr = {};

  /* ---------- editing ---------- */

  function stage(t, m, str) {
    var key = t.abbr + ':' + m;
    delete invalid[key];
    str = String(str).trim().replace(/^#|%$|^tier\s*/i, '').replace('−', '-');
    var target;
    if (str === '' || str === '—') target = null;
    else {
      var v = Number(str);
      var r = ranges[m];
      if (!isFinite(v)) invalid[key] = 'not a number';
      else if (METRICS[m].int && v !== Math.round(v)) invalid[key] = 'whole numbers';
      else if (r && (v < r[0] || v > r[1])) invalid[key] = r[0] + ' to ' + r[1];
      if (invalid[key]) { if (pending[t.abbr]) delete pending[t.abbr][m]; return; }
      target = METRICS[m].int ? v : round1(v);
    }
    // Where it lands: equal to the built value means "no override".
    if (target != null && target === built(t, m)) target = null;
    var current = isOverride(t, m) ? overrides[t.abbr][m] : null;
    pending[t.abbr] = pending[t.abbr] || {};
    if (target === current) delete pending[t.abbr][m];
    else pending[t.abbr][m] = target;
    if (!Object.keys(pending[t.abbr]).length) delete pending[t.abbr];
  }

  function pendingList() {
    var out = [];
    Object.keys(pending).forEach(function (a) {
      Object.keys(pending[a]).forEach(function (m) { out.push({ team: a, metric: m, value: pending[a][m] }); });
    });
    return out;
  }

  function renderSaveBar() {
    var list = pendingList(), bad = Object.keys(invalid).length;
    $('ed-savebar').hidden = !list.length && !bad;
    document.body.classList.toggle('has-savebar', !$('ed-savebar').hidden);
    $('ed-save-n').textContent = list.length ? list.length + ' unsaved change' + (list.length === 1 ? '' : 's') : '';
    $('ed-save-list').innerHTML = list.slice(0, 6).map(function (e) {
      var t = byAbbr[e.team];
      return '<span class="ed-chg">' + e.team + ' ' + esc(METRICS[e.metric].label) + ' ' +
        esc(fmt(e.metric, saved(t, e.metric))) + ' → ' +
        (e.value == null ? 'built ' + esc(fmt(e.metric, built(t, e.metric))) : esc(fmt(e.metric, e.value))) + '</span>';
    }).join('') + (list.length > 6 ? '<span class="ed-chg">+' + (list.length - 6) + ' more</span>' : '');
    $('ed-save').disabled = !list.length || bad > 0 || !storeOk;
    if (bad) $('ed-save-msg').textContent = bad + (bad === 1 ? ' cell needs' : ' cells need') + ' fixing';
    else if (!storeOk) $('ed-save-msg').textContent = 'Override store unavailable';
    else if ($('ed-save-msg').dataset.sticky !== '1') $('ed-save-msg').textContent = '';
  }

  function onInput(e) {
    var inp = e.target;
    if (!inp.classList.contains('ed-in')) return;
    var t = byAbbr[inp.closest('tr').dataset.team];
    stage(t, inp.dataset.m, inp.value);
    $('ed-save-msg').dataset.sticky = '';
    rescore();
    paint();
  }

  function resetCell(inp) {
    var t = byAbbr[inp.closest('tr').dataset.team], m = inp.dataset.m;
    delete invalid[t.abbr + ':' + m];
    if (pending[t.abbr]) { delete pending[t.abbr][m]; if (!Object.keys(pending[t.abbr]).length) delete pending[t.abbr]; }
    inp.value = fmt(m, effective(t, m));
    rescore();
    paint();
  }

  function moveVert(inp, dir) {
    var tr = inp.closest('tr');
    var next = dir > 0 ? tr.nextElementSibling : tr.previousElementSibling;
    var target = next && next.querySelector('input[data-m="' + inp.dataset.m + '"]');
    if (target) { target.focus(); target.select(); }
  }

  function onKey(e) {
    var inp = e.target;
    if (!inp.classList || !inp.classList.contains('ed-in')) return;
    if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); moveVert(inp, e.shiftKey && e.key === 'Enter' ? -1 : 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveVert(inp, -1); }
    else if (e.key === 'Escape') { e.preventDefault(); resetCell(inp); inp.select(); }
  }

  // Tidy the text on leaving a cell: "4.25" -> "4.3", "" -> the built value.
  function onBlur(e) {
    var inp = e.target;
    if (!inp.classList || !inp.classList.contains('ed-in')) return;
    var t = byAbbr[inp.closest('tr').dataset.team];
    if (!invalid[t.abbr + ':' + inp.dataset.m]) inp.value = fmt(inp.dataset.m, effective(t, inp.dataset.m));
  }

  function onClick(e) {
    var b = e.target.closest('[data-revert]');
    if (!b) return;
    var td = b.closest('td'), inp = td.querySelector('.ed-in');
    var t = byAbbr[td.closest('tr').dataset.team], m = inp.dataset.m;
    stage(t, m, '');
    inp.value = fmt(m, effective(t, m));
    rescore();
    paint();
    inp.focus();
  }

  function save() {
    var edits = pendingList();
    if (!edits.length || Object.keys(invalid).length) return;
    var user = typeof getUser === 'function' ? getUser() : null;
    var btn = $('ed-save'), msg = $('ed-save-msg');
    btn.disabled = true;
    msg.textContent = 'Saving…';
    fetch(API_URL, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': user ? user.user_id : '' },
      body: JSON.stringify({ season: SEASON, edits: edits })
    })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (b) {
          if (!r.ok) throw new Error(b.error || 'HTTP ' + r.status);
          return b;
        });
      })
      .then(function (b) {
        overrides = b.overrides || {};
        meta = b.meta || {};
        pending = {};
        rescore();
        renderBody();
        buildIssues();
        msg.dataset.sticky = '1';
        msg.textContent = 'Saved ' + edits.length + ' change' + (edits.length === 1 ? '' : 's');
        $('ed-savebar').hidden = false;
        setTimeout(function () { msg.dataset.sticky = ''; renderSaveBar(); }, 2500);
      })
      .catch(function (err) {
        msg.dataset.sticky = '1';
        msg.textContent = err.message;
        btn.disabled = false;
      });
  }

  function discard() {
    if (!confirm('Discard ' + pendingList().length + ' unsaved change(s)?')) return;
    pending = {};
    invalid = {};
    rescore();
    renderBody();
  }

  /* ---------- filters ---------- */

  function setFilter(k, v) {
    state[k] = v;
    var group = k === 'view' ? $('ed-view') : $('ed-conf');
    [].forEach.call(group.querySelectorAll('button'), function (b) {
      b.setAttribute('aria-pressed', String(b.dataset[k] === v));
    });
    var q = new URLSearchParams(location.search);
    if ((k === 'view' && v === 'alive') || (k === 'conf' && v === 'all')) q.delete(k); else q.set(k, v);
    var s = q.toString();
    history.replaceState(null, '', location.pathname + (s ? '?' + s : ''));
    renderBody();
    buildIssues();
  }

  function readUrl() {
    var q = new URLSearchParams(location.search);
    if (q.get('view') === 'all') state.view = 'all';
    if (q.get('conf') === 'AFC' || q.get('conf') === 'NFC') state.conf = q.get('conf');
    var team = (q.get('team') || '').toUpperCase();
    if (byAbbr[team]) {
      state.team = team;
      if (!(byAbbr[team].status || {}).alive) state.view = 'all';
    }
    [['view', $('ed-view')], ['conf', $('ed-conf')]].forEach(function (p) {
      [].forEach.call(p[1].querySelectorAll('button'), function (b) {
        b.setAttribute('aria-pressed', String(b.dataset[p[0]] === state[p[0]]));
      });
    });
  }

  /* ---------- boot ---------- */

  $('ed-view').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (b) setFilter('view', b.dataset.view);
  });
  $('ed-conf').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (b) setFilter('conf', b.dataset.conf);
  });
  var body = $('ed-body');
  body.addEventListener('input', onInput);
  body.addEventListener('keydown', onKey);
  body.addEventListener('focusout', onBlur);
  body.addEventListener('click', onClick);
  body.addEventListener('focusin', function (e) {
    if (e.target.classList.contains('ed-in')) highlightColumn(e.target.dataset.m);
  });
  $('ed-save').addEventListener('click', save);
  $('ed-discard').addEventListener('click', discard);
  document.addEventListener('keydown', function (e) {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); save(); }
  });
  window.addEventListener('beforeunload', function (e) {
    if (pendingList().length) { e.preventDefault(); e.returnValue = ''; }
  });

  Promise.all([
    fetch(DATA_URL, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }),
    fetch(API_URL + '?season=' + SEASON, { cache: 'no-store' })
      .then(function (r) { return r.json().then(function (b) { return { ok: r.ok, body: b }; }); })
      .catch(function (e) { return { ok: false, body: { error: e.message } }; })
  ]).then(function (res) {
    doc = res[0];
    teams = doc.teams || [];
    weights = doc.weights || {};
    order = Object.keys(METRICS).sort(function (a, b) { return (weights[b] || 0) - (weights[a] || 0); });
    teams.forEach(function (t) {
      byAbbr[t.abbr] = t;
      t.built = {};
      order.forEach(function (m) { t.built[rk(m)] = t.raw[rk(m)]; });
    });

    var api = res[1];
    if (api.ok) {
      overrides = api.body.overrides || {};
      meta = api.body.meta || {};
      ranges = api.body.metrics || {};
    } else {
      storeOk = false;
      $('ed-banner').hidden = false;
      $('ed-banner').innerHTML = '<b>The override store is not available, so nothing can be saved.</b> ' +
        esc(api.body && api.body.error || '') ;
    }

    var asOf = new Date(doc.asOf);
    $('ed-sub').textContent = 'Built ' + asOf.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) +
      ' · stats through Week ' + doc.statsThroughWeek +
      ' · an override stands over the built value until reverted; a rebuild does not undo it.';

    readUrl();
    rescore();
    renderHead();
    renderBody();
    buildIssues();
    if (state.team) {
      var row = document.querySelector('tr[data-team="' + state.team + '"]');
      if (row) {
        row.scrollIntoView({ block: 'center' });
        var first = row.querySelector('.ed-in');
        if (first) first.focus({ preventScroll: true });
      }
    }
  }).catch(function () {
    $('ed-body').innerHTML = '<tr><td class="ed-empty" colspan="99">Could not load the Manifesto data.</td></tr>';
  });
})();
