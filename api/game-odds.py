"""
/api/game-odds — one NFL game's odds, props, box score and play log.

GET  /api/game-odds              -> {"games": {id: {...summary...}}}
GET  /api/game-odds?game=<id>    -> the full bundle for that game

The listing takes `season`, `week` and `team` to narrow it, and `lines=1` to
add each game's score and its spread/total to the summary -- what
/football/schedule needs to render a week's board without opening a single
bundle. See load_index().

Both public: this is the data /football/schedule/game/<id> renders, and that
page is public. The page route carries the id as a path segment; this endpoint
keeps it as a query parameter, because it is an API and not a page.

WHY THIS IS AN ENDPOINT AND NOT A FILE IN /data

A bundle is ~900 KB, nearly all of it player props -- 34 players x 25 markets x
6 sportsbooks, both sides of every over/under. Committing one per game would add
~15 MB a week during the season to a repo, permanently, for numbers that go
stale in minutes and are refetched anyway. So the bundles live in Supabase
`game_odds` and move on a push with no deploy, exactly as the Action Network
book does. Schema in scripts/sql/game_odds.sql.

CACHING

`etag` is the sha256 of the bundle's canonical JSON, computed by the writer, so
an unchanged game is cheap to recognise. Recognising it is done twice over,
because neither HTTP mechanism survives this deployment:

  ?known=<etag>   The one that actually works. The page remembers the etag it is
                  holding and sends it back; an unchanged game answers with
                  ~60 bytes instead of a megabyte. This is plain response data,
                  so nothing between here and the browser can strip it.

  If-None-Match   Kept for anything that does get a validator through, but the
                  browser is not one of them: every /api/* response comes back
                  re-encoded and stripped of its ETag, which is also why every
                  route under /api is `no-store` in vercel.json rather than
                  carrying a max-age it could not revalidate against.

The Supabase read is split for the same reason it is split in api/action.py.
`select=etag` is a few hundred bytes; `select=data` is the whole megabyte, and
884 KB of that is player props. Asking for both at once -- which is what this
did -- paid the megabyte on every request even when the answer was "unchanged",
and a game page polls itself for as long as it is open. Read the etag, and read
the data only when it is one this instance has not already rendered.

The listing is the exception: it carries no odds, only which games exist, so it
is cheap to rebuild and does not need a validator at all. What it does get is a
"settled" answer: a listing whose every game is final will never say anything
different, so it is memoised per warm instance and cached at Vercel's edge (see
SETTLED_TTL) -- a finished week costs the database one read a day, not one per
reader.
"""
from http.server import BaseHTTPRequestHandler
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _http import send_json  # noqa: E402

SUPABASE_URL = os.environ.get("SUPABASE_URL", "")
SUPABASE_KEY = os.environ.get("SUPABASE_KEY", "")

# balldontlie game ids are integers. Validating before the value reaches a
# PostgREST filter is what keeps an arbitrary string out of the query, the same
# guard SLUG_RE gives api/action.py.
GAME_ID_RE = re.compile(r"^[0-9]{1,12}$")

SUMMARY_COLUMNS = ("game_id,label,title,away,home,kickoff,season,week,phase,"
                   "has,etag,updated_at")

# The two things /football/schedule renders per row that are not summary
# columns: the final score, and the game's current spread and total. Both live
# inside `data`, and both are projected in Postgres rather than in Python --
# `select=data->game->score` sends the twenty bytes of a score, not the
# megabyte it sits in. Under ?lines=1 only, because the other two consumers of
# the listing (the /appendix live-stats board and the schedule archive) render
# neither, and asking for a jsonb path detoasts the whole column server-side.
LINE_COLUMNS = "score:data->game->score,odds:data->odds->current"

# Which book's line a row shows, in the order it is taken from them. A bundle
# carries DraftKings and FanDuel (scripts/fetch_bdl_game.py DEFAULT_BOOKS), so
# in practice this is "DraftKings, or FanDuel when DK has not posted"; the rest
# are here so a bundle captured with a wider --books still resolves.
#
# One book, not a consensus across them: a schedule row shows the spread beside
# the total, and the two have to be the same book's quote or the row describes a
# game nobody is offering. The pick 'em board does take a modal consensus
# (scripts/pickem_capture.py) because the number it freezes is graded against,
# and a line no book hung would make a push unreachable. Nothing here is graded.
LINE_BOOKS = ("draftkings", "fanduel", "betmgm", "caesars", "fanatics", "betrivers")

# Both filters are compared against ints, never interpolated as text: the value
# reaches a PostgREST filter, which is the same reason GAME_ID_RE exists above.
SEASON_RE = re.compile(r"^[0-9]{4}$")
WEEK_RE = re.compile(r"^[0-9]{1,2}$")
TEAM_RE = re.compile(r"^[A-Z]{2,3}$")

# How long a settled listing -- every game in it final -- is held, both in the
# warm-instance memo below and at the edge. A final score does not move; the
# day is there for the one thing that can still change a finished week, a game
# whose bundle was never captured and is backfilled later, which would
# otherwise be missing from that week for good.
SETTLED_TTL = 86400

# Warm-instance memo for settled listings, keyed by the query's filters ->
# (stored_at, index). Unsettled listings are never memoised: a week with one
# game still to play is the week whose lines are moving.
_INDEX_MEMO = {}

# Warm-instance memo, keyed by game id -> (etag, bundle-json-bytes). A Vercel
# instance handling several requests for the same game skips both the round trip
# and the re-serialize; a cold one just misses.
_MEMO = {}


# WHAT THE WIRE DOES NOT CARRY
#
# Two sections are stored but never sent to a page, because no page reads them:
#
#   player_props.opening   ~610 KB, and propRows() in views/football/game-odds.html
#                          is explicitly "current only" -- an opening prop answers
#                          how the market moved, which that board deliberately does
#                          not ask. Shipping it cost 60% of every poll for a
#                          section that never reached a pixel.
#   designations           ~103 KB, and the page reads `injuries` only. There is no
#                          `b.designations` access anywhere in it.
#
# Both stay in Supabase. That is the whole point of the split: balldontlie keeps
# no prop history, so an opening line not captured before kickoff cannot be
# bought back at any price, and the archive is the only copy there will ever be.
# What changes is that a live game page polling every 30 seconds stops paying for
# them 120 times an hour.
#
# `?full=1` returns the stored bundle untouched, for archival reads and for
# checking what was actually captured.
#
# odds.opening is NOT trimmed: the page renders it (oddsTable on the opening
# rows), and it is ~10 rows rather than thousands.
TRIMMED_SECTIONS = ("player_props.opening", "designations")


def trim_for_wire(bundle):
    """-> the bundle as a page should receive it. Never mutates the argument:
    the memo holds one object per warm instance and every request shares it."""
    out = dict(bundle)
    pp = out.get("player_props")
    if isinstance(pp, dict) and pp.get("opening"):
        out["player_props"] = dict(pp, opening=[])
    if out.get("designations"):
        out["designations"] = {}
    # Named rather than silent: a consumer that finds an empty `opening` should
    # be able to tell "trimmed in transit" from "never captured".
    out["trimmed"] = list(TRIMMED_SECTIONS)
    return out


def supabase_request(path):
    url = f"{SUPABASE_URL}/rest/v1/{path}"
    req = urllib.request.Request(url)
    req.add_header("apikey", SUPABASE_KEY)
    req.add_header("Authorization", f"Bearer {SUPABASE_KEY}")
    req.add_header("Accept", "application/json")
    try:
        with urllib.request.urlopen(req) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as e:
        # PostgREST puts the useful part in the body -- a missing table is a
        # bare 404 otherwise, which reads like a wrong URL rather than a table
        # that was never created.
        detail = e.read().decode(errors="replace")[:300]
        if "PGRST205" in detail:
            raise RuntimeError(
                "the game_odds table does not exist -- run "
                "scripts/sql/game_odds.sql in the Supabase SQL editor") from None
        raise RuntimeError(f"supabase {e.code}: {detail}") from None
    return json.loads(raw) if raw else None


def num(v):
    """-> float, or None for anything that is not a number.

    Every line in a bundle is a string -- balldontlie quotes "-6.5", not -6.5 --
    and a row that has not been posted yet carries None or "". The caller wants
    a number or nothing; "" formatted into a spread cell renders as a line of
    zero."""
    if v is None or v == "":
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def line_of(rows):
    """-> {"spread": <home spread>, "total": ..., "book": ...}, or None.

    The spread is the home team's, which is how a book quotes it and how
    pickem_games stores it -- the away number is its negation, and the consumer
    that wants a favourite reads the sign.

    Both numbers come from one book (see LINE_BOOKS), and a book that posted a
    spread but no total yields a spread and a null total rather than being
    passed over: a half-posted market is what the board should say it is."""
    for book in LINE_BOOKS:
        for r in rows:
            if r.get("vendor") != book:
                continue
            spread = num(r.get("spread_home_value"))
            total = num(r.get("total_value"))
            if spread is None and total is None:
                continue
            return {"spread": spread, "total": total, "book": book}
    return None


def score_of(score):
    """-> [away, home], the order data/nfl_schedule_*.json already carries a
    score in, so a schedule row reads the two the same way whichever it got.

    None for a game that has not kicked off, and for a live game whose scores
    have not landed yet -- a half-known score is not one worth rendering."""
    if not isinstance(score, dict):
        return None
    away, home = score.get("away"), score.get("home")
    if away is None or home is None:
        return None
    return [away, home]


def parse_index_query(params):
    """-> load_index()'s kwargs from a parsed query string. Shared with
    server.py so dev and prod validate the listing's filters identically.

    An unparseable filter is dropped rather than 400ing: the listing's contract
    is "every game we have, narrowed if you asked", and a wider answer is still
    a correct one. A malformed value never reaches the query either way."""
    def one(name):
        return (params.get(name) or [""])[0].strip()
    season, week, team = one("season"), one("week"), one("team").upper()
    return {
        "season": int(season) if SEASON_RE.match(season) else None,
        "week": int(week) if WEEK_RE.match(week) else None,
        "team": team if TEAM_RE.match(team) else None,
        "lines": one("lines") in ("1", "true", "yes"),
    }


def load_index(season=None, week=None, team=None, lines=False):
    """-> {"games": {"<id>": {...}}, "updated_at": ..., "settled": bool}

    Shaped as a map keyed by id because that is what the page reads, and because
    it makes "do we have this game?" a lookup rather than a scan.

    `season`, `week` and `team` narrow it. /football/schedule asks for exactly
    what it is showing -- one week, one team's season, or (for the all-weeks
    board) the whole season -- because ?lines=1 detoasts every bundle it
    touches, and a season of them is seconds where a week is a fraction of one.

    `lines` adds `score` and `line` per game. Both are None on a row that has
    them absent, and the key is present either way -- a consumer can tell "this
    game has no line" from "this listing does not carry lines" only if the
    field is there to be null.

    `settled` is true when there are games and every one is final -- the
    listing can no longer change, which is what the handler caches on."""
    key = (season, week, team, lines)
    cached = _INDEX_MEMO.get(key)
    if cached and time.time() - cached[0] < SETTLED_TTL:
        return cached[1]

    select = SUMMARY_COLUMNS + ("," + LINE_COLUMNS if lines else "")
    where = ""
    if season is not None:
        where += f"&season=eq.{season}"
    if week is not None:
        where += f"&week=eq.{week}"
    if team is not None:
        where += f"&or=(away.eq.{team},home.eq.{team})"
    rows = supabase_request(
        f"game_odds?select={select}{where}&order=kickoff.desc") or []
    games = {}
    newest = None
    for r in rows:
        g = {
            "id": r["game_id"], "label": r.get("label"), "title": r.get("title"),
            "away": r.get("away"), "home": r.get("home"),
            "kickoff": r.get("kickoff"), "season": r.get("season"),
            "week": r.get("week"), "phase": r.get("phase"),
            "has": r.get("has") or {}, "updated_at": r.get("updated_at"),
        }
        if lines:
            g["score"] = score_of(r.get("score"))
            g["line"] = line_of(r.get("odds") or [])
        games[str(r["game_id"])] = g
        if r.get("updated_at") and (newest is None or r["updated_at"] > newest):
            newest = r["updated_at"]
    settled = bool(games) and all(g["phase"] == "final" for g in games.values())
    index = {"games": games, "updated_at": newest, "settled": settled}
    if settled:
        _INDEX_MEMO[key] = (time.time(), index)
    return index


def load_etag(game_id):
    """-> the stored bundle's etag, or None when nothing is stored for that game.

    Deliberately its own round trip. This is the request every poll makes and
    most polls make only this one, so it must not carry the data column."""
    rows = supabase_request(
        f"game_odds?game_id=eq.{urllib.parse.quote(game_id)}&select=etag")
    return rows[0].get("etag") if rows else None


def load_bundle(game_id, etag):
    """-> the bundle for a game whose etag has already been read, or None if the
    row went away between the two reads.

    The memo is keyed on that etag, so a warm instance serving the same game
    twice reads nothing at all the second time."""
    cached = _MEMO.get(game_id)
    if cached and cached[0] == etag:
        return cached[1]
    rows = supabase_request(
        f"game_odds?game_id=eq.{urllib.parse.quote(game_id)}&select=data")
    if not rows:
        return None
    bundle = rows[0].get("data")
    _MEMO[game_id] = (etag, bundle)
    return bundle


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        params = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        game_id = (params.get("game") or [""])[0].strip()

        if not game_id:
            try:
                index = load_index(**parse_index_query(params))
            except Exception as e:                       # noqa: BLE001
                self._json(500, {"error": str(e)})
                return
            # A settled listing is cached at the edge, so a finished week is
            # served without this function running at all. Vercel-CDN-Cache-
            # Control rather than Cache-Control because vercel.json overwrites
            # the latter with no-store on every /api/* route; this one is read
            # by Vercel's CDN only and never reaches the browser.
            extra = ({"Vercel-CDN-Cache-Control": f"max-age={SETTLED_TTL}"}
                     if index.get("settled") else None)
            self._json(200, index, extra=extra)
            return

        if not GAME_ID_RE.match(game_id):
            self._json(400, {"error": "game must be a numeric balldontlie game id"})
            return

        # Compared, never interpolated into a query, so an odd value here is
        # simply an etag that matches nothing. Bounded anyway: an etag is a
        # sha256 and a caller sending more than that is not one of ours.
        known = (params.get("known") or [""])[0].strip()[:64]
        full = (params.get("full") or [""])[0].strip() in ("1", "true", "yes")

        try:
            etag = load_etag(game_id)
        except Exception as e:                           # noqa: BLE001
            self._json(500, {"error": str(e)})
            return

        if etag is None:
            # 404 rather than an empty bundle: the page distinguishes "no
            # capture yet" from "captured, but the endpoints were tier-gated",
            # and the two look identical if this returns an empty object.
            self._json(404, {"error": f"no bundle stored for game {game_id}"})
            return

        quoted = f'"{etag}"'

        # The whole point of the split read: answer without ever touching the
        # data column. `known` is the path the page takes; If-None-Match is the
        # same answer for anything whose validator survived the hop.
        if known == etag:
            self._json(200, {"unchanged": True, "etag": etag})
            return

        if self.headers.get("If-None-Match") == quoted:
            self.send_response(304)
            self.send_header("ETag", quoted)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            return

        try:
            bundle = load_bundle(game_id, etag)
        except Exception as e:                           # noqa: BLE001
            self._json(500, {"error": str(e)})
            return

        if bundle is None:
            # The row was deleted between the two reads. Rare, and the page
            # already knows what to do with a 404.
            self._json(404, {"error": f"no bundle stored for game {game_id}"})
            return

        # Shallow copy: the page needs the etag to send back next time, and the
        # memoised bundle should stay exactly as it was stored. The etag is the
        # stored bundle's hash either way -- it identifies the version, not the
        # projection of it that went over the wire, so `?known=` still works
        # unchanged for a trimmed and a full reader alike.
        payload = bundle if full else trim_for_wire(bundle)
        self._json(200, dict(payload, etag=etag), etag=quoted)

    def _json(self, status, data, etag=None, extra=None):
        # No `cache` argument any more: vercel.json puts every /api/* route on
        # no-store, and a header set here would only be overwritten. Freshness
        # is `?known=`, not HTTP.
        headers = {"Cache-Control": "no-store", "Access-Control-Allow-Origin": "*"}
        if etag:
            headers["ETag"] = etag
        headers.update(extra or {})
        send_json(self, status, data, headers)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
