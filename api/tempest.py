"""
/api/tempest -- a thin, admin-only proxy over the Tempest (WeatherFlow) REST
API, behind /windys-weather.

GET ?action=<name>&...   An active admin only (X-User-Id).

  action          upstream                                   params
  --------------  -----------------------------------------  ----------------
  stations        /stations                                  --
  station         /stations/{station_id}                     station_id
  observations    /observations/station/{station_id}         station_id
  device          /observations/?device_id={device_id}       device_id
  forecast        /better_forecast?station_id=...            station_id, units
  stats           /stats/station/{station_id}                station_id

`station_id` defaults to TEMPEST_STATION_ID, and failing that to the first
station on the account. `units` is "imperial" (default) or "metric" and sets
the better_forecast units_* params. Each response is the upstream JSON as is,
under {"action", "station_id", "data"}.

The token never reaches the browser: it is TEMPEST_TOKEN, a personal access
token from the Tempest Web App (Settings -> Data Authorizations -> Create
Token), sent upstream as a Bearer header.

Docs: https://apidocs.tempestwx.com/reference/quick-start
"""
from http.server import BaseHTTPRequestHandler
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _http import send_json  # noqa: E402

BASE_URL = "https://swd.weatherflow.com/swd/rest"
ID_RE = re.compile(r"^[0-9]{1,12}$")

UNITS = {
    "imperial": {"units_temp": "f", "units_wind": "mph", "units_pressure": "inhg",
                 "units_precip": "in", "units_distance": "mi"},
    "metric": {"units_temp": "c", "units_wind": "kph", "units_pressure": "mb",
               "units_precip": "mm", "units_distance": "km"},
}


class UpstreamError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


# ---- auth (the same users-table check as api/srs.py) -------------------------

def supabase_request(path):
    url = f"{os.environ.get('SUPABASE_URL', '')}/rest/v1/{path}"
    key = os.environ.get("SUPABASE_KEY", "")
    req = urllib.request.Request(url)
    req.add_header("apikey", key)
    req.add_header("Authorization", f"Bearer {key}")
    with urllib.request.urlopen(req, timeout=15) as resp:
        raw = resp.read()
    return json.loads(raw) if raw else None


def resolve_admin(user_id):
    """-> error: None, or (status, body)."""
    if not user_id:
        return 401, {"error": "Not authenticated"}
    rows = supabase_request(
        f"users?id=eq.{urllib.parse.quote(user_id)}&select=role,status")
    user = rows[0] if rows else None
    if not user or user.get("status") is not True:
        return 403, {"error": "Account is inactive"}
    if user.get("role") != "admin":
        return 403, {"error": "Admins only"}
    return None


# ---- upstream ----------------------------------------------------------------

def tempest_get(path, params=None):
    token = os.environ.get("TEMPEST_TOKEN", "")
    if not token:
        raise UpstreamError(503, "TEMPEST_TOKEN is not set")
    url = f"{BASE_URL}{path}"
    if params:
        url += "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url)
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("Accept", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.loads(resp.read() or b"null")
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:300]
        raise UpstreamError(502 if e.code >= 500 else e.code,
                            f"tempest {e.code}: {detail}") from None
    except urllib.error.URLError as e:
        raise UpstreamError(502, f"tempest unreachable: {e.reason}") from None


def default_station_id():
    env = os.environ.get("TEMPEST_STATION_ID", "").strip()
    if env:
        return env
    stations = (tempest_get("/stations") or {}).get("stations") or []
    if not stations:
        raise UpstreamError(404, "no stations on this Tempest account")
    return str(stations[0]["station_id"])


def pick_id(query, key, fallback=None):
    value = (query.get(key) or [""])[0].strip()
    if not value:
        if fallback is None:
            raise UpstreamError(400, f"{key} is required")
        return fallback()
    if not ID_RE.match(value):
        raise UpstreamError(400, f"{key} must be numeric")
    return value


def fetch(action, query):
    """-> (status, body). Shared with server.py."""
    if action == "stations":
        return 200, {"action": action, "station_id": None, "data": tempest_get("/stations")}
    if action == "device":
        device_id = pick_id(query, "device_id")
        data = tempest_get("/observations/", {"device_id": device_id})
        return 200, {"action": action, "device_id": device_id, "data": data}

    station_id = pick_id(query, "station_id", default_station_id)
    if action == "station":
        data = tempest_get(f"/stations/{station_id}")
    elif action == "observations":
        data = tempest_get(f"/observations/station/{station_id}")
    elif action == "forecast":
        units = (query.get("units") or ["imperial"])[0]
        if units not in UNITS:
            raise UpstreamError(400, "units must be imperial or metric")
        data = tempest_get("/better_forecast", {"station_id": station_id, **UNITS[units]})
    elif action == "stats":
        data = tempest_get(f"/stats/station/{station_id}")
    else:
        raise UpstreamError(400, "unknown action")
    return 200, {"action": action, "station_id": station_id, "data": data}


def handle(user_id, raw_query):
    """-> (status, body): the admin check, then the action."""
    err = resolve_admin(user_id)
    if err:
        return err
    query = urllib.parse.parse_qs(raw_query or "")
    action = (query.get("action") or ["forecast"])[0]
    try:
        return fetch(action, query)
    except UpstreamError as e:
        return e.status, {"error": str(e)}


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            self._json(*handle(self.headers.get("X-User-Id"),
                               urllib.parse.urlparse(self.path).query))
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
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-User-Id")
        self.end_headers()
