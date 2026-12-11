// Data-flow diagrams for the Contributors' Guide.
//
// These are written by hand, not derived: a flow is a statement about what the
// system means, which no parser can recover. When a flow changes, edit its spec
// here and re-run `npm run guide`.
//
// House rule, enforced by renderDiagram(): at most 6 boxes and 6 connectors per
// diagram. If a flow needs more, it is two flows.
//
// Layout is a 3-column grid; `at: [col, row]` places a box. Keep horizontal
// edge labels short (about 12 characters): they sit in the 90px gap between
// boxes. Vertical and diagonal labels have room for more.

const MAX_BOXES = 6;
const MAX_EDGES = 6;

const COL_X = [120, 370, 620];
const ROW_SPACING = 124;
const TOP = 46;
const BOX_W = 176;
const BOX_H = 60;
const WIDTH = 740;

// Box kinds, colored consistently across every diagram (see the legend).
export const KINDS = {
  client:   { label: 'Browser / page',       fill: '#e8f0fe', stroke: '#3b6fd8' },
  vercel:   { label: 'Vercel / server.py',   fill: '#eceaf8', stroke: '#5b4fc4' },
  job:      { label: 'Script or job',        fill: '#fdf1e3', stroke: '#d0821f' },
  store:    { label: 'Supabase table',       fill: '#e5f5ea', stroke: '#2e8b4e' },
  file:     { label: 'Repo file / snapshot', fill: '#f1f2f4', stroke: '#7a828e' },
  external: { label: 'Third-party source',   fill: '#fdecec', stroke: '#c8473f' },
};

export const DIAGRAMS = [
  {
    id: 'request-path',
    title: 'Request path: how any URL is served',
    caption: 'Vercel serves files straight off the CDN. Every /api/* call goes to one Python function, server.py, which loads the matching api/*.py module only when it is first needed.',
    nodes: [
      { id: 'b',   at: [0, 0], kind: 'client',   label: 'Browser',            sub: 'views/*.html\n+ scripts/*.js' },
      { id: 'e',   at: [1, 0], kind: 'vercel',   label: 'Vercel edge',        sub: 'vercel.json rewrites,\nredirects, cache headers' },
      { id: 'cdn', at: [2, 0], kind: 'file',     label: 'Static CDN',         sub: 'views · styles · scripts\ndata · assets' },
      { id: 'py',  at: [1, 1], kind: 'vercel',   label: 'server.py',          sub: 'Handler.do_GET / POST\n/ PUT / DELETE' },
      { id: 'mod', at: [0, 1], kind: 'vercel',   label: 'api/*.py modules',   sub: 'lazy importlib loaders\n(+ api/_* libraries)' },
      { id: 'sb',  at: [2, 1], kind: 'store',    label: 'Supabase',           sub: 'Postgres via REST\n(service key, server-side)' },
    ],
    edges: [
      { from: 'b',  to: 'e',   label: 'clean URL' },
      { from: 'e',  to: 'cdn', label: 'page/asset' },
      { from: 'e',  to: 'py',  label: '/api/* and\nrendered pages' },
      { from: 'py', to: 'mod', label: 'import' },
      { from: 'py', to: 'sb',  label: 'REST' },
    ],
  },
  {
    id: 'deploy',
    title: 'Deploy & automation',
    caption: 'A push to main does two separate things: Vercel rebuilds the site, and GitHub keeps the scheduled workflows alive (GitHub turns them off after 60 days with no commits).',
    nodes: [
      { id: 'dev', at: [0, 0], kind: 'client', label: 'Developer',       sub: 'git push main' },
      { id: 'gh',  at: [1, 0], kind: 'file',   label: 'GitHub repo',     sub: 'source of truth\nfor code + data/*.json' },
      { id: 'bld', at: [2, 0], kind: 'job',    label: 'Vercel build',    sub: 'python3 build.py\n?v=hash · compact JSON' },
      { id: 'act', at: [1, 1], kind: 'job',    label: 'GitHub Actions',  sub: 'scheduled workflows\n(see Automated jobs)' },
      { id: 'cdn', at: [2, 1], kind: 'file',   label: 'Static CDN',      sub: '/styles /scripts immutable\nHTML + /data no-cache' },
      { id: 'fn',  at: [0, 1], kind: 'vercel', label: 'Python function', sub: 'server.py + api/**' },
    ],
    edges: [
      { from: 'dev', to: 'gh',  label: 'push' },
      { from: 'gh',  to: 'bld', label: 'webhook' },
      { from: 'bld', to: 'cdn', label: 'static output' },
      { from: 'bld', to: 'fn',  label: 'bundle λ' },
      { from: 'gh',  to: 'act', label: 'cron / dispatch' },
    ],
  },
  {
    id: 'dynasty-values',
    title: 'Dynasty player values (Trade Calculator, Scout, Rosters)',
    caption: 'server.py ranks players within each source, averages the percentiles and maps the result to a 0–100 value. Results are cached in cache/ for 36 h; the CDN keeps /api/players for 6 h.',
    nodes: [
      { id: 'ktc', at: [0, 0], kind: 'external', label: 'KeepTradeCut',  sub: 'scraped rankings HTML' },
      { id: 'fc',  at: [1, 0], kind: 'external', label: 'FantasyCalc',   sub: 'values API' },
      { id: 'fp',  at: [2, 0], kind: 'file',     label: 'data/fp.json',  sub: 'fetch_fp.py (manual)' },
      { id: 'sl',  at: [0, 1], kind: 'external', label: 'Sleeper API',   sub: 'player IDs · rookies' },
      { id: 'py',  at: [1, 1], kind: 'vercel',   label: 'server.py',     sub: 'merge_players()\n/api/players' },
      { id: 'pg',  at: [2, 1], kind: 'client',   label: 'Value pages',   sub: 'trade-calculator\nscout · rosters · team' },
    ],
    edges: [
      { from: 'ktc', to: 'py', label: 'values' },
      { from: 'fc',  to: 'py', label: 'values' },
      { from: 'fp',  to: 'py', label: 'values' },
      { from: 'sl',  to: 'py', label: 'resolve' },
      { from: 'py',  to: 'pg', label: 'JSON' },
    ],
  },
  {
    id: 'league',
    title: 'Sleeper leagues & Power Rankings',
    caption: 'League views are built on request from Sleeper and cached for 1 h. The Power Rankings deck is versioned in Supabase, and a PUT made from an out-of-date version gets a 409.',
    nodes: [
      { id: 'sl',  at: [0, 0], kind: 'external', label: 'Sleeper API',               sub: 'league · rosters · picks\nmatchups · transactions' },
      { id: 'py',  at: [1, 0], kind: 'vercel',   label: 'server.py',                 sub: '/api/league/:id/*\nteams · team · schedule…' },
      { id: 'pg',  at: [2, 0], kind: 'client',   label: 'League pages',              sub: '/league/:id/scout · rosters…\n+ /power-rankings' },
      { id: 'ct',  at: [0, 1], kind: 'file',     label: 'data/nfl_contracts.json',   sub: 'fetch_nfl_contracts.py\n(Over The Cap)' },
      { id: 'pr',  at: [1, 1], kind: 'vercel',   label: '/api/power-rankings',       sub: 'GET deck · admin PUT\n(versioned)' },
      { id: 'sb',  at: [2, 1], kind: 'store',    label: 'power_rankings',            sub: '+ power_rankings_history' },
    ],
    edges: [
      { from: 'sl', to: 'py', label: 'fetch' },
      { from: 'ct', to: 'py', label: 'contracts' },
      { from: 'py', to: 'pg', label: 'JSON' },
      { from: 'pg', to: 'pr', label: 'deck', both: true },
      { from: 'pr', to: 'sb', label: 'read/write', both: true },
    ],
  },
  {
    id: 'nfl-games',
    title: 'NFL game data (balldontlie → Supabase)',
    caption: 'Nothing here is committed. Game bundles and the tables built from them sit in Supabase, so a page shows new data on its next request, with no deploy.',
    nodes: [
      { id: 'bdl', at: [0, 0], kind: 'external', label: 'balldontlie API',   sub: 'games · odds · props\nbox scores · plays' },
      { id: 'rf',  at: [1, 0], kind: 'job',      label: 'bdl_refresh.py',    sub: '*/15 sweep +\nhourly live loop' },
      { id: 'go',  at: [2, 0], kind: 'store',    label: 'game_odds',         sub: 'one bundle per game' },
      { id: 'bl',  at: [2, 1], kind: 'job',      label: 'Weekly/daily builders', sub: 'defense_vs_players\nquarter_splits · team_context' },
      { id: 'dt',  at: [1, 1], kind: 'store',    label: 'Derived tables',    sub: 'one row per team\n(+ team_season_stats)' },
      { id: 'api', at: [0, 1], kind: 'vercel',   label: 'server.py /api/*',  sub: 'game-odds · defense-vs-players\nquarter-splits · projections' },
    ],
    edges: [
      { from: 'bdl', to: 'rf',  label: 'pull' },
      { from: 'rf',  to: 'go',  label: 'publish' },
      { from: 'go',  to: 'bl',  label: 'box scores' },
      { from: 'bl',  to: 'dt',  label: 'rebuild' },
      { from: 'dt',  to: 'api', label: 'PK read' },
      { from: 'go',  to: 'api', label: 'bundle / index' },
    ],
  },
  {
    id: 'pools',
    title: "Pick 'Em & Survivor pools",
    caption: 'Lines are frozen at the Tuesday 3 am ET deadline and games are graded as they go final. Before kickoff, a reader sees only their own picks; anonymous readers see names anonymised.',
    nodes: [
      { id: 'bdl', at: [0, 0], kind: 'external', label: 'balldontlie /odds', sub: 'spreads · finals' },
      { id: 'cap', at: [1, 0], kind: 'job',      label: 'pickem_capture.py', sub: 'freeze Tue 3am ET\ngrade at :07 / :37' },
      { id: 'sb',  at: [2, 0], kind: 'store',    label: 'Supabase',          sub: 'pickem_games · pickem_picks\nsurvivor_picks' },
      { id: 'api', at: [2, 1], kind: 'vercel',   label: '/api/pickem · /api/survivor', sub: '+ -standings (points only)' },
      { id: 'pg',  at: [1, 1], kind: 'client',   label: 'Pool pages',        sub: 'pickem.js · survivor.js\n(+ *-api.js)' },
    ],
    edges: [
      { from: 'bdl', to: 'cap', label: 'lines' },
      { from: 'cap', to: 'sb',  label: 'freeze/grade' },
      { from: 'api', to: 'sb',  label: 'read/write', both: true },
      { from: 'pg',  to: 'api', label: 'PUT week', both: true },
    ],
  },
  {
    id: 'odds',
    title: 'Sportsbook odds (/odds)',
    caption: 'Odds are captured by hand: the Recorder bookmarklet runs inside a sportsbook tab, and local parsers turn its bundle into committed /data snapshots. data/imports/ is kept out of the deploy.',
    nodes: [
      { id: 'bk',  at: [0, 0], kind: 'external', label: 'Sportsbook tab',     sub: 'FanDuel · DraftKings\ntheScore' },
      { id: 'rec', at: [1, 0], kind: 'job',      label: 'Odds Recorder',      sub: 'scripts/odds-recorder.js\n(bookmarklet)' },
      { id: 'imp', at: [2, 0], kind: 'file',     label: 'data/imports/',      sub: 'raw bundle\n(not deployed)' },
      { id: 'prs', at: [2, 1], kind: 'job',      label: 'parse_*.py',         sub: '*_import · *_outrights\n(local CLI)' },
      { id: 'dat', at: [1, 1], kind: 'file',     label: 'data/*.json',        sub: 'dk · fd · score/\noutrights' },
      { id: 'pg',  at: [0, 1], kind: 'client',   label: '/odds page',         sub: 'fetches /data/*.json' },
    ],
    edges: [
      { from: 'bk',  to: 'rec', label: 'page JSON' },
      { from: 'rec', to: 'imp', label: 'copy' },
      { from: 'imp', to: 'prs', label: 'parse' },
      { from: 'prs', to: 'dat', label: 'write' },
      { from: 'dat', to: 'pg',  label: 'deploy' },
    ],
  },
  {
    id: 'action',
    title: 'Action Network book & ledger',
    caption: 'The data goes out with an admin PUT; the artwork (assets/action/, content-addressed) goes out with a deploy. api/action.py renders each slate per request and sends an ETag.',
    nodes: [
      { id: 'an',  at: [0, 0], kind: 'external', label: 'Action Network API',  sub: 'your tracked picks' },
      { id: 'ft',  at: [1, 0], kind: 'job',      label: 'fetch_action_network.py', sub: 'local → cache/an_picks.json' },
      { id: 'bd',  at: [2, 0], kind: 'job',      label: 'build_action*.py',    sub: 'page models + artwork\n--push' },
      { id: 'in',  at: [2, 1], kind: 'vercel',   label: 'PUT /api/action-ingest', sub: '/api/action-ledger\n(admin only)' },
      { id: 'tb',  at: [1, 1], kind: 'store',    label: 'action_pages',        sub: 'slug → model + etag' },
      { id: 'pg',  at: [0, 1], kind: 'client',   label: '/football/action/*',  sub: '+ /football/action-ledger' },
    ],
    edges: [
      { from: 'an', to: 'ft', label: 'export' },
      { from: 'ft', to: 'bd', label: 'shape' },
      { from: 'bd', to: 'in', label: 'push' },
      { from: 'in', to: 'tb', label: 'replace' },
      { from: 'tb', to: 'pg', label: 'render' },
    ],
  },
  {
    id: 'accounts',
    title: 'Accounts, sync & bet tracker',
    caption: 'The client sends X-User-Id and the server checks it against users (active flag, role: user < editor < admin). Saved picks go to user_data and wagers go to bets.',
    nodes: [
      { id: 'cl', at: [0, 0], kind: 'client', label: 'Browser',          sub: 'auth.js · sync.js\nbets-api.js' },
      { id: 'py', at: [1, 0], kind: 'vercel', label: 'server.py',        sub: '/api/auth · /api/sync\n/api/bets · /api/users' },
      { id: 'us', at: [2, 0], kind: 'store',  label: 'users',            sub: '+ password_resets\nPBKDF2 · role · status' },
      { id: 'ud', at: [2, 1], kind: 'store',  label: 'user_data',        sub: 'sport · key · JSON blob' },
      { id: 'bt', at: [1, 1], kind: 'store',  label: 'bets',             sub: 'one row per wager' },
    ],
    edges: [
      { from: 'cl', to: 'py', label: 'X-User-Id', both: true },
      { from: 'py', to: 'us', label: 'auth' },
      { from: 'py', to: 'ud', label: 'picks' },
      { from: 'py', to: 'bt', label: 'wagers' },
    ],
  },
  {
    id: 'buns',
    title: "Baker's Buns team cards",
    caption: 'Stats are built offline and committed as data/nfl_*_2026.json. Notes are the only live part: any active account can write one, and the author or an admin can edit or delete it.',
    nodes: [
      { id: 'src', at: [0, 0], kind: 'external', label: 'nflverse · Over The Cap', sub: 'pbp · players · cap' },
      { id: 'sc',  at: [1, 0], kind: 'job',      label: 'fetch_nfl_regression.py', sub: '+ build_bun_*.py\n(local CLI)' },
      { id: 'dat', at: [2, 0], kind: 'file',     label: 'data/nfl_*_2026.json',    sub: 'regression · projections\ncoaches' },
      { id: 'pg',  at: [2, 1], kind: 'client',   label: '/football/bakers-buns',   sub: 'bun-*.js' },
      { id: 'api', at: [1, 1], kind: 'vercel',   label: '/api/bun-notes',          sub: 'GET public · PUT/DELETE' },
      { id: 'sb',  at: [0, 1], kind: 'store',    label: 'bun_notes',               sub: 'one row per note' },
    ],
    edges: [
      { from: 'src', to: 'sc',  label: 'fetch' },
      { from: 'sc',  to: 'dat', label: 'write' },
      { from: 'dat', to: 'pg',  label: 'CDN' },
      { from: 'pg',  to: 'api', label: 'notes', both: true },
      { from: 'api', to: 'sb',  label: 'rows', both: true },
    ],
  },
];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function center(node) {
  const [c, r] = node.at;
  return { x: COL_X[c], y: TOP + r * ROW_SPACING };
}

// Where the segment from a box's center toward (tx, ty) leaves the box.
function exitPoint(cx, cy, tx, ty, pad = 4) {
  const dx = tx - cx, dy = ty - cy;
  const hw = BOX_W / 2 + pad, hh = BOX_H / 2 + pad;
  const s = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
  return { x: cx + dx * s, y: cy + dy * s };
}

function multiline(text, x, y, lineH, attrs) {
  const lines = String(text).split('\n');
  const y0 = y - ((lines.length - 1) * lineH) / 2;
  return lines.map((l, i) => `<text x="${x}" y="${y0 + i * lineH}" ${attrs}>${esc(l)}</text>`).join('');
}

export function renderDiagram(spec) {
  if (spec.nodes.length > MAX_BOXES) throw new Error(`Diagram "${spec.id}" has ${spec.nodes.length} boxes (max ${MAX_BOXES})`);
  if (spec.edges.length > MAX_EDGES) throw new Error(`Diagram "${spec.id}" has ${spec.edges.length} connectors (max ${MAX_EDGES})`);

  const byId = Object.fromEntries(spec.nodes.map((n) => [n.id, n]));
  const rows = Math.max(...spec.nodes.map((n) => n.at[1])) + 1;
  const height = TOP * 2 + (rows - 1) * ROW_SPACING;

  const edges = spec.edges.map((e) => {
    const a = byId[e.from], b = byId[e.to];
    if (!a || !b) throw new Error(`Diagram "${spec.id}": edge ${e.from}→${e.to} names a missing box`);
    const ca = center(a), cb = center(b);
    const p1 = exitPoint(ca.x, ca.y, cb.x, cb.y);
    const p2 = exitPoint(cb.x, cb.y, ca.x, ca.y);
    const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2;
    const vertical = Math.abs(p1.x - p2.x) < 1;
    const horizontal = Math.abs(p1.y - p2.y) < 1;
    const line = `<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}" class="dg-edge" marker-end="url(#arr-${spec.id})"${e.both ? ` marker-start="url(#arr-${spec.id})"` : ''}/>`;
    let label = '';
    if (e.label) {
      // Vertical edges carry the label beside the line; everything else sits
      // on it, over a knock-out so the line does not strike through the text.
      const lines = e.label.split('\n');
      const w = Math.max(...lines.map((l) => l.length)) * 5.6 + 8;
      const h = lines.length * 11 + 4;
      const lx = vertical ? mx + 6 + w / 2 : mx;
      const ly = horizontal ? my - 9 - (lines.length - 1) * 5.5 : my;
      label = `<rect x="${lx - w / 2}" y="${ly - h / 2}" width="${w}" height="${h}" rx="3" class="dg-knock"/>` +
        multiline(e.label, lx, ly + 3.5, 11, 'class="dg-elabel" text-anchor="middle"');
    }
    return line + label;
  }).join('');

  const boxes = spec.nodes.map((n) => {
    const { x, y } = center(n);
    const k = KINDS[n.kind];
    const subLines = n.sub ? n.sub.split('\n') : [];
    const titleY = subLines.length ? y - (subLines.length * 11) / 2 + 2 : y + 4;
    return `<g>
      <rect x="${x - BOX_W / 2}" y="${y - BOX_H / 2}" width="${BOX_W}" height="${BOX_H}" rx="7" fill="${k.fill}" stroke="${k.stroke}" stroke-width="1.3"/>
      <text x="${x}" y="${titleY}" class="dg-title" text-anchor="middle">${esc(n.label)}</text>
      ${subLines.map((l, i) => `<text x="${x}" y="${titleY + 13 + i * 11}" class="dg-sub" text-anchor="middle">${esc(l)}</text>`).join('')}
    </g>`;
  }).join('');

  return `<svg viewBox="0 0 ${WIDTH} ${height}" width="100%" role="img" aria-label="${esc(spec.title)}" xmlns="http://www.w3.org/2000/svg">
    <defs><marker id="arr-${spec.id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#4a5260"/></marker></defs>
    ${edges}${boxes}
  </svg>`;
}

export function renderLegend() {
  return Object.values(KINDS).map((k) =>
    `<span class="lg"><i style="background:${k.fill};border-color:${k.stroke}"></i>${esc(k.label)}</span>`).join('');
}
