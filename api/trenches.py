"""/api/trenches -- this hour's injury report for the Trenches tab.

GET /api/trenches?teams=MIN,LAR
    -> {"teams": {"MIN": [{"name", "status", "comment", "date"}, ...], ...},
        "fetchedAt"}

balldontlie's /player_injuries for up to four teams, every position (the page
picks out its linemen by name). Everything else on the tab -- depth chart, snap
counts, sacks, pressure -- is the weekly build (scripts/build_trenches.py ->
data/nfl_trenches_{season}.json), which carries a copy of this same report.
This only keeps a Wednesday-to-Saturday status change from waiting for the next
build; the page falls back to the built copy when it fails.

Public, cached at the CDN for 15 minutes. Needs BALLDONTLIE_API_KEY.
"""
from http.server import BaseHTTPRequestHandler
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _http import send_json  # noqa: E402

API_BASE = "https://api.balldontlie.io/nfl/v1"
CACHE_CONTROL = "s-maxage=900, stale-while-revalidate=3600"
TEAM_RE = re.compile(r"^[A-Z]{2,3}$")
MAX_TEAMS = 4
# The page's spelling -> balldontlie's, where they differ.
ALIAS = {"WAS": "WSH", "LA": "LAR"}

_team_ids = {"at": 0, "ids": {}}


def bdl_get(path, params):
    key = os.environ.get("BALLDONTLIE_API_KEY", "")
    if not key:
        raise RuntimeError("BALLDONTLIE_API_KEY is not set")
    url = f"{API_BASE}{path}?{urllib.parse.urlencode(params, doseq=True)}"
    req = urllib.request.Request(url, headers={"Authorization": key})
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:200]
        raise RuntimeError(f"balldontlie {e.code}: {detail}") from None


def team_ids():
    """abbr -> balldontlie team id, memoized for a day per warm instance."""
    if not _team_ids["ids"] or time.time() - _team_ids["at"] > 86400:
        data = bdl_get("/teams", {})["data"]
        _team_ids["ids"] = {t["abbreviation"]: t["id"] for t in data}
        _team_ids["at"] = time.time()
    return _team_ids["ids"]


def parse(query):
    """-> (teams, error) off a parse_qs dict."""
    raw = (query.get("teams") or [""])[0].upper()
    teams = [ALIAS.get(t, t) for t in raw.split(",") if t]
    if not teams or len(teams) > MAX_TEAMS or not all(TEAM_RE.match(t) for t in teams):
        return None, f"teams must be 1-{MAX_TEAMS} abbreviations, comma-separated"
    return sorted(set(teams)), None


def one_team(tid):
    rows = bdl_get("/player_injuries", {"team_ids[]": tid, "per_page": 100})["data"]
    out = []
    for r in rows:
        p = r.get("player") or {}
        out.append({"name": f"{p.get('first_name', '')} {p.get('last_name', '')}".strip(),
                    "pos": p.get("position_abbreviation"),
                    "status": r.get("status"), "comment": r.get("comment"),
                    "date": (r.get("date") or "")[:10]})
    return out


def load(teams):
    ids = team_ids()
    unknown = [t for t in teams if t not in ids]
    if unknown:
        raise ValueError(f"unknown team: {', '.join(unknown)}")
    with ThreadPoolExecutor(max_workers=len(teams)) as pool:
        results = dict(zip(teams, pool.map(lambda t: one_team(ids[t]), teams)))
    return {"teams": results,
            "fetchedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        teams, error = parse(query)
        if error:
            send_json(self, 400, {"error": error})
            return
        try:
            payload = load(teams)
        except ValueError as e:
            send_json(self, 400, {"error": str(e)})
            return
        except Exception as e:  # noqa: BLE001
            send_json(self, 502, {"error": str(e)})
            return
        send_json(self, 200, payload, {"Cache-Control": CACHE_CONTROL})
