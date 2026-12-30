"""ESPN's public site API, as a college football source.

Why this source, and why only for now
-------------------------------------
The NFL side of the site left ESPN in 2026 (see scripts/fetch_nfl_schedule.py):
the Disney Terms of Use ban automated access and database building, and
balldontlie's ToS expressly allows both. balldontlie's NCAAF endpoints are not
on our key, though: games, stats, rankings and odds all answer 401, and only
teams and conferences are free. CollegeFootballData.com (CFBD) is the
long-term source. Its API is free with a key, and its terms allow this use.
Until that key is in .env, this module is the stopgap, behind the same
interface as ncaaf_sources/cfbd.py, so the switch is one flag.

Every response is cached as raw JSON under data/cache/ncaaf/espn/ (gitignored)
so a re-run reads disk. --refresh on the build re-fetches.
"""
import gzip
import json
import os
import time
import urllib.parse
import urllib.request

BASE = "https://site.api.espn.com/apis/site/v2/sports/football/college-football"
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CACHE = os.path.join(ROOT, "data", "cache", "ncaaf", "espn")
UA = "dynast-z-build/1.0"

REFRESH = False      # set by the build's --refresh
SEASON = 2026
_last = [0.0]


def _get(path, params, ttl=None):
    """GET BASE/path?params as JSON, through the disk cache.

    `ttl` (seconds) re-fetches a cached copy older than that even without
    --refresh: the postseason scoreboard and rankings move, a finished
    regular-season week does not."""
    q = urllib.parse.urlencode(params)
    key = (path + "_" + q).replace("/", "_").replace("&", "_").replace("=", "-")
    fn = os.path.join(CACHE, key + ".json")
    fresh = os.path.exists(fn) and (ttl is None or time.time() - os.path.getmtime(fn) < ttl)
    if fresh and not REFRESH:
        with open(fn) as f:
            return json.load(f)
    # A light throttle: about 8 requests a second at most.
    wait = 0.12 - (time.time() - _last[0])
    if wait > 0:
        time.sleep(wait)
    req = urllib.request.Request(BASE + "/" + path + "?" + q,
                                 headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                body = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    body = gzip.decompress(body)
            break
        except Exception:  # noqa: BLE001
            if attempt == 2:
                raise
            time.sleep(1.5 * (attempt + 1))
    _last[0] = time.time()
    data = json.loads(body)
    os.makedirs(CACHE, exist_ok=True)
    with open(fn, "w") as f:
        json.dump(data, f)
    return data


def regular_weeks():
    d = _get("scoreboard", {"seasontype": 2, "week": 1, "groups": 80, "limit": 300},
             ttl=7 * 86400)
    try:
        entries = d["leagues"][0]["calendar"][0]["entries"]
        weeks = [int(e["value"]) for e in entries]
    except (KeyError, IndexError, ValueError):
        weeks = list(range(1, 16))
    return weeks


def _side(c):
    t = c.get("team") or {}
    rank = (c.get("curatedRank") or {}).get("current")
    line = [ls.get("value") for ls in (c.get("linescores") or [])]
    score = c.get("score")
    return {
        "id": str(t.get("id")),
        "abbr": t.get("abbreviation"),
        "name": t.get("location") or t.get("displayName"),
        "full": t.get("displayName"),
        "color": t.get("color"),
        "alt": t.get("alternateColor"),
        "logo": t.get("logo"),
        "conf": t.get("conferenceId"),
        "score": float(score) if score not in (None, "") else None,
        "line": line,
        "rank": rank if rank and rank <= 25 else None,
        "record": next((r.get("summary") for r in (c.get("records") or [])
                        if r.get("type") == "total"), None),
    }


def _odds(comp):
    o = (comp.get("odds") or [None])[0]
    if not o:
        return None
    spread = o.get("spread")
    total = o.get("overUnder")
    if spread is None and total is None:
        return None
    # ESPN's spread is the home side's line: -3.5 means home gives 3.5. We
    # keep the page's convention, the home side's edge, positive when favored.
    return {
        "spread": -float(spread) if spread is not None else None,
        "total": float(total) if total is not None else None,
        "provider": (o.get("provider") or {}).get("name"),
        "details": o.get("details"),
    }


def _game(e, post):
    comp = e["competitions"][0]
    sides = {c.get("homeAway"): _side(c) for c in comp.get("competitors", [])}
    notes = [n.get("headline") for n in comp.get("notes", []) if n.get("headline")]
    st = (comp.get("status") or {}).get("type") or {}
    return {
        "id": str(e["id"]),
        "date": e.get("date"),
        "week": (e.get("week") or {}).get("number"),
        "post": post,
        "name": notes[0] if notes else None,
        "neutral": bool(comp.get("neutralSite")),
        "status": "final" if st.get("completed") else
                  "live" if st.get("state") == "in" else "scheduled",
        "venue": ((comp.get("venue") or {}).get("fullName")),
        "away": sides.get("away"),
        "home": sides.get("home"),
        "vegas": _odds(comp),
    }


def scoreboard(week, post=False):
    # No `dates`: it filters by calendar year, which would cut the bowls
    # played in January. With none, ESPN serves the current season.
    params = {"seasontype": 3 if post else 2, "groups": 80, "limit": 300}
    if not post:
        params["week"] = week
    # A finished regular-season week never changes; the postseason does.
    d = _get("scoreboard", params, ttl=3600 if post else None)
    return [_game(e, post) for e in d.get("events", [])]


def team(team_id):
    d = _get("teams/" + str(team_id), {}, ttl=30 * 86400)
    return d.get("team") or {}


def team_stats(team_id):
    d = _get("teams/%s/statistics" % team_id, {"season": SEASON}, ttl=86400)
    cats = (((d.get("results") or {}).get("stats") or {}).get("categories")) or []
    out = {}
    for cat in cats:
        for s in cat.get("stats", []):
            # Names repeat across categories (sacks: passing = allowed,
            # defensive = made), so each is kept under category.name too.
            out[cat["name"] + "." + s["name"]] = s.get("value")
            out.setdefault(s["name"], s.get("value"))
    return out


def rankings():
    d = _get("rankings", {}, ttl=3600)
    out = {}
    for p in d.get("rankings", []):
        name = p.get("name") or ""
        key = ("cfpSeed" if "Seed" in name else
               "cfp" if "Playoff" in name else
               "ap" if name.startswith("AP") else
               "coaches" if "Coaches" in name else None)
        if not key:
            continue
        out[key] = [{"rank": r.get("current"), "seed": r.get("seed"),
                     "id": str((r.get("team") or {}).get("id"))} for r in p.get("ranks", [])]
    return out


def game_leaders(event_id):
    """Each side's passing leader in one game: {team_id: name}."""
    d = _get("summary", {"event": event_id})
    out = {}
    for blk in d.get("leaders", []):
        tid = str((blk.get("team") or {}).get("id"))
        for cat in blk.get("leaders", []):
            if cat.get("name") == "passingYards" and cat.get("leaders"):
                out[tid] = cat["leaders"][0]["athlete"].get("displayName")
    return out
