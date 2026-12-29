"""
/api/manifesto -- admin edits to the Playoff Manifesto's raw metric values.

GET ?season=2026 : {"overrides": {TEAM: {metric: value}},
                    "meta": {TEAM: {"updated_by", "updated_at"}},
                    "metrics": {metric: [low, high, integer]}}. Public.
PUT {"season", "team", "metric", "value"} -> 200 {"team", "data", "updated_by",
    "updated_at"}. An active admin only (X-User-Id). `value` null clears the
    metric's override, so the page falls back to the built value.
PUT {"season", "edits": [{"team", "metric", "value"}, ...]} -> 200, the GET
    body for the season. The editor's Save (/football/playoff-manifesto/edit):
    every edit is checked before any is written, so one bad value saves none.

The page (/football/playoff-manifesto) applies these on load over
data/playoff_manifesto_{season}.json and re-scores the league from them.

Storage: Supabase `manifesto_overrides`, scripts/sql/manifesto_overrides.sql.
"""
from http.server import BaseHTTPRequestHandler
from datetime import datetime, timezone
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _http import send_json  # noqa: E402

# metric -> (low, high, integer). Wide enough for any real season, tight
# enough to catch a value typed into the wrong row.
METRICS = {
    "ptDiffPlayoff": (-60.0, 60.0, False),   # points per game
    "oLine": (1, 32, True),                  # PFF rank
    "havoc": (0.0, 100.0, False),            # pressure rate, %
    "downs": (0.0, 100.0, False),            # 3rd + 4th down conversion, %
    "redZone": (0.0, 100.0, False),          # TD per trip, %
    "sos": (-30.0, 30.0, False),             # SRS strength of schedule
    "turnovers": (-60, 60, True),            # takeaways - giveaways
    "coaches": (1, 10, True),                # Action Network tier
    "luck": (-17.0, 17.0, False),            # wins above pythag
    "penalties": (0.0, 250.0, False),        # accepted yards per game
}
TEAM_RE = re.compile(r"^[A-Z]{2,3}$")
COLUMNS = "season,team,data,updated_by,updated_at"


def supabase_request(path, method="GET", body=None, headers=None):
    url = f"{os.environ.get('SUPABASE_URL', '')}/rest/v1/{path}"
    key = os.environ.get("SUPABASE_KEY", "")
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("apikey", key)
    req.add_header("Authorization", f"Bearer {key}")
    req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:300]
        if "PGRST205" in detail:
            raise RuntimeError(
                "the manifesto_overrides table does not exist -- run "
                "scripts/sql/manifesto_overrides.sql in the Supabase SQL editor") from None
        raise RuntimeError(f"supabase {e.code}: {detail}") from None
    return json.loads(raw) if raw else None


# ---- shared with server.py --------------------------------------------------
# Each returns (status, body).


def resolve_admin(user_id):
    """-> (username, error): error None or (status, body)."""
    if not user_id:
        return None, (401, {"error": "Not authenticated"})
    rows = supabase_request(
        f"users?id=eq.{urllib.parse.quote(user_id)}&select=username,role,status")
    user = rows[0] if rows else None
    if not user or user.get("status") is not True:
        return None, (403, {"error": "Account is inactive"})
    if user.get("role") != "admin":
        return None, (403, {"error": "Only an admin can edit the Manifesto"})
    return user["username"], None


def parse_season(raw):
    try:
        season = int(raw)
    except (TypeError, ValueError):
        return None
    return season if 1920 <= season <= 2100 else None


def read_season(query):
    season = parse_season((urllib.parse.parse_qs(query or "").get("season") or [None])[0])
    if season is None:
        return 400, {"error": "season must be a year"}
    rows = supabase_request(
        f"manifesto_overrides?season=eq.{season}&select={COLUMNS}") or []
    overrides, meta = {}, {}
    for r in rows:
        if r.get("data"):
            overrides[r["team"]] = r["data"]
            meta[r["team"]] = {"updated_by": r.get("updated_by"),
                               "updated_at": r.get("updated_at")}
    return 200, {"season": season, "overrides": overrides, "meta": meta,
                 "metrics": {k: list(v) for k, v in METRICS.items()}}


def clean_value(metric, value):
    """-> (value, error). None clears."""
    if metric not in METRICS:
        return None, f"{metric} is not an editable metric"
    if value is None:
        return None, None
    low, high, integer = METRICS[metric]
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None, f"{metric} must be a number"
    if integer:
        if value != int(value):
            return None, f"{metric} must be a whole number"
        value = int(value)
    else:
        value = round(float(value), 1)
    if not low <= value <= high:
        return None, f"{metric} must be between {low:g} and {high:g}"
    return value, None


MAX_EDITS = 32 * len(METRICS)


def write_batch(username, season, edits):
    """Every edit validated first, then one upsert for all the teams touched."""
    if not isinstance(edits, list) or not edits:
        return 400, {"error": "edits must be a non-empty list"}
    if len(edits) > MAX_EDITS:
        return 400, {"error": f"at most {MAX_EDITS} edits at once"}
    by_team = {}
    for i, e in enumerate(edits):
        if not isinstance(e, dict):
            return 400, {"error": f"edit {i + 1} must be an object"}
        team = str(e.get("team") or "").upper()
        if not TEAM_RE.match(team):
            return 400, {"error": f"edit {i + 1}: team must be an abbreviation"}
        value, error = clean_value(e.get("metric"), e.get("value"))
        if error:
            return 400, {"error": f"{team}: {error}"}
        by_team.setdefault(team, {})[e["metric"]] = value

    teams = ",".join(sorted(by_team))
    rows = supabase_request(
        f"manifesto_overrides?season=eq.{season}&team=in.({teams})&select=team,data") or []
    current = {r["team"]: dict(r.get("data") or {}) for r in rows}
    stamp = {"updated_by": username, "updated_at": datetime.now(timezone.utc).isoformat()}
    out = []
    for team, changes in by_team.items():
        data = current.get(team, {})
        for metric, value in changes.items():
            if value is None:
                data.pop(metric, None)
            else:
                data[metric] = value
        out.append({"season": season, "team": team, "data": data, **stamp})
    supabase_request(
        "manifesto_overrides?on_conflict=season,team", method="POST", body=out,
        headers={"Prefer": "resolution=merge-duplicates,return=minimal"})
    return read_season(f"season={season}")


def write_value(user_id, body):
    username, err = resolve_admin(user_id)
    if err:
        return err
    if not isinstance(body, dict):
        return 400, {"error": "Body must be an object"}
    if "edits" in body:
        season = body.get("season")
        if isinstance(season, bool) or not isinstance(season, int) or parse_season(season) is None:
            return 400, {"error": "season must be a year"}
        return write_batch(username, season, body["edits"])
    season = body.get("season")
    if isinstance(season, bool) or not isinstance(season, int) or parse_season(season) is None:
        return 400, {"error": "season must be a year"}
    team = str(body.get("team") or "").upper()
    if not TEAM_RE.match(team):
        return 400, {"error": "team must be an abbreviation"}
    metric = body.get("metric")
    value, error = clean_value(metric, body.get("value"))
    if error:
        return 400, {"error": error}

    where = f"manifesto_overrides?season=eq.{season}&team=eq.{team}"
    rows = supabase_request(f"{where}&select=data") or []
    data = dict(rows[0]["data"] or {}) if rows else {}
    if value is None:
        data.pop(metric, None)
    else:
        data[metric] = value

    stamp = {"updated_by": username, "updated_at": datetime.now(timezone.utc).isoformat()}
    saved = supabase_request(
        f"manifesto_overrides?on_conflict=season,team&select={COLUMNS}", method="POST",
        body={"season": season, "team": team, "data": data, **stamp},
        headers={"Prefer": "resolution=merge-duplicates,return=representation"})
    row = saved[0]
    return 200, {"team": team, "data": row["data"],
                 "updated_by": row["updated_by"], "updated_at": row["updated_at"]}


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            self._json(*read_season(urllib.parse.urlparse(self.path).query))
        except Exception as e:  # noqa: BLE001
            self._json(500, {"error": str(e)})

    def do_PUT(self):
        try:
            length = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(length)) if length else {}
        except Exception:  # noqa: BLE001
            self._json(400, {"error": "Body must be JSON"})
            return
        try:
            self._json(*write_value(self.headers.get("X-User-Id"), body))
        except Exception as e:  # noqa: BLE001
            self._json(500, {"error": str(e)})

    def _json(self, status, data):
        send_json(self, status, data, {
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "Content-Type, X-User-Id",
        })

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, PUT, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-User-Id")
        self.end_headers()
