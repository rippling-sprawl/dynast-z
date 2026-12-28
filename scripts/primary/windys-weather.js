/* Windy's Weather — /windys-weather, the Tempest station board.
 *
 * Reads api/tempest.py (an admin-only proxy; the Tempest token stays on the
 * server):
 *   ?action=stations                 the account's stations, for the picker
 *   ?action=forecast&station_id&units  better_forecast: current_conditions,
 *                                    forecast.daily and forecast.hourly
 *
 * Boilerplate: current conditions, the next 24 hours and the 10-day forecast.
 * The proxy also serves station, observations, device and stats actions for
 * whatever this page grows into.
 *
 * ES5-style globals, like the rest of scripts/.
 */
(function () {
  'use strict';

  if (typeof requireAdmin === 'function' && !requireAdmin('/')) return;

  var state = {
    units: localStorage.getItem('dz_ww_units') || 'imperial',
    stationId: localStorage.getItem('dz_ww_station') || '',
  };

  var $ = function (id) { return document.getElementById(id); };

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function api(params) {
    var me = getUser();
    var qs = Object.keys(params).filter(function (k) { return params[k] !== '' && params[k] != null; })
      .map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
    return fetch('/api/tempest?' + qs, { headers: { 'X-User-Id': me ? me.user_id : '' } })
      .then(function (r) {
        return r.json().then(function (body) {
          if (!r.ok) throw new Error(body.error || ('HTTP ' + r.status));
          return body;
        });
      });
  }

  function round(v) { return v == null ? '—' : Math.round(v); }

  function timeLabel(epoch, tz, opts) {
    try {
      return new Date(epoch * 1000).toLocaleString([], Object.assign({ timeZone: tz }, opts));
    } catch (e) {
      return new Date(epoch * 1000).toLocaleString([], opts);
    }
  }

  function setStatus(text, isError) {
    var el = $('ww-status');
    el.textContent = text || '';
    el.hidden = !text;
    el.classList.toggle('is-error', !!isError);
  }

  // ---- render --------------------------------------------------------------

  function renderNow(f) {
    var c = f.current_conditions || {};
    var u = f.units || {};
    var deg = '°' + (u.units_temp || '').toUpperCase();
    var stats = [
      ['Feels like', round(c.feels_like) + deg],
      ['Humidity', round(c.relative_humidity) + '%'],
      ['Wind', round(c.wind_avg) + ' ' + esc(u.units_wind) + ' ' + esc(c.wind_direction_cardinal || '')],
      ['Gusts', round(c.wind_gust) + ' ' + esc(u.units_wind)],
      ['Pressure', (c.sea_level_pressure == null ? '—' : c.sea_level_pressure) + ' ' + esc(u.units_pressure) +
        (c.pressure_trend ? ' · ' + esc(c.pressure_trend) : '')],
      ['Rain today', (c.precip_accum_local_day == null ? '—' : c.precip_accum_local_day) + ' ' + esc(u.units_precip)],
      ['UV', c.uv == null ? '—' : c.uv],
      ['Lightning (3h)', c.lightning_strike_count_last_3hr == null ? '—' : c.lightning_strike_count_last_3hr],
    ];
    var el = $('ww-now');
    el.innerHTML =
      '<div class="ww-now-main">' +
        '<div class="ww-temp">' + round(c.air_temperature) + '<span>' + deg + '</span></div>' +
        '<div class="ww-cond">' + esc(c.conditions || '') + '</div>' +
      '</div>' +
      '<dl class="ww-stats">' + stats.map(function (s) {
        return '<div><dt>' + s[0] + '</dt><dd>' + s[1] + '</dd></div>';
      }).join('') + '</dl>';
    el.hidden = false;
  }

  function renderHourly(f) {
    var hours = ((f.forecast || {}).hourly || []).slice(0, 24);
    $('ww-hourly').innerHTML = hours.map(function (h) {
      return '<div class="ww-hour">' +
        '<div class="ww-hour-t">' + esc(timeLabel(h.time, f.timezone, { hour: 'numeric' })) + '</div>' +
        '<div class="ww-hour-v">' + round(h.air_temperature) + '°</div>' +
        '<div class="ww-hour-p">' + round(h.precip_probability) + '%</div>' +
      '</div>';
    }).join('') || '<p class="ww-empty">No hourly forecast.</p>';
  }

  function renderDaily(f) {
    var days = (f.forecast || {}).daily || [];
    $('ww-daily').innerHTML = days.map(function (d) {
      return '<div class="ww-day">' +
        '<div class="ww-day-n">' + esc(timeLabel(d.day_start_local, f.timezone, { weekday: 'short', month: 'numeric', day: 'numeric' })) + '</div>' +
        '<div class="ww-day-c">' + esc(d.conditions || '') + '</div>' +
        '<div class="ww-day-p">' + round(d.precip_probability) + '%</div>' +
        '<div class="ww-day-t"><b>' + round(d.air_temp_high) + '°</b> / ' + round(d.air_temp_low) + '°</div>' +
      '</div>';
    }).join('') || '<p class="ww-empty">No daily forecast.</p>';
  }

  // ---- load ----------------------------------------------------------------

  function loadStations() {
    return api({ action: 'stations' }).then(function (body) {
      var stations = (body.data || {}).stations || [];
      var sel = $('ww-station-select');
      sel.innerHTML = stations.map(function (s) {
        return '<option value="' + s.station_id + '">' + esc(s.public_name || s.name) + '</option>';
      }).join('');
      if (!stations.some(function (s) { return String(s.station_id) === state.stationId; })) {
        state.stationId = stations.length ? String(stations[0].station_id) : '';
      }
      sel.value = state.stationId;
      sel.hidden = stations.length < 2;
    });
  }

  function loadForecast() {
    setStatus('Loading…');
    return api({ action: 'forecast', station_id: state.stationId, units: state.units })
      .then(function (body) {
        var f = body.data || {};
        var st = f.station || {};
        $('ww-station').textContent = [st.name || 'Tempest station', f.timezone].filter(Boolean).join(' · ');
        renderNow(f);
        renderHourly(f);
        renderDaily(f);
        setStatus('');
      })
      .catch(function (e) { setStatus(e.message, true); });
  }

  // ---- wire ----------------------------------------------------------------

  document.querySelectorAll('.ww-seg button').forEach(function (btn) {
    btn.setAttribute('aria-pressed', String(btn.dataset.units === state.units));
    btn.addEventListener('click', function () {
      state.units = btn.dataset.units;
      localStorage.setItem('dz_ww_units', state.units);
      document.querySelectorAll('.ww-seg button').forEach(function (b) {
        b.setAttribute('aria-pressed', String(b === btn));
      });
      loadForecast();
    });
  });

  $('ww-station-select').addEventListener('change', function (e) {
    state.stationId = e.target.value;
    localStorage.setItem('dz_ww_station', state.stationId);
    loadForecast();
  });

  $('ww-refresh').addEventListener('click', loadForecast);

  loadStations()
    .catch(function (e) { setStatus(e.message, true); throw e; })
    .then(loadForecast)
    .catch(function () {});
})();
