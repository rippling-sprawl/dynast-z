#!/usr/bin/env python3
"""
Build data/nfl_trenches_{season}.json — the Trenches tab of
/football/playoff-matchups: each team's offensive line and front seven, who is
hurt, and how often each side gets home on the quarterback.

Sources, and what each is trusted for
-------------------------------------
  nflverse depth_charts   (ESPN's chart, snapshotted daily) the structure: the
                          five OL slots (LT LG C RG RT), the base front (3-4 or
                          4-3) and its seven slots, every slot's order. Only
                          the newest snapshot per team is read.
  nflverse snap_counts    who actually plays. A depth chart demotes a player
                          the day he goes on IR, so it cannot say who the
                          starter WAS; snap counts can. "Starts" is games at
                          50%+ of the unit's snaps. A regular is a lineman or
                          front-seven player with 3+ starts: the page lists the
                          ones now hurt as lost starters (Van Ginkel, 2026).
  nflverse play-by-play   per-player sacks (halves count 0.5), QB hits that
                          were not sacks, tackles for loss, and OL penalties;
                          per-team pressure: dropbacks ending in a sack or a QB
                          hit, the Manifesto's Havoc definition
                          (scripts/manifesto_stats.py), for the defense and
                          allowed by the offense, season and last four games,
                          ranked against the league.
  Sleeper /players/nfl    injury status, body part, notes and the expected
                          return date (metadata.injury_return_date), plus
                          jersey numbers.
  balldontlie             /player_injuries: the dated injury report and its
                          news line. The page re-reads it live through
                          /api/trenches, so this copy is only the fallback.

Names join the feeds (snap counts carry PFR ids, Sleeper and balldontlie their
own); gsis ids join the depth chart to play-by-play and Sleeper where present.

    python3 scripts/build_trenches.py               # rebuild
    python3 scripts/build_trenches.py --reuse       # cached nflverse files
    python3 scripts/build_trenches.py --dry-run     # print, write nothing

Needs BALLDONTLIE_API_KEY in .env for the injury report (skipped without it).
Re-run with the Manifesto build: Tuesdays, then after each playoff round.
"""
import argparse
import collections
import csv
import gzip
import io
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, "cache")

try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(ROOT, ".env"))
except ImportError:
    pass

NFLVERSE = "https://github.com/nflverse/nflverse-data/releases/download"
DEPTH_URL = NFLVERSE + "/depth_charts/depth_charts_{season}.csv"
SNAPS_URL = NFLVERSE + "/snap_counts/snap_counts_{season}.csv"
PBP_URL = NFLVERSE + "/pbp/play_by_play_{season}.csv.gz"
SLEEPER_URL = "https://api.sleeper.app/v1/players/nfl"
BDL_API = "https://api.balldontlie.io/nfl/v1"

# Every feed's spelling -> the schedule's and the logos'.
ABBR = {"LA": "LAR", "WAS": "WSH", "JAC": "JAX", "OAK": "LV", "SD": "LAC", "STL": "LAR"}
OL_SLOTS = ["LT", "LG", "C", "RG", "RT"]
FRONT_SLOTS = {
    "3-4": ["WLB", "RDE", "NT", "LDE", "SLB", "RILB", "LILB"],
    "4-3": ["RDE", "RDT", "LDT", "LDE", "WLB", "MLB", "SLB"],
}
OL_POS = {"T", "G", "C", "OL", "OT", "OG"}
FRONT_POS = {"DE", "DT", "NT", "DL", "LB", "OLB", "ILB", "MLB", "EDGE"}
START_PCT = 0.5        # a start: half the unit's snaps or more
REGULAR_STARTS = 3     # a regular: this many starts
LAST_N = 4             # the "lately" window, in team games
SUFFIXES = {"jr", "sr", "ii", "iii", "iv", "v"}


def abbr(t):
    t = (t or "").strip().upper()
    return ABBR.get(t, t)


def norm(name):
    """'Marvin Harrison Jr.' -> 'marvin harrison'; "D'Andre" -> 'dandre'."""
    words = re.sub(r"[^a-z0-9 ]", "", str(name or "").lower().replace("-", " ")).split()
    return " ".join(w for w in words if w not in SUFFIXES)


def loose(name):
    """'Gregory Rousseau' and 'Greg Rousseau' -> 'g rousseau': the fallback
    join when the feeds spell a first name differently."""
    words = norm(name).split()
    return f"{words[0][0]} {words[-1]}" if len(words) > 1 else norm(name)


def loose_index(table):
    """{(team, norm name): v} -> {(team, loose name): v}, keeping only the
    loose names one player holds on his team."""
    seen = collections.Counter((t, loose(n)) for t, n in table)
    return {(t, loose(n)): v for (t, n), v in table.items() if seen[(t, loose(n))] == 1}


def fetch(url, path, reuse, label):
    if reuse and os.path.exists(path) and os.path.getsize(path):
        print(f"{label}: using cached {os.path.relpath(path, ROOT)}")
    else:
        print(f"{label}: downloading {url}")
        res = subprocess.run(["curl", "-sfL", "--max-time", "600", "-o", path, url])
        if res.returncode != 0 or not os.path.getsize(path):
            sys.exit(f"{label} download failed")
    return path


# ---------- depth chart ----------

def load_depth(path):
    """-> {team: {"front": "3-4", "slots": {slot: [(rank, row), ...]}}} off
    each team's newest snapshot."""
    newest = {}
    with open(path, newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            t = abbr(r["team"])
            if r["dt"] > newest.get(t, ""):
                newest[t] = r["dt"]
    out = {}
    with open(path, newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            t = abbr(r["team"])
            if r["dt"] != newest[t]:
                continue
            team = out.setdefault(t, {"front": None, "slots": collections.defaultdict(list),
                                      "asOf": r["dt"]})
            grp, slot = r["pos_grp"], r["pos_abb"]
            if grp.startswith("Base ") and grp.endswith(" D"):
                front = grp[5:-2]
                if front in FRONT_SLOTS and slot in FRONT_SLOTS[front]:
                    team["front"] = front
                    team["slots"][slot].append((int(r["pos_rank"]), r))
            elif slot in OL_SLOTS and grp != "Special Teams":
                # The offense's personnel groups repeat the line; keep one.
                if not any(x[1]["player_name"] == r["player_name"] for x in team["slots"][slot]):
                    team["slots"][slot].append((int(r["pos_rank"]), r))
    for t in out.values():
        for s in t["slots"].values():
            s.sort(key=lambda x: x[0])
    return out


# ---------- snap counts ----------

def load_snaps(path):
    """-> ({(team, norm name): {...}}, {team: games played}) for linemen and
    the front seven."""
    players = {}
    team_games = collections.defaultdict(set)
    with open(path, newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    for r in rows:
        team_games[abbr(r["team"])].add((int(r["week"]), r["game_type"], r["game_id"]))
    order = {t: [g[2] for g in sorted(gs)] for t, gs in team_games.items()}
    for r in rows:
        pos = (r["position"] or "").upper()
        unit = "off" if pos in OL_POS else "def" if pos in FRONT_POS else None
        if not unit:
            continue
        t = abbr(r["team"])
        key = (t, norm(r["player"]))
        p = players.setdefault(key, {"name": r["player"], "pos": pos, "unit": unit,
                                     "games": {}, "pfr": r["pfr_player_id"]})
        pct = float(r[f"{'offense' if unit == 'off' else 'defense'}_pct"] or 0)
        snaps = int(float(r[f"{'offense' if unit == 'off' else 'defense'}_snaps"] or 0))
        if snaps:
            p["games"][r["game_id"]] = (pct, snaps)
    for (t, _), p in players.items():
        games = order[t]
        g = p["games"]
        starts = sum(1 for v in g.values() if v[0] >= START_PCT)
        last = games[-LAST_N:]
        p["summary"] = {
            "gp": len(g),
            "starts": starts,
            "teamGames": len(games),
            # Share of the unit's snaps in the games he played.
            "pct": round(100 * sum(v[0] for v in g.values()) / len(g)) if g else 0,
            # The last four team games, oldest first: % of snaps, null if he did not play.
            "recent": [round(100 * g[x][0]) if x in g else None for x in last],
            "lastGame": round(100 * g[games[-1]][0]) if games and games[-1] in g else 0,
        }
    return players, {t: len(v) for t, v in order.items()}


# ---------- play-by-play ----------

def load_pbp(path):
    """-> (per player gsis id {sacks, hits, tfl, pen, holds, falseStarts},
           per team {off: {...}, def: {...}} season and last-four)."""
    per = collections.defaultdict(lambda: {"sacks": 0.0, "hits": 0, "tfl": 0.0, "pen": 0})
    games = collections.defaultdict(lambda: collections.defaultdict(
        lambda: {"off": [0, 0, 0, 0], "def": [0, 0, 0, 0]}))   # team -> game -> [db, press, sacks, hits]
    game_order = collections.defaultdict(dict)
    with gzip.open(path, "rt", encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            if r["season_type"] not in ("REG", "POST"):
                continue
            gid = r["game_id"]
            if r.get("penalty") == "1" and r.get("penalty_player_id"):
                try:
                    yards = float(r.get("penalty_yards") or 0)
                except ValueError:
                    yards = 0
                if yards > 0:
                    per[r["penalty_player_id"]]["pen"] += 1
            if not r["posteam"] or not r["defteam"] or r["play_type"] not in ("pass", "run"):
                continue
            off, dfn = abbr(r["posteam"]), abbr(r["defteam"])
            order = (0 if r["season_type"] == "REG" else 1, int(r["week"]))
            game_order[off][gid] = order
            game_order[dfn][gid] = order
            for k in ("tackle_for_loss_1_player_id", "tackle_for_loss_2_player_id"):
                if r.get(k):
                    per[r[k]]["tfl"] += 1 if not r.get("tackle_for_loss_2_player_id") else 0.5
            if r.get("qb_dropback") != "1":
                continue
            sack, hit = r.get("sack") == "1", r.get("qb_hit") == "1"
            go, gd = games[off][gid]["off"], games[dfn][gid]["def"]
            for g in (go, gd):
                g[0] += 1
                g[1] += 1 if sack or hit else 0
                g[2] += 1 if sack else 0
                g[3] += 1 if hit and not sack else 0
            sackers = set()
            if r.get("sack_player_id"):
                per[r["sack_player_id"]]["sacks"] += 1
                sackers.add(r["sack_player_id"])
            for k in ("half_sack_1_player_id", "half_sack_2_player_id"):
                if r.get(k):
                    per[r[k]]["sacks"] += 0.5
                    sackers.add(r[k])
            for k in ("qb_hit_1_player_id", "qb_hit_2_player_id"):
                if r.get(k) and r[k] not in sackers:
                    per[r[k]]["hits"] += 1

    def roll(gs):
        db, pr, sk, ht = (sum(g[i] for g in gs) for i in range(4))
        return {"dropbacks": db, "pressures": pr, "sacks": sk, "hits": ht,
                "pressRate": round(100 * pr / db, 1) if db else None,
                "sackRate": round(100 * sk / db, 1) if db else None,
                "games": len(gs)}

    teams = {}
    for t, by_game in games.items():
        ids = sorted(by_game, key=lambda g: game_order[t][g])
        recent = ids[-LAST_N:]
        teams[t] = {
            side: {"season": roll([by_game[g][side] for g in ids]),
                   "recent": roll([by_game[g][side] for g in recent])}
            for side in ("off", "def")
        }
    # Ranks across the league, 1 the best: the defense high, the offense low.
    for side, best_high in (("def", True), ("off", False)):
        for span in ("season", "recent"):
            for stat in ("pressRate", "sackRate"):
                vals = sorted(((t[side][span][stat], a) for a, t in teams.items()
                               if t[side][span][stat] is not None), reverse=best_high)
                for i, (v, a) in enumerate(vals):
                    prev = vals[i - 1] if i else None
                    rk = teams[prev[1]][side][span][stat + "Rank"] if prev and prev[0] == v else i + 1
                    teams[a][side][span][stat + "Rank"] = rk
    return per, teams


# ---------- injuries ----------

def load_sleeper(reuse):
    path = os.path.join(CACHE, "sleeper_players.json")
    fresh = os.path.exists(path) and time.time() - os.path.getmtime(path) < 86400
    if not ((reuse or fresh) and os.path.exists(path)):
        fetch(SLEEPER_URL, path, False, "Sleeper players")
    else:
        print(f"Sleeper players: using cached {os.path.relpath(path, ROOT)}")
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    by_name, by_gsis = {}, {}
    for p in data.values():
        t = abbr(p.get("team"))
        if not t:
            continue
        by_name[(t, norm(p.get("full_name")))] = p
        g = (p.get("gsis_id") or "").strip()
        if g:
            by_gsis[g] = p
    return by_name, by_gsis


def bdl_injuries():
    """-> {(team, norm name): {status, comment, date}} league-wide, or {}
    without a key."""
    key = os.environ.get("BALLDONTLIE_API_KEY", "")
    if not key:
        print("balldontlie: BALLDONTLIE_API_KEY not set, skipping the injury report")
        return {}
    out, cursor = {}, None
    while True:
        params = {"per_page": 100}
        if cursor:
            params["cursor"] = cursor
        url = f"{BDL_API}/player_injuries?{urllib.parse.urlencode(params)}"
        req = urllib.request.Request(url, headers={"Authorization": key})
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                body = json.load(resp)
        except urllib.error.HTTPError as e:
            print(f"balldontlie: {e.code}, keeping what was read")
            break
        for r in body.get("data", []):
            p = r.get("player") or {}
            t = abbr((p.get("team") or {}).get("abbreviation"))
            name = f"{p.get('first_name', '')} {p.get('last_name', '')}"
            out[(t, norm(name))] = {"status": r.get("status"), "comment": r.get("comment"),
                                    "date": (r.get("date") or "")[:10]}
        cursor = (body.get("meta") or {}).get("next_cursor")
        if not cursor:
            break
    print(f"balldontlie: {len(out)} injury report entries")
    return out


def sleeper_injury(sp):
    if not sp or not sp.get("injury_status"):
        return None
    meta = sp.get("metadata") or {}
    return {"status": sp.get("injury_status"), "part": sp.get("injury_body_part"),
            "note": sp.get("injury_notes"), "ret": meta.get("injury_return_date"),
            "practice": sp.get("practice_participation")}


# ---------- assemble ----------

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--season", type=int, default=2026)
    ap.add_argument("--reuse", action="store_true", help="use cached nflverse files")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    s = args.season
    os.makedirs(CACHE, exist_ok=True)

    depth = load_depth(fetch(DEPTH_URL.format(season=s), os.path.join(CACHE, f"depth_charts_{s}.csv"),
                             args.reuse, "Depth charts"))
    snaps, team_games = load_snaps(fetch(SNAPS_URL.format(season=s), os.path.join(CACHE, f"snap_counts_{s}.csv"),
                                         args.reuse, "Snap counts"))
    # The Manifesto's copy of the same file, so the two builds share one download.
    per, pressure = load_pbp(fetch(PBP_URL.format(season=s), os.path.join(CACHE, f"pbp_{s}.csv.gz"),
                                   args.reuse, "Play-by-play"))
    sl_name, sl_gsis = load_sleeper(args.reuse)
    bdl = bdl_injuries()
    snaps_l, sl_name_l, bdl_l = loose_index(snaps), loose_index(sl_name), loose_index(bdl)

    out_teams = {}
    for t, d in sorted(depth.items()):
        players = {}
        by_name = {}   # norm name -> pid, so the feeds' ids meet in one card

        def player(name, gsis, unit, pos=None):
            """One player's card, keyed by gsis id (or name)."""
            gsis = (gsis or "").strip()
            key = (t, norm(name))
            if key[1] in by_name or "~" + loose(name) in by_name:
                return by_name.get(key[1]) or by_name["~" + loose(name)]
            sp = sl_gsis.get(gsis) if gsis else None
            lkey = (t, loose(name))
            sp = sp if sp and abbr(sp.get("team")) == t else sl_name.get(key) or sl_name_l.get(lkey) or sp
            if not gsis and sp:
                gsis = (sp.get("gsis_id") or "").strip()
            pid = gsis or "n:" + norm(name)
            if pid in players:
                return pid
            sn = snaps.get(key) or snaps_l.get(lkey)
            st = per.get(gsis) if gsis else None
            card = {"name": name, "unit": unit,
                    "pos": (sp or {}).get("position") or (sn or {}).get("pos") or pos,
                    "num": (sp or {}).get("number"),
                    "snaps": (sn or {}).get("summary")}
            if st:
                if unit == "def":
                    card["stats"] = {"sacks": st["sacks"], "hits": st["hits"], "tfl": st["tfl"]}
                else:
                    card["stats"] = {"pen": st["pen"]}
            inj = {}
            si = sleeper_injury(sp)
            if si:
                inj["sleeper"] = si
            bi = bdl.get(key) or bdl_l.get(lkey)
            if bi:
                inj["bdl"] = bi
            if inj:
                card["inj"] = inj
            players[pid] = card
            by_name[key[1]] = pid
            by_name["~" + loose(name)] = pid
            return pid

        slots = {"off": [], "def": []}
        for unit, names in (("off", OL_SLOTS), ("def", FRONT_SLOTS.get(d["front"], []))):
            for slot in names:
                depth_ids = [player(r["player_name"], r.get("gsis_id"), unit, slot)
                             for _, r in d["slots"].get(slot, [])]
                slots[unit].append({"slot": slot, "depth": depth_ids})

        # Regulars off the snap counts: the page shows the hurt ones as lost.
        regulars = {"off": [], "def": []}
        for (tt, _), sn in snaps.items():
            if tt != t or sn["summary"]["starts"] < REGULAR_STARTS:
                continue
            pid = player(sn["name"], None, sn["unit"], sn["pos"])
            regulars[sn["unit"]].append(pid)
        for unit in regulars:
            regulars[unit].sort(key=lambda p: -(players[p]["snaps"] or {}).get("starts", 0))

        out_teams[t] = {"front": d["front"], "depthAsOf": d["asOf"], "teamGames": team_games.get(t),
                        "slots": slots, "regulars": regulars, "players": players,
                        "pressure": pressure.get(t)}

    doc = {
        "season": s,
        "builtAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "lastN": LAST_N,
        "startPct": START_PCT,
        "regularStarts": REGULAR_STARTS,
        "sources": {
            "depth": "nflverse depth_charts (ESPN), newest snapshot",
            "snaps": "nflverse snap_counts (PFR)",
            "pressure": "nflverse play-by-play: dropbacks ending in a sack or QB hit",
            "injuries": "Sleeper /players/nfl and balldontlie /player_injuries",
        },
        "teams": out_teams,
    }
    if args.dry_run:
        m = out_teams.get("MIN")
        print(json.dumps(m, indent=1)[:4000] if m else "no MIN")
        return
    path = os.path.join(ROOT, "data", f"nfl_trenches_{s}.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(doc, f, indent=1, ensure_ascii=False)
        f.write("\n")
    print(f"Wrote {os.path.relpath(path, ROOT)}: {len(out_teams)} teams")


if __name__ == "__main__":
    main()
