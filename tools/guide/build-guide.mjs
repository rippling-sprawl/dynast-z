#!/usr/bin/env node
// Contributors' Guide & Architecture Overview — generator.
//
//   npm run guide          → tools/guide/out/dynastz-contributors-guide.pdf (+ .html)
//
// Everything except the data-flow diagrams (diagrams.mjs) and the conventions
// list below is read from the repo on each run: pages from vercel.json, API
// routes from server.py's do_* branches, schedules from .github/workflows,
// stylesheet and script scopes from their header comments. So a refresh is
// just a re-run; nothing here needs editing when a page or route is added.
//
// The output directory is gitignored and .vercelignored: the guide describes
// admin endpoints and is for contributors, not for the public CDN.
//
// Needs Playwright's Chromium (`npm i -g playwright && playwright install
// chromium`); a global install is found via `npm root -g`.

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DIAGRAMS, renderDiagram, renderLegend } from './diagrams.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT_DIR = path.join(HERE, 'out');
const OUT_PDF = path.join(OUT_DIR, 'dynastz-contributors-guide.pdf');
const OUT_HTML = path.join(OUT_DIR, 'dynastz-contributors-guide.html');

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const code = (s) => `<code>${esc(s)}</code>`;
const pad2 = (n) => String(n).padStart(2, '0');

function walk(relDir, filter) {
  const out = [];
  const abs = path.join(ROOT, relDir);
  if (!fs.existsSync(abs)) return out;
  for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.posix.join(relDir, ent.name);
    if (ent.isDirectory()) out.push(...walk(rel, filter));
    else if (!filter || filter(rel)) out.push(rel);
  }
  return out.sort();
}

function git(cmd) {
  try { return execSync(`git ${cmd}`, { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { return '?'; }
}

function truncate(s, n) {
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : s;
}

// ---------------------------------------------------------------------------
// Header comments & docstrings
// ---------------------------------------------------------------------------

// First paragraph of a file's leading `//` or `/* */` comment.
function jsCssHeader(src) {
  const t = src.replace(/^﻿/, '').trimStart();
  let body = '';
  if (t.startsWith('/*')) {
    body = t.slice(2, t.indexOf('*/') > 0 ? t.indexOf('*/') : undefined)
      .split('\n').map((l) => l.replace(/^\s*\*\s?/, '')).join('\n');
  } else if (t.startsWith('//')) {
    const lines = [];
    for (const l of t.split('\n')) {
      if (!/^\s*\/\//.test(l)) break;
      lines.push(l.replace(/^\s*\/\/\s?/, ''));
    }
    body = lines.join('\n');
  }
  body = body.replace(/={2,}/g, '').trim();
  const para = body.split(/\n\s*\n/)[0] || '';
  return truncate(para, 280);
}

function pyDocstring(src) {
  const m = src.match(/^(?:#![^\n]*\n)?(?:\s*#[^\n]*\n)*\s*(?:"""|''')([\s\S]*?)(?:"""|''')/);
  return m ? m[1].trim() : '';
}

// Python source with docstrings and comments removed, so prose that merely
// mentions a header is not mistaken for code that reads it.
const pyCode = (src) => src.replace(/("""|''')[\s\S]*?\1/g, '').replace(/#[^\n]*/g, '');

// The "what it is" line of an api/*.py docstring, minus its leading route.
function apiSummary(doc) {
  if (!doc) return '';
  const lines = doc.split('\n').map((l) => l.trim()).filter(Boolean);
  let first = lines[0].replace(/^\/api\/[\w\-/[\]]+\s*(?:—|--|-)\s*/, '');
  if (/^\/api\//.test(first) || !first) first = lines[1] || '';
  return truncate(first, 160);
}

// ---------------------------------------------------------------------------
// Pages (vercel.json + views)
// ---------------------------------------------------------------------------

const vercel = JSON.parse(read('vercel.json'));

function parseView(rel) {
  const html = read(rel);
  const title = (html.match(/<title>([^<]*)<\/title>/) || [, ''])[1]
    .replace(/&rsquo;/g, '’').replace(/&amp;/g, '&').replace(/\s*\|\s*Dynast-Z\s*$/, '');
  const css = [...html.matchAll(/href=["']\/(styles\/[^"'?]+\.css)/g)].map((m) => m[1]);
  const js = [...html.matchAll(/src=["']\/(scripts\/[^"'?]+\.js)/g)].map((m) => m[1]);
  const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
  const fns = [...inline.matchAll(/^\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
  const apis = [...new Set([...html.matchAll(/['"`](\/api\/[a-z0-9\-/]+)/g)].map((m) => m[1].replace(/\/$/, '')))];
  return { rel, title, css, js, fns, apis };
}

const VIEW_FILES = walk('views', (f) => f.endsWith('.html'));
const TEMPLATE_FILES = walk('api', (f) => f.endsWith('.html'));
const views = Object.fromEntries([...VIEW_FILES, ...TEMPLATE_FILES].map((f) => [f, parseView(f)]));

const SECTION_ORDER = ['Home & account', 'Bets', 'Odds', 'Football', 'League', 'Golf', 'Other'];
function sectionOf(url) {
  const seg = url.split('/')[1] || '';
  if (['', 'account', 'archive', 'appendix', 'acknowledgements'].includes(seg)) return 'Home & account';
  if (seg === 'bets') return 'Bets';
  if (seg === 'odds') return 'Odds';
  if (seg === 'football') return 'Football';
  if (seg === 'league' || seg === 'power-rankings') return 'League';
  if (seg === 'golf' || seg === 'season') return 'Golf';
  return 'Other';
}

const pageRoutes = vercel.rewrites
  .filter((r) => !r.source.startsWith('/api/'))
  .map((r) => {
    const dest = r.destination.replace(/^\//, '');
    const isView = dest.startsWith('views/');
    let rendered = null;
    if (!isView) {
      const m = dest.match(/^api\/([^?]+)/);
      const mod = m && ['api/' + m[1].replace(/:(\w+)/g, '[$1]') + '.py', 'api/' + m[1].split('/')[0] + '.py']
        .find((p) => exists(p.replace('[year]', '[year]')));
      rendered = mod || dest;
    }
    return { url: r.source, dest, view: isView ? dest : null, rendered, section: sectionOf(r.source) };
  });

// Assets loaded by most pages are the page "chrome"; everything else is a
// page's own scope and is what the Pages table lists.
const assetUse = {};
for (const v of Object.values(views)) for (const a of [...v.css, ...v.js]) (assetUse[a] ||= new Set()).add(v.rel);
const SHARED_THRESHOLD = Math.ceil(VIEW_FILES.length * 0.4);
const sharedAssets = Object.entries(assetUse).filter(([, s]) => s.size >= SHARED_THRESHOLD).map(([a]) => a);

// ---------------------------------------------------------------------------
// API routes (server.py is what production runs)
// ---------------------------------------------------------------------------

const serverSrc = read('server.py');
const serverLines = serverSrc.split('\n');

// loader function name -> api file, e.g. action_api -> api/action.py
const loaders = {};
for (const m of serverSrc.matchAll(/^def (\w+_api)\(\):[\s\S]*?os\.path\.join\(DATA_DIR,\s*"api",\s*"([^"]+)"\)/gm)) {
  loaders[m[1]] = 'api/' + m[2];
}

// Source of every top-level def and Handler method, so a route branch can be
// read together with the helpers it calls (auth often lives in a helper).
const serverDefs = {};
for (const m of serverSrc.matchAll(/^( {0,4})def (\w+)\([\s\S]*?(?=^ {0,4}def |^class |^if __name__|(?![\s\S]))/gm)) serverDefs[m[2]] = m[0];
const withHelpers = (body) => body + [...new Set([...body.matchAll(/\b(?:self\.)?(\w+)\(/g)].map((m) => m[1]))]
  // _json_response & co. are response plumbing (their CORS header names
  // X-User-Id), and do_* is the dispatcher itself; neither says anything about auth.
  .filter((n) => serverDefs[n] && !n.startsWith('_') && !n.startsWith('do_')).map((n) => '\n' + serverDefs[n]).join('');

function regexToRoute(rx) {
  const segs = rx.replace(/^\^/, '').replace(/\/\?\$?$|\$$/, '').replace(/\[\^\/\]\+/g, '\u0000').split('/');
  return segs.map((s, i) => {
    if (s !== '\u0000') return s;
    const prev = segs[i - 1];
    return ':' + ({ league: 'leagueId', team: 'rosterId' }[prev] || 'id');
  }).join('/');
}

const INLINE_SUMMARIES = {
  '/api/players': 'Merged dynasty player values (KTC + FantasyCalc + FantasyPros), resolved to Sleeper IDs.',
  '/api/league/:leagueId/team/:rosterId': 'One roster with player values and draft picks.',
  '/api/league/:leagueId/transactions': 'League transactions from Sleeper, kept in an incremental store.',
  '/api/league/:leagueId/teams': 'Every team in a Sleeper league.',
  '/api/league/:leagueId/schedule': 'Weekly matchups for a Sleeper league.',
  '/api/league/:leagueId/contracts': 'League rosters joined to the NFL contract sheet.',
  '/api/contracts': 'NFL contract sheet (data/nfl_contracts.json).',
  '/api/trades': 'Historical league trades (trades.json).',
  '/api/sync': "Read/write a user's saved data blobs (user_data).",
  '/api/bets': "The signed-in user's wagers; admins may act for another user.",
  '/api/users': 'Admin list of users, for the /bets/audit picker.',
  '/api/lookup': "Public read of a user's 3-ball picks by username.",
  '/api/golf/scores': 'Live or archived golf leaderboard for a tournament/year.',
  '/api/masters/scores': 'Legacy Masters leaderboard.',
  '/api/football/resolve': "Resolve uploaded draft-board rows to Sleeper player IDs (Baker's Oven).",
  '/api/auth': 'Register, sign in, password reset and other account actions.',
};

function parseServerRoutes() {
  const routes = new Map();
  let method = null;
  let cur = null; // { paths, body[] }
  const flush = () => {
    if (!cur) return;
    const body = withHelpers(cur.body.join('\n'));
    for (const p of cur.paths) {
      const r = routes.get(p) || { path: p, methods: new Set(), bodies: [], loaders: new Set() };
      r.methods.add(method);
      r.bodies.push(body);
      for (const m of body.matchAll(/\b(\w+_api)\(\)/g)) if (loaders[m[1]]) r.loaders.add(loaders[m[1]]);
      routes.set(p, r);
    }
    cur = null;
  };
  for (const line of serverLines) {
    const md = line.match(/^    def do_(GET|POST|PUT|DELETE|PATCH)\(/);
    if (md) { flush(); method = md[1]; continue; }
    // Any other method, or top-level code, ends the do_* block.
    if (/^    def |^\S/.test(line)) { flush(); method = null; continue; }
    if (!method) continue;
    const branch = line.match(/^        (?:if|elif)\b(.*)/);
    if (branch) {
      flush();
      const cond = branch[1];
      const paths = [];
      for (const m of cond.matchAll(/==\s*"(\/api\/[^"]*)"/g)) paths.push(m[1]);
      for (const m of cond.matchAll(/startswith\("(\/api\/[^"]*)"\)/g)) paths.push(m[1].replace(/\/$/, ''));
      for (const m of cond.matchAll(/re\.match\(r"(\/api\/[^"]*)"/g)) paths.push(regexToRoute(m[1]));
      if (paths.length) cur = { paths, body: [] };
      continue;
    }
    if (/^        else\b/.test(line)) { flush(); continue; }
    if (cur) cur.body.push(line);
  }
  flush();
  return [...routes.values()];
}

const apiModules = walk('api', (f) => f.endsWith('.py') && !path.basename(f).startsWith('_') && !f.includes('/_'));

function twinModule(route) {
  const base = route.replace(/^\/api\//, '').split('/:')[0];
  const cand = `api/${base}.py`;
  return exists(cand) ? cand : null;
}

const ADMIN_RX = /role["']?\)?\s*!=\s*["']admin|==\s*["']admin["']|resolve_admin|require_admin|EDIT_ROLES|role.*admin/;
const apiRoutes = parseServerRoutes().map((r) => {
  const loaded = Object.values(loaders);
  const handler = [...r.loaders][0] || (loaded.includes(twinModule(r.path)) ? twinModule(r.path) : null);
  const twin = handler ? null : twinModule(r.path);
  const modSrc = handler ? read(handler) : '';
  const text = pyCode(r.bodies.join('\n') + '\n' + modSrc);
  const ident = ADMIN_RX.test(text) ? 'admin' : /X-User-Id/.test(text) ? 'user' : '—';
  const doc = handler ? pyDocstring(modSrc) : '';
  const summary = apiSummary(doc) || INLINE_SUMMARIES[r.path] || (twin && apiSummary(pyDocstring(read(twin)))) || '';
  const order = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];
  return { path: r.path, methods: [...r.methods].sort((a, b) => order.indexOf(a) - order.indexOf(b)), handler, twin, ident, summary };
}).sort((a, b) => a.path.localeCompare(b.path));

// Which files call an endpoint: scripts (named as such, since a shared script
// like auth.js stands for every page) plus views whose own HTML has the path.
const scriptApiRefs = {};
for (const f of walk('scripts', (f) => f.endsWith('.js'))) {
  scriptApiRefs[f] = [...new Set([...read(f).matchAll(/['"`](\/api\/[a-z0-9\-/]+)/g)].map((m) => m[1].replace(/\/$/, '')))];
}
function callersFor(route) {
  const prefix = route.split('/:')[0];
  // A parameterised route is built at runtime (`/api/league/${id}/teams`), so
  // match the prefix literal plus the route's last fixed segment.
  const tail = route.includes('/:') ? route.split('/').filter((s) => s && !s.startsWith(':')).pop() : null;
  const tailRx = tail && new RegExp(`/${tail}[\`'"/?]`);
  const hits = (refs, src) => refs.some((a) => (tail ? a.startsWith(prefix) && tailRx.test(src()) : a === route || a === prefix));
  const out = [];
  for (const [f, refs] of Object.entries(scriptApiRefs)) if (hits(refs, () => read(f))) out.push(short(f));
  for (const v of Object.values(views)) if (hits(v.apis, () => read(v.rel))) out.push(v.rel.replace(/^(views|api)\//, '').replace(/\.html$/, ''));
  return out;
}

// ---------------------------------------------------------------------------
// Automated jobs (.github/workflows)
// ---------------------------------------------------------------------------

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function expand(field, lo, hi) {
  if (field === '*') return range(lo, hi);
  const out = [];
  for (const part of field.split(',')) {
    const step = part.match(/^\*\/(\d+)$/);
    if (step) { for (let i = lo; i <= hi; i += +step[1]) out.push(i); continue; }
    const r = part.match(/^(\d+)-(\d+)$/);
    if (r) { out.push(...range(+r[1], +r[2])); continue; }
    out.push(+part);
  }
  return out;
}
function range(a, b) { return Array.from({ length: b - a + 1 }, (_, i) => a + i); }

// Today's New York offset from UTC, in hours (−4 in EDT, −5 in EST).
const ET_OFFSET = (() => {
  const s = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' })
    .formatToParts(new Date()).find((p) => p.type === 'timeZoneName').value;
  return +(s.match(/GMT([+-]\d+)/) || [, -5])[1];
})();
const etClock = (h, m) => {
  const hh = ((h + ET_OFFSET) % 24 + 24) % 24;
  return `${(hh % 12) || 12}:${pad2(m)}${hh < 12 ? 'am' : 'pm'}`;
};

function describeCron(expr) {
  const [m, h, , , dow] = expr.trim().split(/\s+/);
  const mins = expand(m, 0, 59), hours = expand(h, 0, 23), days = expand(dow, 0, 6);
  const dayText = dow === '*' ? 'Daily' : days.map((d) => DAYS[d]).join(', ');
  let when;
  if (h === '*') {
    when = m.startsWith('*/') ? `every ${m.slice(2)} min` : `hourly at ${mins.map((x) => ':' + pad2(x)).join(', ')}`;
  } else if (mins.length > 2) {
    when = `every ${mins[1] - mins[0]} min, ${hours.map((x) => pad2(x) + 'h').join(' & ')} UTC (${hours.map((x) => etClock(x, 0)).join(' & ')} ET hour)`;
  } else {
    const times = hours.flatMap((hh) => mins.map((mm) => [hh, mm]));
    when = `${times.map(([hh, mm]) => `${pad2(hh)}:${pad2(mm)}`).join(', ')} UTC → ${times.map(([hh, mm]) => etClock(hh, mm)).join(', ')} ET`;
  }
  return { text: `${dayText} · ${when}`, perDay: days.map((d) => [d, mins.length * hours.length]) };
}

const sqlTables = walk('scripts/sql', (f) => f.endsWith('.sql'))
  .flatMap((f) => [...read(f).matchAll(/create table if not exists (\w+)/gi)].map((m) => m[1]));

function tablesTouched(scriptRel) {
  const src = read(scriptRel);
  let text = src;
  for (const m of src.matchAll(/^(?:from|import)\s+(\w+)/gm)) {
    const dep = `scripts/${m[1]}.py`;
    if (exists(dep)) text += '\n' + read(dep);
  }
  // A Supabase table appears as a bare quoted name or a REST query ("game_odds?…").
  // A leading slash is a third-party API path (balldontlie's /team_season_stats).
  return sqlTables.filter((t) => new RegExp(`(["']|/rest/v1/)${t}[?"']`).test(pyCode(text)));
}

const workflows = walk('.github/workflows', (f) => /\.ya?ml$/.test(f)).map((f) => {
  const src = read(f);
  const name = (src.match(/^name:\s*(.+)$/m) || [, path.basename(f)])[1].replace(/^['"]|['"]$/g, '');
  const crons = [...src.matchAll(/cron:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  const scripts = [...new Set([...src.matchAll(/python3?\s+(scripts\/[\w./-]+\.py)/g)].map((m) => m[1]))];
  const secrets = [...new Set([...src.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]))];
  // First paragraph of the file's leading comment block.
  const lead = [];
  for (const l of src.split('\n')) { if (!/^#/.test(l)) break; lead.push(l.replace(/^#\s?/, '')); }
  const summary = truncate(lead.join('\n').trim().split(/\n\s*\n/)[0] || '', 220);
  const tables = [...new Set(scripts.flatMap(tablesTouched))];
  const manual = /workflow_dispatch/.test(src);
  return { file: f, name, crons, scripts, secrets, summary, tables, manual };
});

// ---------------------------------------------------------------------------
// Stylesheets & scripts
// ---------------------------------------------------------------------------

function usedBy(asset) {
  return [...(assetUse[asset] || [])].map((v) => v.replace(/^views\//, '').replace(/\.html$/, ''));
}

const stylesheets = walk('styles', (f) => f.endsWith('.css')).map((f) => {
  const src = read(f);
  return {
    file: f,
    group: f.split('/')[1],
    lines: src.split('\n').length,
    kb: (Buffer.byteLength(src) / 1024).toFixed(1),
    tokens: (src.match(/^\s*--[\w-]+\s*:/gm) || []).length,
    header: jsCssHeader(src),
    users: usedBy(f),
  };
});

function keyFunctions(src) {
  const names = [];
  const add = (n) => { if (n && !names.includes(n)) names.push(n); };
  for (const m of src.matchAll(/^(?: {0,2})(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/gm)) add(m[1]);
  for (const m of src.matchAll(/^(?: {0,2})(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/gm)) add(m[1]);
  for (const m of src.matchAll(/^(?: {0,2})class\s+([A-Za-z_$][\w$]*)/gm)) add(m[1]);
  const globals = [...src.matchAll(/^\s*(?:window|global|globalThis)\.([A-Za-z_$][\w$]*)\s*=/gm)].map((m) => m[1]);
  return { names, globals: [...new Set(globals)] };
}

const scriptFiles = walk('scripts', (f) => f.endsWith('.js')).map((f) => {
  const src = read(f);
  const { names, globals } = keyFunctions(src);
  return {
    file: f,
    group: f.split('/').length > 2 ? f.split('/')[1] : 'tools',
    lines: src.split('\n').length,
    header: jsCssHeader(src),
    fns: names,
    globals,
    apis: scriptApiRefs[f] || [],
    users: usedBy(f),
  };
});

const pyScripts = walk('scripts', (f) => /^scripts\/[^/]+\.py$/.test(f)).map((f) => {
  const doc = pyDocstring(read(f));
  const runBy = workflows.filter((w) => w.scripts.includes(f)).map((w) => path.basename(w.file));
  return { file: f, summary: truncate(doc.split(/\n\s*\n/)[0] || '', 200), runBy };
});

// ---------------------------------------------------------------------------
// Health checks: drift between the places a route or asset must be declared
// ---------------------------------------------------------------------------

const checks = [];
{
  const routed = new Set(apiRoutes.flatMap((r) => [r.handler, r.twin]).filter(Boolean));
  for (const m of apiModules) {
    const mentioned = routed.has(m) || serverSrc.includes(`"${path.basename(m)}"`);
    if (!mentioned) checks.push(['API module not routed by server.py', `${m} exists, but server.py neither loads it nor has a route branch for it. Production dispatches through server.py, so check that this URL actually resolves on dynastz.com.`]);
  }
  const seen = {};
  for (const r of vercel.rewrites) {
    if (seen[r.source] && seen[r.source] !== r.destination) checks.push(['Duplicate vercel.json rewrite', `${r.source} → ${r.destination} can never match; the earlier rewrite → ${seen[r.source]} wins.`]);
    seen[r.source] ||= r.destination;
    const d = r.destination.replace(/^\//, '').split('?')[0];
    if (d.startsWith('views/') && !exists(d)) checks.push(['Rewrite to missing view', `${r.source} → ${d}`]);
  }
  const reachable = new Set(pageRoutes.map((p) => p.view).filter(Boolean));
  for (const v of VIEW_FILES) {
    if (!reachable.has(v) && !serverSrc.includes(v.replace(/^views\//, ''))) checks.push(['View with no route', `${v} is not the destination of any rewrite and is not referenced in server.py.`]);
  }
  for (const s of stylesheets) if (!s.users.length) checks.push(['Unused stylesheet', `${s.file} is not linked from any view or api/ template.`]);
  for (const s of scriptFiles) {
    if (!s.users.length && s.group !== 'tools') checks.push(['Unused script', `${s.file} is not loaded by any view or api/ template.`]);
  }
  for (const r of apiRoutes) if (!r.summary) checks.push(['Undocumented endpoint', `${r.path}: add a module docstring (or a summary in build-guide.mjs INLINE_SUMMARIES).`]);
}

// ---------------------------------------------------------------------------
// Conventions (hand-written: these are rules, not facts a parser can find)
// ---------------------------------------------------------------------------

const CONVENTIONS = [
  ['A new route goes in two places', `Production runs ${code('server.py')} as a single Python function. A new page or endpoint needs a ${code('vercel.json')} rewrite <em>and</em> a branch in ${code('Handler.do_GET/POST/PUT/DELETE')}. For an endpoint in ${code('api/foo.py')}, add a lazy loader like ${code('defense_vs_players_api()')}. A file in ${code('api/')} that server.py doesn't load is a 404 in production.`],
  ['Never commit asset hashes', `On every deploy, ${code('build.py')} appends ${code('?v=<hash8>')} to each ${code('/styles')} and ${code('/scripts')} reference (they are cached as immutable). Source HTML stays unversioned. ${code('python3 build.py --check')} fails if a hash got into the source; ${code('--strip')} removes one left by a stray local run.`],
  ['Colors come from theme tokens', `${code('styles/base/theme.css')} is the only place a color is defined: dark on ${code(':root')}, light on ${code('[data-theme="light"]')}. Other stylesheets use the tokens. SVG and canvas charts read them through ${code('Theme.color()')} and redraw on the ${code('themechange')} event. Heat maps have their own ${code('--heat-*')} tokens.`],
  ['Python is stdlib-only', `${code('pyproject.toml')} has an empty dependency list on purpose. Scripts shell out to ${code('curl')}, and the Actions workflows have no install step. Adding a package breaks every scheduled job.`],
  ['Fast-changing data lives in Supabase', `Data that changes hourly or weekly (game bundles, pools, the Action book, team builds) is upserted to Supabase. Pages show it on their next request, with no commit or deploy. Data that changes slowly is committed pretty-printed under ${code('data/')} and compacted at deploy.`],
  ['Identity is a header, roles are server-side', `The client sends ${code('X-User-Id')}. The server looks up ${code('users')} and checks ${code('status')} and ${code('role')} (user &lt; editor &lt; admin) before any write that needs them. Never trust a role sent by the client.`],
  ['Underscore files are libraries', `${code('api/_http.py')}, ${code('api/_action/')}, ${code('api/_pickem/')} and ${code('api/_survivor/')} are bundled with the functions but are never routed.`],
  ['Scheduled jobs need commits', 'GitHub turns off scheduled workflows after 60 days with no commits. That is fine in the offseason; during the season, keep an eye on it. Each job is idempotent, so a late or repeated run does no harm.'],
  ['Run it locally', `${code('python3 server.py')} → http://localhost:8000. It serves the same routes production does, with no-store on views, styles and scripts so edits show up immediately. ${code('.env')} holds ${code('SUPABASE_URL')} / ${code('SUPABASE_KEY')}.`],
];

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

const short = (f) => f.replace(/^(styles|scripts)\//, '');
const list = (arr, max = 8) => {
  if (!arr.length) return '<span class="muted">—</span>';
  const shown = arr.slice(0, max).map((x) => `<span class="chip">${esc(x)}</span>`).join(' ');
  return arr.length > max ? `${shown} <span class="muted">+${arr.length - max} more</span>` : shown;
};

function sectionPages() {
  const bySection = {};
  for (const p of pageRoutes) (bySection[p.section] ||= []).push(p);
  const shared = sharedAssets.sort();
  let html = `<p>There are ${pageRoutes.length} clean URLs, mapped by ${code('vercel.json')} rewrites to ${VIEW_FILES.length} view templates in ${code('views/')}. Most pages are static HTML: they load data with ${code('fetch()')} from ${code('/api/*')} or ${code('/data/*.json')} and render it in the browser. Pages whose view column names an ${code('api/')} file are rendered on the server.</p>
  <h3>Anatomy of a page</h3>
  <p>${code('theme.js')} loads first in ${code('<head>')} so the theme is set before first paint. Then come the shared chrome assets, which ${SHARED_THRESHOLD}+ pages load (they are left out of the tables below):</p>
  <p>${shared.map((a) => `<span class="chip">${esc(short(a))}</span>`).join(' ')}</p>
  <p>Next come the page's own component and primary assets, and finally an inline ${code('<script>')} that wires up the page. Its top-level functions are listed in the <em>Inline functions</em> column.</p>`;
  for (const sec of SECTION_ORDER) {
    const rows = bySection[sec];
    if (!rows) continue;
    html += `<h3>${esc(sec)}</h3><table class="pages"><thead><tr><th>URL</th><th>View / title</th><th>Page-specific CSS &amp; JS</th><th>Inline functions</th></tr></thead><tbody>`;
    for (const p of rows) {
      const v = p.view && views[p.view];
      const own = v ? [...v.css, ...v.js].filter((a) => !shared.includes(a)).map(short) : [];
      html += `<tr><td>${code(p.url)}</td><td>${v ? `${code(p.view.replace(/^views\//, ''))}<div class="muted">${esc(v.title)}</div>` : `<span class="tag">rendered</span> ${code(p.rendered)}`}</td><td>${list(own, 10)}</td><td class="small">${v ? truncate(v.fns.join(', '), 170) || '—' : '—'}</td></tr>`;
    }
    html += '</tbody></table>';
  }
  html += `<h3>Redirects</h3><table><thead><tr><th>From</th><th>To</th><th>Status</th></tr></thead><tbody>${vercel.redirects.map((r) =>
    `<tr><td>${code(r.source)}${r.has ? ' <span class="muted">(with ?' + esc(r.has[0].key) + ')</span>' : ''}</td><td>${code(r.destination)}</td><td>${r.statusCode}</td></tr>`).join('')}</tbody></table>`;
  html += `<h3>Cache headers</h3><table><thead><tr><th>Path pattern</th><th>Cache-Control</th></tr></thead><tbody>${vercel.headers.map((h) =>
    `<tr><td>${code(h.source)}</td><td>${code(h.headers.find((x) => x.key === 'Cache-Control')?.value || '')}</td></tr>`).join('')}</tbody></table>`;
  return html;
}

function sectionApi() {
  const supa = sqlTables;
  let html = `<p>All ${apiRoutes.length} endpoints below are dispatched by ${code('server.py')}. In the <em>Handler</em> column, an ${code('api/*.py')} module means server.py loads it lazily and delegates to it. <em>inline</em> means the logic lives in server.py itself. A <em>twin</em> file in ${code('api/')} mirrors that logic for standalone use but is not what production runs.</p>
  <p class="small"><strong>Identity</strong>: <em>—</em> = public · <em>user</em> = reads ${code('X-User-Id')} · <em>admin</em> = some method or action is limited to an active admin (or editor). That may be the whole endpoint, or only acting on another user's data. <strong>Called by</strong> lists the scripts (${code('.js')}) and the views whose own HTML reference the path. For a shared script like ${code('base/auth.js')}, that means every page that loads it.</p>
  <table class="api"><thead><tr><th>Route</th><th>Methods</th><th>Handler</th><th>Identity</th><th>Purpose</th><th>Called by</th></tr></thead><tbody>`;
  for (const r of apiRoutes) {
    const handler = r.handler ? code(r.handler) : `<span class="muted">inline</span>${r.twin ? `<div class="muted small">twin: ${esc(r.twin)}</div>` : ''}`;
    html += `<tr><td>${code(r.path)}</td><td>${r.methods.map((m) => `<span class="m m-${m}">${m}</span>`).join(' ')}</td><td>${handler}</td><td>${esc(r.ident)}</td><td class="small">${esc(r.summary)}</td><td>${list(callersFor(r.path), 4)}</td></tr>`;
  }
  html += `</tbody></table>
  <h3>Supabase tables</h3><p>Schemas live in ${code('scripts/sql/*.sql')} (run once, by hand, in the Supabase SQL editor). Two older tables, ${code('users')} and ${code('user_data')}, were created before the SQL folder existed; ${code('users_auth.sql')} alters ${code('users')}.</p>
  <p>${supa.map((t) => `<span class="chip">${esc(t)}</span>`).join(' ')} <span class="chip">users</span> <span class="chip">user_data</span></p>`;
  return html;
}

function sectionJobs() {
  const offsetName = ET_OFFSET === -4 ? 'EDT, UTC−4' : 'EST, UTC−5';
  let html = `<p>Scheduled work runs on GitHub Actions. None of these workflows commit anything: each one reads and writes Supabase with ${code('SUPABASE_URL')}/${code('SUPABASE_KEY')}, and has only ${code('contents: read')} permission. GitHub cron runs in UTC, and its timing is best-effort: runs can be minutes to hours late and are sometimes dropped. That is why most jobs avoid :00, are scheduled at several hours, and decide in the script itself whether there is anything to do. ET times below use today's offset (${offsetName}).</p>
  <table class="jobs"><thead><tr><th>Workflow</th><th>Schedule</th><th>Runs</th><th>Touches tables</th><th>Secrets</th></tr></thead><tbody>`;
  for (const w of workflows) {
    html += `<tr><td><strong>${esc(w.name)}</strong><div>${code(path.basename(w.file))}</div><div class="muted small">${esc(w.summary)}</div></td>
      <td class="small">${w.crons.map((c) => `<div>${code(c)}<br>${esc(describeCron(c).text)}</div>`).join('')}${w.manual ? '<div class="muted">+ manual dispatch</div>' : ''}</td>
      <td>${w.scripts.map((s) => code(s.replace(/^scripts\//, ''))).join('<br>')}</td><td>${list(w.tables, 6)}</td><td class="small">${w.secrets.map(esc).join('<br>')}</td></tr>`;
  }
  html += '</tbody></table>';

  // Runs per weekday, so a contributor can see at a glance what fires on a Tuesday.
  html += `<h3>Week at a glance: scheduled runs per day</h3><table class="matrix"><thead><tr><th>Workflow</th>${DAYS.map((d) => `<th>${d}</th>`).join('')}</tr></thead><tbody>`;
  for (const w of workflows) {
    const counts = Array(7).fill(0);
    for (const c of w.crons) for (const [d, n] of describeCron(c).perDay) counts[d] += n;
    const max = Math.max(...counts, 1);
    html += `<tr><td>${esc(w.name)}</td>${counts.map((n) => `<td class="cell" style="--a:${n ? 0.15 + 0.6 * (n / max) : 0}">${n || ''}</td>`).join('')}</tr>`;
  }
  html += `</tbody></table><p class="small muted">Counts are UTC days. The live loop starts every hour but exits within seconds unless a game is less than 15 minutes away; while a game is live it sweeps every 30 s.</p>
  <h3>On every deploy</h3><p>Vercel runs ${code('python3 build.py')} (${code('vercel.json')} → ${code('buildCommand')}), which adds content hashes to asset URLs and compacts ${code('data/*.json')}. Nothing else runs at build time.</p>`;

  html += `<h3>Manual &amp; local pipelines (${code('scripts/*.py')})</h3><p>Everything not in the table above is run by hand. Most of these scripts write a committed snapshot under ${code('data/')} or push to an admin endpoint.</p>
  <table class="py"><thead><tr><th>Script</th><th>Purpose (docstring)</th><th>Scheduled by</th></tr></thead><tbody>${pyScripts.map((s) =>
    `<tr><td>${code(s.file.replace(/^scripts\//, ''))}</td><td class="small">${esc(s.summary)}</td><td>${s.runBy.length ? s.runBy.map(code).join('<br>') : '<span class="muted">manual</span>'}</td></tr>`).join('')}</tbody></table>`;
  return html;
}

function sectionFlows() {
  return `<p>Each diagram follows one feature's data from its source to the page that shows it. Box colors are the same in every diagram:</p><p class="legend">${renderLegend()}</p>` +
    DIAGRAMS.map((d, i) => `<figure class="diagram"><figcaption><span class="num">${i + 1}</span>${esc(d.title)}</figcaption>${renderDiagram(d)}<p class="small">${esc(d.caption)}</p></figure>`).join('');
}

const GROUP_NOTES = {
  base: 'Loaded by (nearly) every page: tokens, layout, chrome.',
  components: 'Reusable widgets shared by a few pages.',
  primary: 'One feature or page family each.',
  style: 'Scoped visual systems (heat maps, score colors).',
  football: 'Styles for templates rendered on the server (api/_action/).',
  tools: 'Not loaded by DynastZ pages (e.g. the Odds Recorder bookmarklet, which runs inside a sportsbook tab).',
};

function sectionCss() {
  const groups = [...new Set(stylesheets.map((s) => s.group))];
  let html = `<p>There are ${stylesheets.length} stylesheets, ${stylesheets.reduce((a, s) => a + s.lines, 0).toLocaleString()} lines in all. ${code('theme.css')} defines ${stylesheets.find((s) => s.file.endsWith('base/theme.css'))?.tokens ?? '?'} custom properties, covering both themes. The scope of each file comes from its header comment; files without one show only <em>Used by</em>.</p>`;
  for (const g of groups) {
    html += `<h3>${code('styles/' + g + '/')} <span class="muted small">— ${esc(GROUP_NOTES[g] || '')}</span></h3><table class="assets"><thead><tr><th>File</th><th>Size</th><th>Scope</th><th>Used by</th></tr></thead><tbody>`;
    for (const s of stylesheets.filter((x) => x.group === g)) {
      html += `<tr><td>${code(short(s.file))}</td><td class="small nowrap">${s.lines} lines<br>${s.kb} KB${s.tokens ? `<br>${s.tokens} tokens` : ''}</td><td class="small">${esc(s.header) || '<span class="muted">—</span>'}</td><td>${s.users.length >= SHARED_THRESHOLD ? `<span class="tag">${s.users.length} pages</span>` : list(s.users, 6)}</td></tr>`;
    }
    html += '</tbody></table>';
  }
  return html;
}

function sectionJs() {
  const groups = [...new Set(scriptFiles.map((s) => s.group))];
  let html = `<p>There are ${scriptFiles.length} browser scripts. They are classic ${code('<script>')} files with no bundler or modules, so they share the global scope, and a script must load before any script that uses it. <em>Key functions</em> are the top-level declarations; <em>globals</em> are the names a file attaches to ${code('window')} for other files to use.</p>`;
  for (const g of groups) {
    html += `<h3>${code('scripts/' + (g === 'tools' ? '' : g + '/'))} <span class="muted small">— ${esc(GROUP_NOTES[g] || '')}</span></h3><table class="assets js"><thead><tr><th>File</th><th>Scope</th><th>Key functions</th><th>Used by</th></tr></thead><tbody>`;
    for (const s of scriptFiles.filter((x) => x.group === g)) {
      const fnText = s.fns.length ? truncate(s.fns.slice(0, 14).join(', '), 240) + (s.fns.length > 14 ? ` <span class="muted">(+${s.fns.length - 14})</span>` : '') : '<span class="muted">—</span>';
      html += `<tr><td>${code(short(s.file))}<div class="muted small">${s.lines} lines</div></td><td class="small">${esc(s.header) || '<span class="muted">—</span>'}${s.apis.length ? `<div class="small">API: ${s.apis.map(code).join(' ')}</div>` : ''}</td><td class="small mono">${fnText}${s.globals.length ? `<div class="small">globals: ${s.globals.slice(0, 6).map(code).join(' ')}${s.globals.length > 6 ? ` <span class="muted">+${s.globals.length - 6}</span>` : ''}</div>` : ''}</td><td>${s.users.length >= SHARED_THRESHOLD ? `<span class="tag">${s.users.length} pages</span>` : list(s.users, 5)}</td></tr>`;
    }
    html += '</tbody></table>';
  }
  return html;
}

function sectionChecks() {
  if (!checks.length) return '<p>No drift found.</p>';
  return `<p>These are mismatches between places that are supposed to agree. They are generated on each run, so this list shrinks as they get fixed. Not every item is a bug; for example, a view may be kept on purpose for a link that's coming back.</p>
  <table><thead><tr><th>Check</th><th>Finding</th></tr></thead><tbody>${checks.map(([k, v]) => `<tr><td class="nowrap">${esc(k)}</td><td class="small">${esc(v)}</td></tr>`).join('')}</tbody></table>`;
}

function sectionStack() {
  const counts = [
    [pageRoutes.length, 'page URLs'], [apiRoutes.length, 'API routes'], [workflows.length, 'scheduled workflows'],
    [stylesheets.length, 'stylesheets'], [scriptFiles.length, 'browser scripts'], [sqlTables.length + 2, 'Supabase tables'],
  ];
  return `<div class="stats">${counts.map(([n, l]) => `<div><b>${n}</b><span>${l}</span></div>`).join('')}</div>
  <table class="stack"><tbody>
    <tr><th>Hosting</th><td>Vercel, <strong>dynastz.com</strong>. A static CDN serves ${code('views/ styles/ scripts/ data/ assets/')}, and one Python function runs ${code('server.py')}.</td></tr>
    <tr><th>Front end</th><td>Hand-written HTML views, plain CSS (with a token theme layer) and plain JavaScript. No framework, no bundler, no npm dependencies at runtime.</td></tr>
    <tr><th>Back end</th><td>${code('server.py')} (stdlib ${code('http.server')}) plus ${code('api/*.py')} modules it loads lazily. The same file is the local dev server.</td></tr>
    <tr><th>Database</th><td>Supabase Postgres, accessed over its REST API from server-side code only.</td></tr>
    <tr><th>Data sources</th><td>Sleeper · KeepTradeCut · FantasyCalc · FantasyPros · balldontlie (NFL) · nflverse · Over The Cap · Action Network · masters.com · sportsbook pages (via the Odds Recorder).</td></tr>
    <tr><th>Automation</th><td>GitHub Actions cron (see <a href="#jobs">Automated jobs</a>) and local Python CLIs in ${code('scripts/')}.</td></tr>
  </tbody></table>
  <h3>Repository map</h3>
  <table class="stack"><tbody>
    <tr><th>${code('views/')}</th><td>Page templates by family: home, bets, odds, football, league, golf.</td></tr>
    <tr><th>${code('styles/')}</th><td>${code('base/')} (on every page) · ${code('components/')} · ${code('primary/')} (per feature) · ${code('style/')} · ${code('football/')}</td></tr>
    <tr><th>${code('scripts/')}</th><td>Browser JS in ${code('base/ components/ primary/ style/')}. Also Python pipelines (${code('*.py')}) and SQL schemas (${code('sql/')}). <strong>Note:</strong> the whole folder is publicly served under ${code('/scripts/')}.</td></tr>
    <tr><th>${code('api/')}</th><td>Endpoint modules plus ${code('_*')} libraries (${code('_http')}, ${code('_action')}, ${code('_pickem')}, ${code('_survivor')}).</td></tr>
    <tr><th>${code('data/')}</th><td>Committed JSON/CSV snapshots, served from ${code('/data/')}. ${code('data/imports/')} is not deployed.</td></tr>
    <tr><th>${code('assets/')}</th><td>Images, icons, and Action Network artwork (content-addressed).</td></tr>
    <tr><th>${code('cache/')}</th><td>Local TTL cache for server.py (on Vercel it is ${code('/tmp/dynast-z-cache')}). Gitignored.</td></tr>
    <tr><th>${code('docs/')}</th><td>Feature write-ups (odds, pick'em, survivor, Baker's Oven/Buns, auth…). Read these before changing a feature.</td></tr>
    <tr><th>${code('tools/guide/')}</th><td>This guide's generator. Run ${code('npm run guide')}.</td></tr>
  </tbody></table>
  <h3 id="conventions">Conventions every contributor should know</h3>
  <ol class="rules">${CONVENTIONS.map(([t, d]) => `<li><strong>${esc(t)}.</strong> ${d}</li>`).join('')}</ol>`;
}

const SECTIONS = [
  ['start', 'Start here', sectionStack],
  ['pages', 'Pages & URLs', sectionPages],
  ['api', 'API routes', sectionApi],
  ['jobs', 'Automated jobs', sectionJobs],
  ['flows', 'Data flows', sectionFlows],
  ['css', 'Stylesheets', sectionCss],
  ['js', 'JavaScript', sectionJs],
  ['checks', 'Health checks', sectionChecks],
];

const commit = git('rev-parse --short HEAD');
const branch = git('rev-parse --abbrev-ref HEAD');
const dirty = git('status --porcelain') ? ' (uncommitted changes)' : '';
const generated = new Date().toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short', timeZone: 'America/New_York' });

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>DynastZ Contributors' Guide</title>
<style>${fs.readFileSync(path.join(HERE, 'guide.css'), 'utf8')}</style></head><body>
<section class="cover">
  <div class="brand">DYNAST-Z</div>
  <h1>Contributors’ Guide<br><span>&amp; Architecture Overview</span></h1>
  <p class="meta">Generated ${esc(generated)} ET · ${esc(branch)} @ ${esc(commit)}${esc(dirty)}</p>
  <nav class="toc"><h2>Contents</h2><ol>${SECTIONS.map(([id, t]) => `<li><a href="#${id}">${esc(t)}</a></li>`).join('')}</ol></nav>
  <p class="note">Generated from the repository by <code>npm run guide</code>. Do not edit this PDF; change the source or <code>tools/guide/</code> and re-run.<br>Internal document. It describes admin endpoints and is never committed or deployed.</p>
</section>
${SECTIONS.map(([id, t, fn], i) => `<section class="chapter" id="${id}"><h2><span class="num">${i + 1}</span>${esc(t)}</h2>${fn()}</section>`).join('\n')}
</body></html>`;

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(OUT_HTML, html);

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try { return require('playwright'); } catch { /* fall through to global */ }
  try {
    const globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return require(path.join(globalRoot, 'playwright'));
  } catch {
    console.error('Playwright not found. Install it with:  npm i -g playwright && playwright install chromium');
    console.error(`The HTML version was still written to ${path.relative(ROOT, OUT_HTML)}`);
    process.exit(1);
  }
}

const { chromium } = loadPlaywright();
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: 'load' });
  await page.pdf({
    path: OUT_PDF,
    format: 'Letter',
    printBackground: true,
    margin: { top: '0.55in', bottom: '0.6in', left: '0.5in', right: '0.5in' },
    displayHeaderFooter: true,
    headerTemplate: '<div></div>',
    footerTemplate: `<div style="font:8px -apple-system,Segoe UI,sans-serif;color:#8a919c;width:100%;padding:0 0.5in;display:flex;justify-content:space-between">
      <span>DynastZ Contributors’ Guide · ${esc(commit)}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
  });
} finally {
  await browser.close();
}

console.log(`Guide written: ${path.relative(ROOT, OUT_PDF)}`);
console.log(`  ${pageRoutes.length} pages · ${apiRoutes.length} API routes · ${workflows.length} workflows · ${stylesheets.length} css · ${scriptFiles.length} js · ${DIAGRAMS.length} diagrams`);
if (checks.length) console.log(`  ${checks.length} health-check finding(s) — see the last section`);
