"""
/api/srs -- every team's season by Pro Football Reference's Simple Rating
System, its finish and its PFF preseason line ranks. Behind /football/srs and
/football/preseason-olines.

GET : {"rows": [{season, team, name, conf, finish, w, l, t, sos, srs, osrs,
      dsrs, pff_ol, pff_dl, record_src, updated_by, updated_at}, ...]}, every
      season. Public, like the pages.
PUT : {"season", "team", "fields": {...}} -> 200 {"row": {...}}. An active
      admin only (X-User-Id). `fields` may carry finish, sos, srs, osrs, dsrs,
      pff_ol and pff_dl, each checked; null clears one. A team-season with no
      row yet is created, so a new season needs nothing seeded first.

The record (w, l, t) is not writable here: it is a tally of the schedule's
final scores, written by scripts/srs_sync.py --records, and the page reads the
current season's live off /football/standings' own loader.

Storage: Supabase `srs_seasons`, scripts/sql/srs_seasons.sql.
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

COLUMNS = ("season,team,name,conf,finish,w,l,t,sos,srs,osrs,dsrs,"
           "pff_ol,pff_dl,record_src,updated_by,updated_at")
FINISHES = ("--", "WC", "DIV", "CONF", "SB 2nd", "SB 1st")
RATINGS = ("sos", "srs", "osrs", "dsrs")
RANKS = ("pff_ol", "pff_dl")
RATING_BOUND = 30.0
TEAM_RE = re.compile(r"^[A-Z]{2,3}$")

# The 32 franchises by current abbreviation, for a row the PUT has to create.
FRANCHISES = {
    "ARI": ("Arizona Cardinals", "NFC"), "ATL": ("Atlanta Falcons", "NFC"),
    "BAL": ("Baltimore Ravens", "AFC"), "BUF": ("Buffalo Bills", "AFC"),
    "CAR": ("Carolina Panthers", "NFC"), "CHI": ("Chicago Bears", "NFC"),
    "CIN": ("Cincinnati Bengals", "AFC"), "CLE": ("Cleveland Browns", "AFC"),
    "DAL": ("Dallas Cowboys", "NFC"), "DEN": ("Denver Broncos", "AFC"),
    "DET": ("Detroit Lions", "NFC"), "GB": ("Green Bay Packers", "NFC"),
    "HOU": ("Houston Texans", "AFC"), "IND": ("Indianapolis Colts", "AFC"),
    "JAX": ("Jacksonville Jaguars", "AFC"), "KC": ("Kansas City Chiefs", "AFC"),
    "LAC": ("Los Angeles Chargers", "AFC"), "LAR": ("Los Angeles Rams", "NFC"),
    "LV": ("Las Vegas Raiders", "AFC"), "MIA": ("Miami Dolphins", "AFC"),
    "MIN": ("Minnesota Vikings", "NFC"), "NE": ("New England Patriots", "AFC"),
    "NO": ("New Orleans Saints", "NFC"), "NYG": ("New York Giants", "NFC"),
    "NYJ": ("New York Jets", "AFC"), "PHI": ("Philadelphia Eagles", "NFC"),
    "PIT": ("Pittsburgh Steelers", "AFC"), "SEA": ("Seattle Seahawks", "NFC"),
    "SF": ("San Francisco 49ers", "NFC"), "TB": ("Tampa Bay Buccaneers", "NFC"),
    "TEN": ("Tennessee Titans", "AFC"), "WSH": ("Washington Commanders", "NFC"),
}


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
                "the srs_seasons table does not exist -- run "
                "scripts/sql/srs_seasons.sql in the Supabase SQL editor") from None
        raise RuntimeError(f"supabase {e.code}: {detail}") from None
    return json.loads(raw) if raw else None


def shape(row):
    out = dict(row)
    for k in RATINGS:
        out[k] = None if row.get(k) is None else float(row[k])
    return out


# ---- shared with server.py and scripts/srs_sync.py --------------------------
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
        return None, (403, {"error": "Only an admin can edit SRS"})
    return user["username"], None


def fetch_all():
    """Every row. PostgREST caps a response at 1000 rows, so it pages."""
    out, start, size = [], 0, 1000
    while True:
        page = supabase_request(
            f"srs_seasons?select={COLUMNS}&order=season.desc,team.asc"
            f"&offset={start}&limit={size}") or []
        out.extend(page)
        if len(page) < size:
            return out
        start += size


def read_all():
    return 200, {"rows": [shape(r) for r in fetch_all()]}


def clean_fields(fields):
    """-> (clean, error). Unknown keys are refused, not dropped, so a typo in
    a script is an error rather than a silent no-op."""
    if not isinstance(fields, dict) or not fields:
        return None, "fields must be a non-empty object"
    out = {}
    for k, v in fields.items():
        if k == "finish":
            if v is not None and v not in FINISHES:
                return None, "finish must be one of " + ", ".join(FINISHES)
            out[k] = v
        elif k in RATINGS:
            if v is None:
                out[k] = None
                continue
            if isinstance(v, bool) or not isinstance(v, (int, float)) or abs(v) > RATING_BOUND:
                return None, f"{k} must be a number within ±{RATING_BOUND:g}"
            out[k] = round(float(v), 1)
        elif k in RANKS:
            if v is None:
                out[k] = None
                continue
            if isinstance(v, bool) or not isinstance(v, int) or not 1 <= v <= 32:
                return None, f"{k} must be a rank from 1 to 32"
            out[k] = v
        else:
            return None, f"{k} is not editable"
    return out, None


def write_row(user_id, body):
    username, err = resolve_admin(user_id)
    if err:
        return err
    if not isinstance(body, dict):
        return 400, {"error": "Body must be an object"}
    team = str(body.get("team") or "").upper()
    season = body.get("season")
    if isinstance(season, bool) or not isinstance(season, int) or not 1920 <= season <= 2100:
        return 400, {"error": "season must be a year"}
    if not TEAM_RE.match(team):
        return 400, {"error": "team must be an abbreviation"}
    fields, error = clean_fields(body.get("fields"))
    if error:
        return 400, {"error": error}

    stamp = {"updated_by": username, "updated_at": datetime.now(timezone.utc).isoformat()}
    where = f"srs_seasons?season=eq.{season}&team=eq.{team}"
    rows = supabase_request(f"{where}&select={COLUMNS}", method="PATCH",
                            body={**fields, **stamp},
                            headers={"Prefer": "return=representation"})
    if not rows:
        if team not in FRANCHISES:
            return 400, {"error": f"{team} is not a franchise"}
        name, conf = FRANCHISES[team]
        rows = supabase_request(
            f"srs_seasons?on_conflict=season,team&select={COLUMNS}", method="POST",
            body={"season": season, "team": team, "name": name, "conf": conf,
                  **fields, **stamp},
            headers={"Prefer": "resolution=merge-duplicates,return=representation"})
    return 200, {"row": shape(rows[0])}


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            self._json(*read_all())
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
            self._json(*write_row(self.headers.get("X-User-Id"), body))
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
