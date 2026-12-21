/*
  Logo scatter — NFL teams as logos on two numeric axes.

  The engine behind every team scatter: Yards vs Points
  (scripts/primary/team-stats-scatter.js) and the Action Ledger's Graphics
  tab (scripts/primary/action-ledger.js). It owns what the charts share:
  layout and its compact (phone) shape, the 1/2/5 gridlines with zero
  dashed, logo marks with a hit circle, axis titles, the tooltip (hover,
  focus or tap), and the redraws on a width change or a theme change. Each
  page brings its own points, axis formats, tooltip and any overlay (a
  trend line, corner notes).

  The mark is the logo, as on the Baker's Buns board (bun-charts.js), and for
  the same reasons: a logo is its own label, partly-overlapped logos are still
  readable, and nudging marks apart would move them off their true values.

  Styling is styles/primary/team-stats.css (the ts-* classes). Needs
  nflLogoUrl from scripts/base/nav.js.

    const chart = LogoScatter.create({
      wrap, host,                  positioned wrapper (holds the tooltip), SVG host
      axisNote,                    optional element shown only at compact width
      x: { title, fmt, symmetric },
      y: { title, fmt, symmetric },
      label(d),                    aria-label for one mark
      ariaLabel(pts),              aria-label for the whole chart
      tip(d),                      tooltip HTML for one mark
      overlay(ctx),                optional: extra SVG strings, drawn under the marks
      empty,                       message when there is nothing to plot
    });
    chart.render(points)           points: [{ abbr, x, y, ... }]

  An axis that is `symmetric` is centred on zero (zero is the average and the
  quadrants mean something); otherwise it runs from zero, or the lowest value
  if that is below zero, to the highest.
*/
(function (global) {
  'use strict';

  // Same three widths as bun-charts.js: where the layout changes shape, where
  // it stops shrinking, and the guess used before the host has a width.
  var COMPACT_W = 560;
  var MIN_W = 300;
  var FALLBACK_W = 560;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function signed(v, d) { return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d); }

  /* Read from the theme tokens on every draw, because an SVG built as a string
   * cannot spend var(--x). The fallbacks are the dark values. */
  function palette() {
    var c = (global.Theme && global.Theme.color) || function (t, f) { return f; };
    return {
      GREEN: c('--good', '#3fb950'),
      ORANGE: c('--orange', '#f0883e'),
      AXIS: c('--hairline', '#2a2a2a'),
      GUIDE: c('--text-5', '#484f58'),
      INK: c('--text-3', '#8b949e'),
    };
  }

  function svgText(pal, x, y, s, o) {
    o = o || {};
    return '<text x="' + x + '" y="' + y + '"' +
      ' fill="' + (o.fill || pal.INK) + '" font-size="' + (o.size || 10) + '"' +
      ' font-family="monospace"' +
      (o.opacity ? ' opacity="' + o.opacity + '"' : '') +
      ' text-anchor="' + (o.anchor || 'start') + '"' +
      (o.transform ? ' transform="' + o.transform + '"' : '') +
      '>' + s + '</text>';
  }

  /* A 1/2/5 step that puts about `n` ticks across the larger side of zero,
   * and the bounds rounded out to it. Symmetric bounds share the larger
   * magnitude; otherwise each side is rounded on its own, and a side with no
   * data stops at zero. */
  function axis(lo, hi, n, symmetric) {
    if (symmetric) { hi = Math.max(Math.abs(lo), Math.abs(hi)); lo = -hi; }
    lo = Math.min(lo, 0); hi = Math.max(hi, 0);
    var span = Math.max(Math.abs(lo), Math.abs(hi), 1e-6);
    var raw = span / n;
    var mag = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var step = [1, 2, 5, 10].map(function (m) { return m * mag; })
      .filter(function (s) { return s >= raw; })[0];
    return {
      step: step,
      lo: lo < 0 ? -Math.ceil((-lo * 1.06) / step) * step : 0,
      hi: hi > 0 ? Math.ceil((hi * 1.06) / step) * step : 0,
    };
  }

  function create(cfg) {
    var state = { pts: null, width: null, byAbbr: {}, hideTip: null };
    var fmtX = cfg.x.fmt || function (v) { return signed(v, 0); };
    var fmtY = cfg.y.fmt || function (v) { return signed(v, 0); };

    function draw(pts) {
      var host = cfg.host;
      var pal = palette();
      if (!pts.length) {
        host.innerHTML = '<p class="ts-empty">' + esc(cfg.empty || 'Nothing to plot.') + '</p>';
        return null;
      }

      var cw = Math.floor(host.clientWidth || FALLBACK_W);
      var compact = cw < COMPACT_W;
      var W = Math.max(MIN_W, cw);
      var H = Math.max(340, Math.min(520, Math.round(W * (compact ? 1.1 : 0.62))));
      var mL = compact ? 40 : 60;
      var mR = compact ? 12 : 22;
      var mT = compact ? 14 : 22;
      var mB = compact ? 22 : 46;
      var LOGO = compact ? 15 : 22;
      var HIT = compact ? 12 : 15;
      var FS = compact ? 9 : 10;
      var x0 = mL, x1 = W - mR, yTop = mT, yBot = H - mB;
      var plotW = x1 - x0, plotH = yBot - yTop;

      var xs = pts.map(function (d) { return d.x; });
      var ys = pts.map(function (d) { return d.y; });
      var ax = axis(Math.min.apply(null, xs), Math.max.apply(null, xs), 3, cfg.x.symmetric);
      var ay = axis(Math.min.apply(null, ys), Math.max.apply(null, ys), 3, cfg.y.symmetric);

      var sx = function (v) { return x0 + ((v - ax.lo) / (ax.hi - ax.lo || 1)) * plotW; };
      var sy = function (v) { return yTop + (1 - (v - ay.lo) / (ay.hi - ay.lo || 1)) * plotH; };

      var svg = [], k, v;

      /* Gridlines, counted on an integer counter so the last rule lands
       * exactly on the bound and closes the frame. Zero is dashed: it is the
       * average, or break-even, and the quadrant boundary. */
      for (k = Math.round(ax.lo / ax.step); k <= Math.round(ax.hi / ax.step); k++) {
        v = k * ax.step;
        svg.push('<line x1="' + sx(v).toFixed(1) + '" y1="' + yTop + '" x2="' + sx(v).toFixed(1) +
          '" y2="' + yBot + '" stroke="' + (k === 0 ? pal.GUIDE : pal.AXIS) + '" stroke-width="1"' +
          (k === 0 ? ' stroke-dasharray="3 3"' : '') + '/>');
        svg.push(svgText(pal, sx(v).toFixed(1), yBot + FS + 6, fmtX(v, compact), { anchor: 'middle', size: FS }));
      }
      for (k = Math.round(ay.lo / ay.step); k <= Math.round(ay.hi / ay.step); k++) {
        v = k * ay.step;
        svg.push('<line x1="' + x0 + '" y1="' + sy(v).toFixed(1) + '" x2="' + x1 +
          '" y2="' + sy(v).toFixed(1) + '" stroke="' + (k === 0 ? pal.GUIDE : pal.AXIS) + '" stroke-width="1"' +
          (k === 0 ? ' stroke-dasharray="3 3"' : '') + '/>');
        svg.push(svgText(pal, x0 - (compact ? 5 : 8), (sy(v) + 3).toFixed(1), fmtY(v, compact),
          { anchor: 'end', size: FS }));
      }

      if (cfg.overlay) {
        svg.push(cfg.overlay({
          pts: pts, sx: sx, sy: sy, ax: ax, ay: ay, pal: pal, compact: compact,
          x0: x0, x1: x1, yTop: yTop, yBot: yBot,
          text: function (x, y, s, o) { return svgText(pal, x, y, s, o); },
        }) || '');
      }

      svg.push(pts.map(function (d) {
        var cx = sx(d.x), cy = sy(d.y);
        return '<g class="ts-pt" data-abbr="' + esc(d.abbr) + '"' +
          ' data-x="' + cx.toFixed(1) + '" data-y="' + cy.toFixed(1) + '" tabindex="0" role="listitem"' +
          ' aria-label="' + esc(cfg.label ? cfg.label(d) : d.abbr) + '">' +
          '<image href="' + nflLogoUrl(d.abbr, LOGO * 3) + '" x="' + (cx - LOGO / 2).toFixed(1) +
          '" y="' + (cy - LOGO / 2).toFixed(1) + '" width="' + LOGO + '" height="' + LOGO + '"/>' +
          '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="' + HIT +
          '" fill="transparent"/></g>';
      }).join(''));

      // Axis titles in the SVG only when there is room; at compact the HTML
      // note under the chart carries them.
      if (!compact) {
        svg.push(svgText(pal, (x0 + x1) / 2, H - 8, esc(cfg.x.title), { anchor: 'middle' }));
        svg.push(svgText(pal, 15, (yTop + yBot) / 2, esc(cfg.y.title), {
          anchor: 'middle', transform: 'rotate(-90 15 ' + ((yTop + yBot) / 2) + ')'
        }));
      }

      host.innerHTML =
        '<svg class="ts-svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '"' +
        ' role="list" aria-label="' + esc(cfg.ariaLabel ? cfg.ariaLabel(pts) : '') + '">' +
        svg.join('') + '</svg>';

      return { compact: compact, width: cw };
    }

    function initTip() {
      var wrap = cfg.wrap, host = cfg.host;
      var tip = document.createElement('div');
      tip.className = 'ts-tip';
      tip.hidden = true;
      wrap.appendChild(tip);

      function show(g) {
        var d = state.byAbbr[g.dataset.abbr];
        if (!d) return;
        tip.innerHTML = cfg.tip(d);
        tip.hidden = false;
        var x = parseFloat(g.dataset.x), y = parseFloat(g.dataset.y);
        var w = tip.offsetWidth, h = tip.offsetHeight;
        tip.style.left = Math.max(0, Math.min(host.clientWidth - w, x - w / 2)) + 'px';
        tip.style.top = (y + 16 + h > host.clientHeight ? y - 16 - h : y + 16) + 'px';
      }
      function hide() { tip.hidden = true; }
      var mark = function (e) { return e.target.closest ? e.target.closest('.ts-pt') : null; };

      // Decided on every mouseover rather than paired with mouseout, which
      // flickers crossing between a mark's image and its hit circle.
      host.addEventListener('mouseover', function (e) { var g = mark(e); if (g) show(g); else hide(); });
      host.addEventListener('mouseleave', hide);
      host.addEventListener('focusin', function (e) { var g = mark(e); if (g) show(g); });
      host.addEventListener('focusout', hide);
      // A phone has neither hover nor focus; a tap is how it gets a tooltip.
      host.addEventListener('click', function (e) { var g = mark(e); if (g) show(g); else hide(); });
      document.addEventListener('click', function (e) { if (!host.contains(e.target)) hide(); });
      return hide;
    }

    function render(pts) {
      state.pts = pts || [];
      if (state.hideTip) state.hideTip();
      var out = draw(state.pts);
      if (cfg.axisNote) cfg.axisNote.hidden = !out || !out.compact;
      if (!out) { state.width = null; return null; }
      state.width = out.width;
      state.byAbbr = {};
      state.pts.forEach(function (d) { state.byAbbr[d.abbr] = d; });
      if (!state.hideTip && cfg.wrap && cfg.tip) state.hideTip = initTip();
      return out;
    }

    // Redraw only when the measured width moves -- iOS fires resize as the URL
    // bar collapses, which is a height change -- and never while hidden (a
    // tab not showing measures zero).
    var resizeTimer = null;
    global.addEventListener('resize', function () {
      if (!state.pts) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        var w = Math.floor(cfg.host.clientWidth);
        if (!w || w === state.width) return;
        render(state.pts);
      }, 150);
    });

    // Every color is baked into the SVG string, so a theme change is a redraw.
    global.addEventListener('themechange', function () {
      if (state.pts && cfg.host.clientWidth) render(state.pts);
    });

    return { render: render };
  }

  global.LogoScatter = { create: create, signed: signed, esc: esc };
})(window);
