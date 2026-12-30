#!/usr/bin/env python3
"""
Build data/ncaaf_playoffs_<season>.json for /ncaaf/games/playoffs: every FBS
postseason game (the CFP bracket and the bowls) and, for each team in one,
what the matchup page sets side against side.

The page is /football/playoff-matchups' template, cut for college football.
That page reads the Playoff Manifesto build, the committed NFL schedule and
the quarter_splits store. College football has none of those, so this one
file carries all of it:

    games    one row per postseason game: round (r1, qf, sf, nc, or bowl),
             bowl name, kickoff, neutral site, score once final, and the
             book's spread and total when the source has them.
    teams    each postseason team: rankings (CFP seed, committee and AP
             rank), SRS, turnover and sack margins, red-zone TD rate, the
             front's per-game numbers, and every game it played with its
             quarter line and the passer it faced.
    opps     name and logo for every opponent in those logs, FCS included.
    ranked   the committee's top 25: the college stand-in for the NFL page's
             "playoff teams".

SRS
---
College football has no published SRS on our sources, so it is solved here
the way Pro Football Reference defines it. A team's rating is its average
margin plus its opponents' average rating, iterated to a fixed point. Only
FBS-vs-FBS games count: FCS opponents would need their own ratings, and a
60-point win over one says little. OSRS and DSRS split the same solve into
points scored and allowed against the league average, so OSRS + DSRS = SRS.
There is no home-field term, the same as PFR's. Ranks run over every FBS team.

FBS membership
--------------
Read off the FBS scoreboards: every game there has an FBS team in it, so an
FBS team shows up all season and an FCS guest once or twice. Six or more
appearances is FBS.

Usage
-----
    python3 scripts/build_ncaaf_playoffs.py --dry-run     # summary, no write
    python3 scripts/build_ncaaf_playoffs.py               # write the file
    python3 scripts/build_ncaaf_playoffs.py --refresh     # re-fetch everything

Re-run it as results come in. Raw responses are cached under
data/cache/ncaaf/ (gitignored), and the postseason scoreboard re-fetches
itself after an hour.
"""
import argparse
import datetime as dt
import importlib
import json
import os
import re
import subprocess
import sys
import urllib.request
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))

LOGO_DIR = os.path.join(ROOT, "assets", "icons", "ncaaf")
LOGO_SIZES = (64, 128)
FBS_MIN_GAMES = 6
MIN_UPCOMING = 5

ROUND_RES = [
    ("nc", re.compile(r"national championship", re.I)),
    ("sf", re.compile(r"playoff semifinal", re.I)),
    ("qf", re.compile(r"playoff quarterfinal", re.I)),
    ("r1", re.compile(r"playoff first round", re.I)),
]


def round_of(name):
    for key, rx in ROUND_RES:
        if name and rx.search(name):
            return key
    return "bowl"


# Bowls whose own name is two or three words before "Bowl"; any other keeps
# one word, which drops the sponsor ("Valero Alamo Bowl" -> "Alamo Bowl").
MULTI_WORD = ("New Orleans", "New Mexico", "Las Vegas", "Music City", "Boca Raton",
              "Armed Forces", "Myrtle Beach", "First Responder", "Idaho Potato",
              "Duke's Mayo", "Salute to Veterans", "San Juan", "Puerto Rico", "Texas",
              "Kinder's Texas")


def bowl_name(name):
    """The game's own name, without the CFP round in front or the presenting
    sponsor behind: 'College Football Playoff Quarterfinal at the Vrbo Fiesta
    Bowl' -> 'Vrbo Fiesta Bowl'."""
    if not name:
        return None
    m = re.search(r" at the (.+)$", name)
    s = m.group(1) if m else name
    return re.sub(r"\s+(Pres\.|Presented)\s.*$", "", s).strip()


def short_bowl(name):
    """Bowl name without sponsors, for the season log: 'Fiesta Bowl'."""
    s = bowl_name(name)
    if not s:
        return None
    if "National Championship" in s:
        return "National Championship"
    if re.search(r"first round", s, re.I):
        return "CFP First Round"
    m = re.match(r"^(.*?)\bBowl\b", s)
    if not m:
        return s
    words = m.group(1).split()
    for k in (3, 2):
        if len(words) >= k and " ".join(words[-k:]) in MULTI_WORD:
            return " ".join(words[-k:]) + " Bowl"
    return (words[-1] + " Bowl") if words else s


# ---------- SRS ----------

def solve_srs(results, teams):
    """results: [(a, b, pa, pb)] FBS-vs-FBS finals. -> {team: (srs, osrs, dsrs)}"""
    games = defaultdict(list)    # team -> [(opp, pf, pa)]
    for a, b, sa, sb in results:
        games[a].append((b, sa, sb))
        games[b].append((a, sb, sa))
    teams = [t for t in teams if games[t]]
    total_pts = sum(pf for t in teams for _, pf, _ in games[t])
    n_sides = sum(len(games[t]) for t in teams)
    lg = total_pts / n_sides
    off = {t: 0.0 for t in teams}
    de = {t: 0.0 for t in teams}
    for _ in range(500):
        n_off, n_de = {}, {}
        for t in teams:
            g = games[t]
            # Expected points for t against o: lg + off[t] - de[o].
            n_off[t] = sum(pf - lg + de[o] for o, pf, _ in g) / len(g)
            n_de[t] = sum(lg - pa + off[o] for o, _, pa in g) / len(g)
        mo = sum(n_off.values()) / len(teams)
        md = sum(n_de.values()) / len(teams)
        delta = max(abs(n_off[t] - mo - off[t]) + abs(n_de[t] - md - de[t]) for t in teams)
        off = {t: n_off[t] - mo for t in teams}
        de = {t: n_de[t] - md for t in teams}
        if delta < 1e-6:
            break
    return {t: (off[t] + de[t], off[t], de[t]) for t in teams}, lg


def rank_map(values, desc=True):
    """{key: value or None} -> {key: rank}, ties sharing the better rank, None unranked."""
    items = [(k, v) for k, v in values.items() if v is not None]
    items.sort(key=lambda kv: kv[1], reverse=desc)
    out, prev, prev_rank = {}, None, 0
    for i, (k, v) in enumerate(items):
        r = prev_rank if prev is not None and v == prev else i + 1
        out[k] = r
        prev, prev_rank = v, r
    return out


# ---------- logos ----------

DARK_SURFACE = "#1b1b22"     # the page's dark table surface, where log opponents sit


def _lum(hex_color):
    h = (hex_color or "#000000").lstrip("#")
    r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def logo_contrast(path, bg):
    """How far a logo's opaque pixels sit from `bg` in luminance (0-1). None
    without Pillow, which is optional: the build then takes the first variant."""
    try:
        from PIL import Image
    except ImportError:
        return None
    im = Image.open(path).convert("RGBA")
    px = [p for p in im.getdata() if p[3] > 200]
    if not px:
        return 0.0
    # The share of the mark that stands clear of the background: a logo with a
    # white outline reads even when its fill matches the color behind it.
    b = _lum(bg)
    clear = sum(1 for r, g, bl, _ in px
                if abs(0.2126 * r / 255 + 0.7152 * g / 255 + 0.0722 * bl / 255 - b) > 0.25)
    return clear / len(px)


def logo_variants(src, team_id):
    """The team's logos, best first for its own color behind it: the variant made
    for that color, then the white mark, then ESPN's dark-mode logo, then the default."""
    try:
        t = src.team(team_id)
    except Exception:  # noqa: BLE001
        return []
    by_rel = {}
    for l in t.get("logos") or []:
        for r in l.get("rel") or []:
            by_rel.setdefault(r, l.get("href"))
    order = ["primary_logo_on_primary_color", "primary_logo_white", "dark", "default"]
    return [(r, by_rel[r]) for r in order if by_rel.get(r)]


def pick_logo(src, team_id, bg, dry, min_clear=0.3):
    """Download variants in order until one stands clear of `bg`. -> (path, missing)."""
    first = None
    for rel, url in logo_variants(src, team_id):
        path, miss = logo_for(team_id, url, dry, "%s-%s" % (team_id, rel.split("_")[-1]))
        if miss:
            continue
        first = first or (path, miss)
        c = logo_contrast(os.path.join(LOGO_DIR, "128", os.path.basename(path).replace("{size}", "")), bg)
        if c is None or c >= min_clear:
            return path, False
    return first or (None, True)


def logo_for(team_id, url, dry, name=None):
    """Local logo path (the page picks the size), downloading on first use.
    Returns (path_template, missing). `name` is the file stem, team_id by default."""
    name = name or team_id
    rel = "/assets/icons/ncaaf/{size}/%s.png" % name
    have = all(os.path.exists(os.path.join(LOGO_DIR, str(s), "%s.png" % name)) for s in LOGO_SIZES)
    if have:
        return rel, False
    if dry or not url:
        return url, True
    src = os.path.join(ROOT, "data", "cache", "ncaaf", "logos", "%s.png" % name)
    try:
        if not os.path.exists(src):
            os.makedirs(os.path.dirname(src), exist_ok=True)
            req = urllib.request.Request(url, headers={"User-Agent": "dynast-z-build/1.0"})
            with urllib.request.urlopen(req, timeout=30) as r, open(src, "wb") as f:
                f.write(r.read())
        for s in LOGO_SIZES:
            d = os.path.join(LOGO_DIR, str(s))
            os.makedirs(d, exist_ok=True)
            subprocess.run(["sips", "-Z", str(s), src, "--out", os.path.join(d, "%s.png" % name)],
                           check=True, capture_output=True)
        return rel, False
    except Exception as e:  # noqa: BLE001
        print("  logo %s failed: %s" % (team_id, e), file=sys.stderr)
        return url, True


# ---------- build ----------

def num(x):
    try:
        return float(x) if x is not None else None
    except (TypeError, ValueError):
        return None


def per_game(x, gp):
    return round(x / gp, 2) if x is not None and gp else None


def build(src, season, dry):
    weeks = src.regular_weeks()
    print("weeks", weeks[0], "-", weeks[-1])
    reg = []
    for w in weeks:
        reg.extend(src.scoreboard(w))
    post = src.scoreboard(None, post=True)
    print("regular-season games", len(reg), "postseason", len(post))

    # Who is FBS: six or more FBS-scoreboard appearances.
    seen = defaultdict(int)
    info = {}                        # id -> side dict (latest)
    for g in reg + post:
        for s in (g["away"], g["home"]):
            if s and s["id"] and not s["id"].startswith("-"):
                info[s["id"]] = s
    for g in reg:
        for s in (g["away"], g["home"]):
            seen[s["id"]] += 1
    fbs = {t for t, n in seen.items() if n >= FBS_MIN_GAMES}
    print("FBS teams", len(fbs))

    # Abbreviation per id, unique.
    abbr = {}
    used = {}
    for tid in sorted(info, key=lambda x: (x not in fbs, int(x) if x.isdigit() else 0)):
        a = info[tid]["abbr"] or tid
        if a in used and used[a] != tid:
            a = a + "-" + tid
        used[a] = tid
        abbr[tid] = a

    finals = [g for g in reg + post if g["status"] == "final" and g["away"] and g["home"]
              and g["away"]["score"] is not None and g["home"]["score"] is not None]

    # SRS on FBS-vs-FBS finals.
    srs_in = [(g["away"]["id"], g["home"]["id"], g["away"]["score"], g["home"]["score"])
              for g in finals if g["away"]["id"] in fbs and g["home"]["id"] in fbs]
    srs, lg_pts = solve_srs(srs_in, fbs)
    srs_ranks = {k: rank_map({t: v[i] for t, v in srs.items()}) for i, k in enumerate(("srs", "osrs", "dsrs"))}
    print("SRS solved over %d games, league %.1f ppg" % (len(srs_in), lg_pts))

    # The postseason: FBS vs FBS only, both sides known.
    pgames = [g for g in post if g["away"] and g["home"]
              and g["away"]["id"] in fbs and g["home"]["id"] in fbs]
    tbd = [g for g in post if g["away"] and g["home"]
           and (g["away"]["id"].startswith("-") or g["home"]["id"].startswith("-"))
           and round_of(g["name"]) != "bowl"]
    post_ids = sorted({s["id"] for g in pgames for s in (g["away"], g["home"])})
    print("postseason FBS games", len(pgames), "teams", len(post_ids), "TBD CFP games", len(tbd))

    # Rankings.
    rk = src.rankings()

    def by_id(poll, field="rank"):
        return {r["id"]: r[field] for r in rk.get(poll, []) if r.get(field)}
    seeds = by_id("cfpSeed")
    cfp = by_id("cfp")
    ap = by_id("ap")
    ranked_ids = list(cfp) or list(ap)

    # Team stats over all of FBS, for league-wide ranks.
    stats = {}
    for i, tid in enumerate(sorted(fbs)):
        try:
            stats[tid] = src.team_stats(tid)
        except Exception as e:  # noqa: BLE001
            print("  stats %s failed: %s" % (tid, e), file=sys.stderr)
            stats[tid] = None
    print("team stats", sum(1 for v in stats.values() if v), "of", len(fbs))

    def stat(tid, key):
        s = stats.get(tid)
        return num(s.get(key)) if s else None

    derived = {}
    for tid in fbs:
        tk, gv = stat(tid, "miscellaneous.totalTakeaways"), stat(tid, "miscellaneous.totalGiveaways")
        sk, sa = stat(tid, "defensive.sacks"), stat(tid, "passing.sacks")
        rz = stat(tid, "miscellaneous.redzoneTouchdownPct")
        gp = stat(tid, "general.gamesPlayed") or stat(tid, "defensive.teamGamesPlayed")
        derived[tid] = {
            "to": tk - gv if tk is not None and gv is not None else None,
            "sack": sk - sa if sk is not None and sa is not None else None,
            # 0 is how ESPN reports "no data" for red zone: a bowl team with
            # no red-zone touchdowns all season does not exist.
            "rz": rz if rz else None,
            "gp": gp,
        }
    to_rank = rank_map({t: d["to"] for t, d in derived.items()})
    sack_rank = rank_map({t: d["sack"] for t, d in derived.items()})
    rz_rank = rank_map({t: d["rz"] for t, d in derived.items()})

    # Every game of each postseason team, and the passer it faced.
    games_of = defaultdict(list)
    for g in reg + post:
        if not g["away"] or not g["home"]:
            continue
        for me, op in (("away", "home"), ("home", "away")):
            games_of[g[me]["id"]].append((g, me, op))

    leaders = {}
    need = {g["id"] for tid in post_ids for g, _, _ in games_of[tid] if g["status"] == "final"}
    print("passing leaders for", len(need), "games")
    for i, eid in enumerate(sorted(need)):
        try:
            leaders[eid] = src.game_leaders(eid)
        except Exception as e:  # noqa: BLE001
            print("  leaders %s failed: %s" % (eid, e), file=sys.stderr)
        if i and i % 100 == 0:
            print("  ...", i)

    max_reg = max(weeks)
    post_order = {g["id"]: i for i, g in enumerate(sorted(
        [g for g in post if g["status"] == "final"], key=lambda g: g["date"] or ""))}

    teams_out, opps = {}, {}
    logos = {}

    def logo(tid):
        if tid not in logos:
            logos[tid] = logo_for(tid, (info.get(tid) or {}).get("logo"), dry)
        return logos[tid]

    for tid in post_ids:
        s = info[tid]
        missing = []
        log = []
        for g, me, op in sorted(games_of[tid], key=lambda x: x[0]["date"] or ""):
            o = g[op]
            e = {"opp": abbr[o["id"]], "home": me == "home" and not g["neutral"], "neutral": g["neutral"],
                 "date": (g["date"] or "")[:10], "fcs": o["id"] not in fbs}
            if g["post"]:
                if g["status"] != "final":
                    continue          # an upcoming bowl is the matchup itself, not the log
                e["week"] = max_reg + 1 + sum(1 for x in games_of[tid]
                                              if x[0]["post"] and x[0]["status"] == "final"
                                              and post_order.get(x[0]["id"], 0) < post_order[g["id"]])
                e["label"] = short_bowl(g["name"]) or "Bowl"
                e["post"] = True
            else:
                e["week"] = g["week"]
            if g["status"] == "final" and g[me]["score"] is not None:
                pf, pa = int(g[me]["score"]), int(g[op]["score"])
                e.update(pf=pf, pa=pa, result="W" if pf > pa else "L" if pf < pa else "T")
                lm, lo = g[me]["line"], g[op]["line"]
                if len(lm) >= 4 and len(lo) >= 4:
                    e["q"] = {"pf": [int(x) for x in lm[:4]] + [int(sum(lm[4:]))],
                              "pa": [int(x) for x in lo[:4]] + [int(sum(lo[4:]))]}
                qb = (leaders.get(g["id"]) or {}).get(o["id"])
                if qb:
                    e["qb"] = qb
            log.append(e)
            if abbr[o["id"]] not in opps and o["id"] not in post_ids:
                lp, lm = pick_logo(src, o["id"], DARK_SURFACE, dry, min_clear=0.2)
                if lm:
                    lp, _ = logo(o["id"])
                opps[abbr[o["id"]]] = {"name": o["name"], "logo": lp, "fcs": o["id"] not in fbs}
        if any("pf" in e and "q" not in e for e in log):
            missing.append("quarters")
        if any("pf" in e and "qb" not in e for e in log):
            missing.append("qb")

        st = stats.get(tid)
        d = derived.get(tid, {})
        if not st:
            missing.append("stats")
        gp = d.get("gp")
        tk, gv = stat(tid, "miscellaneous.totalTakeaways"), stat(tid, "miscellaneous.totalGiveaways")
        sk, sa = stat(tid, "defensive.sacks"), stat(tid, "passing.sacks")
        if d.get("rz") is None:
            missing.append("rz")
        lp, lmiss = pick_logo(src, tid, "#" + (s.get("color") or "000000"), dry)
        if lmiss:
            lp, lmiss = logo(tid)
        if lmiss:
            missing.append("logo")
        sv = srs.get(tid)
        teams_out[abbr[tid]] = {
            "abbr": abbr[tid], "id": tid,
            "team": s["name"], "full": s["full"],
            "color": "#" + s["color"] if s.get("color") else None,
            "logo": lp,
            "cfpSeed": seeds.get(tid), "cfpRank": cfp.get(tid), "apRank": ap.get(tid),
            "srs": {
                "srs": round(sv[0], 2), "osrs": round(sv[1], 2), "dsrs": round(sv[2], 2),
                "ranks": {k: srs_ranks[k].get(tid) for k in srs_ranks},
            } if sv else None,
            "raw": {
                "takeaways": int(tk) if tk is not None else None,
                "giveaways": int(gv) if gv is not None else None,
                "turnovers": int(d["to"]) if d.get("to") is not None else None,
                "sacks": sk, "sacksAllowed": sa,
                "sackDiff": d.get("sack"),
            },
            "toRank": to_rank.get(tid), "sackRank": sack_rank.get(tid),
            "eff": {"off": {"redZone": {"pct": d.get("rz"), "rank": rz_rank.get(tid)} if d.get("rz") else None}},
            "front": {
                "gp": gp,
                "sacksPg": per_game(sk, gp),
                "tflPg": per_game(stat(tid, "defensive.tacklesForLoss"), gp),
                "stuffsPg": per_game(stat(tid, "defensive.stuffs"), gp),
                "sacksAllowedPg": per_game(sa, gp),
                "passAtt": stat(tid, "passing.passingAttempts"),
                "sackRateAllowed": round(100 * sa / (sa + stat(tid, "passing.passingAttempts")), 1)
                if sa is not None and stat(tid, "passing.passingAttempts") else None,
            },
            "games": log,
            "missing": missing,
        }

    games_out = []
    for g in sorted(pgames, key=lambda g: g["date"] or ""):
        r = round_of(g["name"])
        games_out.append({
            "id": g["id"], "round": r, "name": bowl_name(g["name"]), "short": short_bowl(g["name"]),
            "date": g["date"], "away": abbr[g["away"]["id"]], "home": abbr[g["home"]["id"]],
            "neutral": g["neutral"], "venue": g["venue"], "status": g["status"],
            "score": [int(g["away"]["score"]), int(g["home"]["score"])]
            if g["status"] == "final" else None,
            "vegas": g["vegas"] if g["status"] != "final" else None,
        })
    for g in tbd:
        games_out.append({"id": g["id"], "round": round_of(g["name"]), "name": bowl_name(g["name"]),
                          "short": short_bowl(g["name"]), "date": g["date"], "away": None, "home": None,
                          "neutral": g["neutral"], "venue": g["venue"], "status": "tbd"})

    return {
        "season": src.SEASON if hasattr(src, "SEASON") else season,
        "builtAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "source": src.__name__.split(".")[-1],
        "fbsCount": len(fbs),
        "leaguePpg": round(lg_pts, 2),
        "regWeeks": max_reg,
        "ranked": [abbr[t] for t in ranked_ids if t in abbr],
        "teams": teams_out,
        "opps": opps,
        "games": games_out,
    }


def verify(doc):
    errs = []
    up = [g for g in doc["games"] if g["status"] == "scheduled"]
    if len(up) < MIN_UPCOMING:
        errs.append("only %d upcoming games (need %d)" % (len(up), MIN_UPCOMING))
    for g in doc["games"]:
        if g["status"] == "tbd":
            continue
        for side in ("away", "home"):
            if g[side] not in doc["teams"]:
                errs.append("game %s: %s missing from teams" % (g["id"], g[side]))
    for a, t in doc["teams"].items():
        for e in t["games"]:
            if "q" in e and (sum(e["q"]["pf"]) != e["pf"] or sum(e["q"]["pa"]) != e["pa"]):
                errs.append("%s wk %s: quarter line does not sum to %d-%d" % (a, e["week"], e["pf"], e["pa"]))
    return errs


def summary(doc):
    print("\n%d teams, %d games (%s)" % (len(doc["teams"]), len(doc["games"]), doc["source"]))
    for g in doc["games"]:
        v = g.get("vegas") or {}
        print("  %-5s %-10s %-6s %-6s %-22s %s" % (
            g["round"], g["status"], g["away"] or "TBD", g["home"] or "TBD",
            (g.get("short") or "")[:22], ("line %s / %s" % (v.get("spread"), v.get("total"))) if v else ""))
    top = sorted(doc["teams"].values(), key=lambda t: -(t["srs"] or {}).get("srs", -99))[:8]
    print("top SRS among postseason teams:",
          ", ".join("%s %.1f (#%s)" % (t["abbr"], t["srs"]["srs"], t["srs"]["ranks"]["srs"]) for t in top if t["srs"]))
    miss = defaultdict(list)
    for a, t in doc["teams"].items():
        for m in t["missing"]:
            miss[m].append(a)
    for k, v in miss.items():
        print("missing %s: %d teams (%s)" % (k, len(v), ", ".join(v[:8])))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--season", type=int, default=2026)
    ap.add_argument("--source", default="espn", choices=["espn", "cfbd"])
    ap.add_argument("--refresh", action="store_true", help="re-fetch every cached response")
    ap.add_argument("--dry-run", action="store_true", help="print a summary; write nothing")
    args = ap.parse_args()

    src = importlib.import_module("ncaaf_sources." + args.source)
    src.SEASON = args.season
    if hasattr(src, "REFRESH"):
        src.REFRESH = args.refresh

    doc = build(src, args.season, args.dry_run)
    summary(doc)
    errs = verify(doc)
    if errs:
        print("\nverify failed:", file=sys.stderr)
        for e in errs[:30]:
            print("  " + e, file=sys.stderr)
        sys.exit(1)
    if args.dry_run:
        print("\ndry run: nothing written")
        return
    out = os.path.join(ROOT, "data", "ncaaf_playoffs_%d.json" % args.season)
    with open(out, "w") as f:
        json.dump(doc, f, separators=(",", ":"), ensure_ascii=False)
    print("\nwrote", os.path.relpath(out, ROOT), "%.0f KB" % (os.path.getsize(out) / 1024))
    prune_logos(doc)


def prune_logos(doc):
    """Drop logo files nothing in the build points at (variants the contrast
    check passed over, teams no longer in the postseason)."""
    keep = {os.path.basename(x["logo"]) for x in list(doc["teams"].values()) + list(doc["opps"].values())
            if x.get("logo") and "{size}" in x["logo"]}
    gone = 0
    for size in LOGO_SIZES:
        d = os.path.join(LOGO_DIR, str(size))
        for f in os.listdir(d) if os.path.isdir(d) else []:
            if f not in keep:
                os.remove(os.path.join(d, f))
                gone += 1
    if gone:
        print("pruned", gone, "unused logo files")


if __name__ == "__main__":
    main()
