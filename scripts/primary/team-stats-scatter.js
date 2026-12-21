/*
  Team Stats — Yards vs Points.

  Every team placed by point differential per game (x) and yardage
  differential per game (y). Per game rather than season totals because a bye
  leaves some teams a game behind for a week, and a cumulative margin would
  read that missing game as a worse team.

  The two numbers usually travel together — out-gain people and you tend to
  outscore them — so the cloud runs bottom-left to top-right and the dashed
  line is that trend, fitted across the league. What a bettor reads off it is
  the horizontal distance: a team left of the line is scoring less than its
  yardage says it should (turnovers, red-zone stalls, one-score losses), one
  right of it is scoring more. Points are the noisier of the two, so those
  gaps are where a team's record is most likely to move back toward its
  yardage. The read-out under the chart lists the five furthest each way.

  The fit is points on yards, not yards on points, for that reason: yards are
  treated as the steadier signal and points as the thing being explained. On
  this chart's axes that makes the residual horizontal.

  The chart itself -- layout, gridlines, logo marks, tooltip, redraws -- is
  the shared engine in scripts/components/logo-scatter.js, which the Action
  Ledger's Graphics tab also draws with. This file brings the points, the
  trend line and corner notes, the tooltip's content and the read-out.
*/
(function () {
  'use strict';

  var signed = LogoScatter.signed, esc = LogoScatter.esc;

  function points(teams) {
    return (teams || []).filter(function (t) { return t.gp > 0; }).map(function (t) {
      return {
        abbr: t.abbr, team: t.team, gp: t.gp,
        pf: t.pf / t.gp, pa: t.pa / t.gp, yf: t.yf / t.gp, ya: t.ya / t.gp,
        x: (t.pf - t.pa) / t.gp,
        y: (t.yf - t.ya) / t.gp
      };
    });
  }

  /* Points on yards: x = a + b·y. Over every team, so a residual belongs to the
   * team and not to whatever else happens to be on the chart. */
  function fit(pts) {
    var n = pts.length;
    if (n < 3) return null;
    var mx = 0, my = 0, i;
    for (i = 0; i < n; i++) { mx += pts[i].x; my += pts[i].y; }
    mx /= n; my /= n;
    var sxy = 0, syy = 0, sxx = 0, dx, dy;
    for (i = 0; i < n; i++) {
      dx = pts[i].x - mx; dy = pts[i].y - my;
      sxy += dx * dy; syy += dy * dy; sxx += dx * dx;
    }
    if (!syy || !sxx) return null;
    var b = sxy / syy;
    return { a: mx - b * my, b: b, r2: (sxy * sxy) / (sxx * syy) };
  }

  var current = null;   // the fit behind the points last handed to the chart

  /* The trend, drawn across the teams' yardage range only -- past the outer
   * teams it would be a prediction with no data behind it -- and clamped to
   * the plot so a steep fit cannot run off the frame. Then the corner notes:
   * the two off-diagonal quadrants are the ones with a story, so they are the
   * ones that carry color. */
  function overlay(c) {
    var f = current, out = [];
    var ylo = Infinity, yhi = -Infinity;
    c.pts.forEach(function (d) { ylo = Math.min(ylo, d.y); yhi = Math.max(yhi, d.y); });
    var seg = [];
    [ylo, yhi].forEach(function (yy) {
      var xx = f.a + f.b * yy;
      if (xx < c.ax.lo || xx > c.ax.hi) {
        xx = Math.max(c.ax.lo, Math.min(c.ax.hi, xx));
        yy = f.b ? (xx - f.a) / f.b : yy;
      }
      seg.push([c.sx(xx), c.sy(yy)]);
    });
    out.push('<line x1="' + seg[0][0].toFixed(1) + '" y1="' + seg[0][1].toFixed(1) +
      '" x2="' + seg[1][0].toFixed(1) + '" y2="' + seg[1][1].toFixed(1) +
      '" stroke="' + c.pal.GUIDE + '" stroke-width="1.5" stroke-dasharray="6 4"/>');

    var cs = c.compact ? 8 : 9;
    out.push(c.text(c.x0 + 8, c.yTop + 14, c.compact ? 'out-gaining · outscored' : 'out-gaining them · outscored anyway',
      { size: cs, fill: c.pal.GREEN, opacity: '0.7' }));
    out.push(c.text(c.x1 - 8, c.yBot - 8, c.compact ? 'out-gained · outscoring' : 'out-gained · outscoring them anyway',
      { size: cs, fill: c.pal.ORANGE, opacity: '0.7', anchor: 'end' }));
    return out.join('');
  }

  function tip(d) {
    return '<strong>' + esc(d.team) + '</strong>' +
      '<span>' + d.gp + ' games</span>' +
      '<span>points <b>' + d.pf.toFixed(1) + '</b> – ' + d.pa.toFixed(1) +
      ' <b>(' + signed(d.x, 1) + ')</b></span>' +
      '<span>yards <b>' + d.yf.toFixed(0) + '</b> – ' + d.ya.toFixed(0) +
      ' <b>(' + signed(d.y, 0) + ')</b></span>' +
      '<span class="' + (d.resid < 0 ? 'is-up' : 'is-down') + '"><b>' + signed(d.resid, 1) +
      '</b> pts vs the trend</span>';
  }

  /* The five furthest from the trend each way. Computed, never typed, so it
   * cannot drift from the chart above it. */
  function summary(pts) {
    var by = pts.slice().sort(function (a, b) { return a.resid - b.resid; });
    var n = Math.min(5, Math.floor(by.length / 2));

    function list(rows, cls) {
      return '<ol class="ts-list ' + cls + '">' + rows.map(function (d) {
        return '<li><img ' + nflLogo(d.abbr, 18) + ' alt="" aria-hidden="true">' +
          '<span class="ts-abbr">' + esc(d.abbr) + '</span>' +
          '<span class="ts-resid">' + signed(d.resid, 1) + '</span>' +
          '<span class="ts-ctx">' + signed(d.x, 1) + ' pts · ' + signed(d.y, 0) + ' yds</span></li>';
      }).join('') + '</ol>';
    }

    return '<div class="ts-reads">' +
      '<div class="ts-read is-up"><h4>Scoring below their yards</h4>' +
      '<p>Points per game short of what their yardage margin usually buys.</p>' +
      list(by.slice(0, n), 'is-up') + '</div>' +
      '<div class="ts-read is-down"><h4>Scoring above their yards</h4>' +
      '<p>Points per game beyond what their yardage margin usually buys.</p>' +
      list(by.slice(-n).reverse(), 'is-down') + '</div>' +
      '</div>';
  }

  var chart = null;

  function render(teams) {
    var host = document.getElementById('ts-chart');
    var reads = document.getElementById('ts-reads');
    var fitNote = document.getElementById('ts-fit');
    if (!host) return;

    if (!chart) {
      chart = LogoScatter.create({
        wrap: document.getElementById('ts-chart-wrap'),
        host: host,
        axisNote: document.getElementById('ts-axis-note'),
        x: { title: 'point differential per game', symmetric: true },
        y: { title: 'yardage differential per game', symmetric: true },
        overlay: overlay,
        tip: tip,
        empty: 'Not enough games played to plot.',
        label: function (d) {
          return d.team + ': ' + signed(d.x, 1) + ' points and ' + signed(d.y, 1) +
            ' yards per game over ' + d.gp + ' games';
        },
        ariaLabel: function (pts) {
          return 'Point differential per game against yardage differential per game, ' + pts.length + ' teams.';
        },
      });
    }

    var pts = points(teams);
    var f = fit(pts);
    current = f;
    // Without a fit there is no trend to draw or measure from: say so.
    if (!f) pts = [];
    pts.forEach(function (d) { d.resid = d.x - (f.a + f.b * d.y); });
    var out = chart.render(pts);
    if (!out) return;

    if (reads) reads.innerHTML = summary(pts);
    if (fitNote) {
      fitNote.textContent = 'Trend: every 10 yards of margin per game is worth ' +
        signed(f.b * 10, 1) + ' points of margin (R² ' + f.r2.toFixed(2) + ').';
    }
  }

  window.renderYardsVsPoints = render;
})();
