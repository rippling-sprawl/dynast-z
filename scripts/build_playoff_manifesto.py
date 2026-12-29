#!/usr/bin/env python3
"""
Build data/playoff_manifesto_{season}.json — the team field behind
/football/playoff-manifesto.

The Playoff Manifesto is Baker's Buns' page template pointed at the postseason:
the same table, cards and Board, cut to the teams that are still alive, scored
on the season that has actually been played rather than on preseason inputs.
This writes the one file it reads:

  status   each team's record, its current seed and whether it is still
           alive, from balldontlie (/nfl/v1/standings and the postseason
           /nfl/v1/games).
  model    ten inputs, z-scored against all 32 teams and blended by WEIGHTS:

    oLine         PFF offensive line rank. End-of-season ranks from
                  data/playoff_manifesto_inputs_{season}.json replace the
                  preseason one team by team; until a team has one, its
                  preseason rank (Baker's Buns) stands.
    sos           strength of schedule from the SRS page (Supabase
                  srs_seasons, PFR's SoS: average opponent SRS). Higher is a
                  harder schedule and scores higher: a record earned against
                  better teams is worth more in January.
    havoc         this season's pressure rate: dropbacks faced ending in a
                  sack or a QB hit.
    coaches       Action Network's staff tier, as in Baker's Buns.
    luck          this season's wins above Pythagorean expectation off PF/PA
                  (exponent 2.37), inverted: winning more than the points say
                  scores lower.
    turnovers     turnover margin from scrimmage.
    downs         3rd and 4th down conversion rate, combined.
    ptDiffPlayoff point differential per game against teams currently in the
                  playoff field (seeds 1-7).
    redZone       touchdowns per red-zone trip.
    penalties     accepted penalty yards per game against, inverted.

  notes    the card's reads: coach rank, the starting QB's rank (EPA per
           dropback among QBs with 150+), every QB faced with that game's
           result and score, the top red-zone targets, SRS / OSRS / DSRS, and
           efficiency: red zone TD%, 3rd and 4th down conversion %, for the
           offense and allowed by the defense, each ranked against the league
           (1 is best: highest for the offense, lowest for the defense).

The play-by-play is nflverse's play_by_play_{season}.csv.gz, re-downloaded on
every run because the season is still being played; --reuse-pbp takes the
cached copy in cache/ instead. The SRS numbers need SUPABASE_URL/KEY in .env.

The preseason doc notes are left behind: they belong to the archived Baker's
Buns 2026, and the Manifesto keeps its own notebook.

Who is alive
------------
  Regular season, games left: a team is out only when it is mathematically
      out on wins alone — it cannot catch its division leader, AND at least
      seven conference rivals already have more wins than it can reach. Ties
      on record are never counted against it, because tiebreakers are not
      modelled here. That makes the rule conservative: it never drops a team
      that is still alive, but it keeps some that the tiebreakers have already
      eliminated. Those go in by hand with --eliminate (see below).
  Regular season over: the seven seeds per conference are alive, everyone
      else is out. balldontlie's playoff_seed is the tiebreaker-resolved
      order, so no manual help is needed from here.
  Postseason: the loser of every final playoff game is out, with the round
      it went out in.

Manual eliminations persist in the output file's `overrides`, so the next run
keeps them. They stop mattering once Week 18 is final and the seeds take over.

    python3 scripts/build_playoff_manifesto.py                 # rebuild
    python3 scripts/build_playoff_manifesto.py --eliminate TB  # out on tiebreakers
    python3 scripts/build_playoff_manifesto.py --restore TB    # undo that
    python3 scripts/build_playoff_manifesto.py --dry-run       # print, write nothing
    python3 scripts/build_playoff_manifesto.py --reuse-pbp     # skip the 17 MB download

Re-run it after each week's games (Tuesday through the regular season, then
after each playoff round).
"""
import argparse
import importlib.util
import json
import os
import statistics
import subprocess
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from archive_guard import refuse_if_archived  # noqa: E402
import manifesto_stats  # noqa: E402

try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(ROOT, ".env"))
except ImportError:
    pass

API = "https://api.balldontlie.io/nfl/v1"
GAMES = 17
PLAYOFF_SEEDS = 7
# balldontlie numbers the postseason weeks 1-5; week 4 is the Pro Bowl.
ROUND_BY_WEEK = {1: "wc", 2: "div", 3: "conf", 5: "sb"}
# The blend, as fractions of 1. Multiples of 5% because that is the page's
# weight-slider step. Heaviest first is also the table's column order.
WEIGHTS = {
    "ptDiffPlayoff": 0.20,
    "oLine": 0.15,
    "havoc": 0.15,
    "downs": 0.10,
    "redZone": 0.10,
    "sos": 0.10,
    "turnovers": 0.05,
    "coaches": 0.05,
    "luck": 0.05,
    "penalties": 0.05,
}
# Metrics where the low number is the good one: z-scored the other way round.
# Mirrored as INVERTED in views/football/playoff-manifesto.html, which re-scores
# the league in the browser when an admin edits a raw value (api/manifesto.py).
INVERTED = {"oLine", "coaches", "luck", "penalties"}
PYTHAG_EXP = 2.37
QB_MIN_DROPBACKS = 150
RZ_TARGETS_SHOWN = 3

# The two names the feeds disagree on. The model file says WSH, like the
# schedule and the logos.
ALIAS = {"WAS": "WSH"}


def bdl(path, params):
    key = os.environ.get("BALLDONTLIE_API_KEY", "")
    if not key:
        sys.exit("No BALLDONTLIE_API_KEY in the environment or .env")
    rows, cursor = [], None
    while True:
        q = dict(params)
        if cursor:
            q["cursor"] = cursor
        url = f"{API}/{path}?" + urllib.parse.urlencode(q, doseq=True)
        req = urllib.request.Request(url, headers={"Authorization": key})
        with urllib.request.urlopen(req, timeout=30) as resp:
            body = json.loads(resp.read())
        rows += body.get("data") or []
        cursor = (body.get("meta") or {}).get("next_cursor")
        if not cursor:
            return rows


def abbr(team):
    a = (team or {}).get("abbreviation") or ""
    return ALIAS.get(a, a)


def standings(season):
    out = {}
    for r in bdl("standings", {"season": season}):
        t = r["team"]
        w, l, tie = r.get("wins") or 0, r.get("losses") or 0, r.get("ties") or 0
        out[abbr(t)] = {
            "conf": t.get("conference"),
            "div": (t.get("division") or "").title(),
            "w": w, "l": l, "t": tie,
            "seed": r.get("playoff_seed"),
            "left": GAMES - (w + l + tie),
            "pf": r.get("points_for") or 0,
            "pa": r.get("points_against") or 0,
        }
    if len(out) != 32:
        sys.exit(f"balldontlie standings returned {len(out)} teams, expected 32")
    return out


def playoff_losers(season):
    """-> {abbr: round} for every team that has lost a final playoff game."""
    out = {}
    games = bdl("games", {"seasons[]": [season], "season_types[]": [3], "per_page": 100})
    for g in games:
        if (g.get("status_state") or "").lower() != "final":
            continue
        rnd = ROUND_BY_WEEK.get(g.get("week"))
        hs, vs = g.get("home_team_score"), g.get("visitor_team_score")
        if not rnd or hs is None or vs is None or hs == vs:
            continue
        loser = g["home_team"] if hs < vs else g["visitor_team"]
        out[abbr(loser)] = rnd
    return out


def math_out(team, rec):
    """The regular-season rule from the module docstring, ties in its favour."""
    me = rec[team]
    best = me["w"] + 0.5 * me["t"] + me["left"]
    rivals = [r for k, r in rec.items() if k != team and r["conf"] == me["conf"]]

    def banked(r):
        return r["w"] + 0.5 * r["t"]

    can_win_div = all(banked(r) <= best for r in rivals if r["div"] == me["div"])
    ahead = sum(1 for r in rivals if banked(r) > best)
    return not can_win_div and ahead >= PLAYOFF_SEEDS


def build_status(rec, losers, manual):
    season_over = all(r["left"] == 0 for r in rec.values())
    status = {}
    for team, r in rec.items():
        if season_over:
            out = None if r["seed"] and r["seed"] <= PLAYOFF_SEEDS else "regular"
        else:
            out = "regular" if math_out(team, rec) else None
            if out is None and team in manual:
                out = "manual"
        if out is None and team in losers:
            out = losers[team]
        status[team] = {
            "alive": out is None,
            "out": out,
            "seed": r["seed"],
            "w": r["w"], "l": r["l"], "t": r["t"],
            "left": r["left"],
        }
    phase = "regular" if not season_over else ("postseason" if losers else "seeded")
    if sum(1 for s in status.values() if s["alive"]) == 1 and "sb" in losers.values():
        phase = "complete"
    return status, phase


# ---------- inputs ----------

def load_pbp(season, reuse):
    path = os.path.join(ROOT, "cache", f"pbp_{season}.csv.gz")
    if not (reuse and os.path.exists(path)):
        url = manifesto_stats.PBP_URL.format(season=season)
        print(f"Play-by-play: downloading {url}")
        res = subprocess.run(["curl", "-sL", "--max-time", "300", "-o", path, url])
        if res.returncode != 0 or not os.path.getsize(path):
            sys.exit("play-by-play download failed")
    else:
        print(f"Play-by-play: using cached {os.path.relpath(path, ROOT)}")
    with open(path, "rb") as f:
        return f.read()


def load_srs(season):
    """team -> {sos, srs, osrs, dsrs} off the SRS page's table."""
    spec = importlib.util.spec_from_file_location("srs_api", os.path.join(ROOT, "api", "srs.py"))
    api = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(api)
    rows = api.supabase_request(
        f"srs_seasons?season=eq.{season}&select=team,sos,srs,osrs,dsrs")
    out = {r["team"]: {k: (float(r[k]) if r[k] is not None else None)
                       for k in ("sos", "srs", "osrs", "dsrs")} for r in rows or []}
    if len(out) != 32:
        sys.exit(f"srs_seasons has {len(out)} rows for {season}, expected 32")
    return out


def load_inputs(season):
    """The hand-maintained inputs file: end-of-season PFF line ranks."""
    path = os.path.join(ROOT, "data", f"playoff_manifesto_inputs_{season}.json")
    if not os.path.exists(path):
        return {}
    with open(path) as f:
        return json.load(f)


# ---------- the model ----------

def ranks(values, high_is_first=True):
    """abbr -> 1-based rank, ties sharing the better rank; None stays None."""
    have = [(v, k) for k, v in values.items() if v is not None]
    out = {k: None for k in values}
    for k, v in values.items():
        if v is None:
            continue
        better = sum(1 for x, _ in have if (x > v if high_is_first else x < v))
        out[k] = better + 1
    return out


def zscores(values, inverted):
    have = [v for v in values.values() if v is not None]
    mean, sd = statistics.mean(have), statistics.stdev(have) or 1
    sign = -1 if inverted else 1
    return {k: (None if v is None else round(sign * (v - mean) / sd, 1))
            for k, v in values.items()}


def pct(num, den):
    return round(100.0 * num / den, 1) if den else None


def build_model(model_rows, rec, srs, pbp, inputs, status):
    stats = pbp["teams"]
    field = {a for a, s in status.items() if s["alive"] and s["seed"] and s["seed"] <= PLAYOFF_SEEDS}
    pff_end = {k.upper(): v for k, v in (inputs.get("pffOlEnd") or {}).items()}

    # QB ranks: EPA per dropback, among passers with a real season's sample.
    qbs = {}
    for pid, q in pbp["qbs"].items():
        team = q["teams"].most_common(1)[0][0]
        qbs[pid] = {"name": q["name"], "team": team, "dropbacks": q["dropbacks"],
                    "epa": round(q["epa"] / q["dropbacks"], 3) if q["dropbacks"] else None}
    ranked = {pid: q["epa"] for pid, q in qbs.items() if q["dropbacks"] >= QB_MIN_DROPBACKS}
    qb_rank = ranks(ranked)
    starter = {}
    for pid, q in pbp["qbs"].items():
        for team, n in q["teams"].items():
            if n > starter.get(team, (None, 0))[1]:
                starter[team] = (pid, n)

    raw, extra = {}, {}
    for t in model_rows:
        a = t["abbr"]
        r, s = rec[a], stats.get(a)
        if not s:
            sys.exit(f"no play-by-play for {a}")
        played = r["w"] + r["l"] + r["t"]
        pexp = r["pf"] ** PYTHAG_EXP / (r["pf"] ** PYTHAG_EXP + r["pa"] ** PYTHAG_EXP) \
            if r["pf"] + r["pa"] else 0.5
        pyth_w = round(pexp * played, 1)
        actual = r["w"] + 0.5 * r["t"]

        vs = [(pf - pa) for opp, pf, pa in s["games"].values() if opp in field]
        pre_ol = int(t["raw"]["oLineRank"])
        ol = pff_end.get(a)

        raw[a] = {
            "oLineRank": int(ol) if ol else pre_ol,
            "oLinePre": pre_ol,
            "oLineEnd": bool(ol),
            "sos": srs[a]["sos"],
            "havoc": pct(s["pressures"], s["dropbacks"]),
            "coachTier": t["raw"].get("coachTier"),
            "winsAbovePythag": round(actual - pyth_w, 1),
            "turnovers": s["takeaways"] - s["giveaways"],
            "takeaways": s["takeaways"], "giveaways": s["giveaways"],
            "sackDiff": s["sacks"] - s["sacks_allowed"],
            "sacks": s["sacks"], "sacksAllowed": s["sacks_allowed"],
            "downs": pct(s["third_conv"] + s["fourth_conv"], s["third_att"] + s["fourth_att"]),
            "thirdConv": s["third_conv"], "thirdAtt": s["third_att"],
            "fourthConv": s["fourth_conv"], "fourthAtt": s["fourth_att"],
            "ptDiffPlayoff": round(sum(vs) / len(vs), 1) if vs else None,
            "ptDiffPlayoffTotal": sum(vs), "ptDiffPlayoffGames": len(vs),
            "redZone": pct(s["rz_tds"], s["rz_trips"]),
            "rzTds": s["rz_tds"], "rzTrips": s["rz_trips"],
            "penalties": round(s["pen_yards"] / len(s["games"]), 1) if s["games"] else None,
            "penCount": s["pen_count"], "penYards": int(s["pen_yards"]),
            "pressures": s["pressures"], "dropbacks": s["dropbacks"],
        }
        extra[a] = {
            "pythag": {"w": r["w"], "l": r["l"], "t": r["t"], "pf": r["pf"], "pa": r["pa"],
                       "pythagW": pyth_w, "winsAbovePythag": round(actual - pyth_w, 1)},
        }
        sp, _ = starter.get(a, (None, 0))
        if sp:
            q = qbs[sp]
            extra[a]["qb"] = {"name": q["name"], "rank": qb_rank.get(sp),
                              "of": len(ranked), "epa": q["epa"], "dropbacks": q["dropbacks"]}
        faced = []
        for wk, opp, pid, gid in pbp["faced"].get(a, []):
            row = {"week": wk, "opp": opp, "name": qbs[pid]["name"], "rank": qb_rank.get(pid)}
            game = s["games"].get(gid)
            if game:
                pf, pa = game[1], game[2]
                row.update(pf=pf, pa=pa, diff=pf - pa,
                           result="W" if pf > pa else "L" if pf < pa else "T")
            faced.append(row)
        extra[a]["qbsFaced"] = faced
        extra[a]["eff"] = {
            side: {k: {"conv": s[f"{pre}{n}"], "att": s[f"{pre}{d}"],
                       "pct": pct(s[f"{pre}{n}"], s[f"{pre}{d}"])}
                   for k, n, d in (("redZone", "rz_tds", "rz_trips"),
                                   ("third", "third_conv", "third_att"),
                                   ("fourth", "fourth_conv", "fourth_att"))}
            for side, pre in (("off", ""), ("def", "def_"))}
        targets = sorted((pbp["rz_targets"].get(a) or {}).values(),
                         key=lambda x: (-x["targets"], -x["tds"]))
        extra[a]["rzTargets"] = targets[:RZ_TARGETS_SHOWN]

    # The metric key -> its raw value. coachTier and oLineRank are the only
    # two whose raw name differs from the metric's.
    raw_key = {"oLine": "oLineRank", "coaches": "coachTier", "luck": "winsAbovePythag"}
    z = {}
    for m in WEIGHTS:
        vals = {a: raw[a][raw_key.get(m, m)] for a in raw}
        z[m] = zscores(vals, m in INVERTED)
    metric_ranks = {
        m: ranks({a: raw[a][raw_key.get(m, m)] for a in raw}, high_is_first=m not in INVERTED)
        for m in WEIGHTS}

    srs_ranks = {k: ranks({a: srs[a][k] for a in srs}) for k in ("srs", "osrs", "dsrs", "sos")}

    # Efficiency ranks: the offense is best converting the most, the defense
    # best allowing the fewest.
    for side in ("off", "def"):
        for k in ("redZone", "third", "fourth"):
            r = ranks({a: extra[a]["eff"][side][k]["pct"] for a in extra},
                      high_is_first=side == "off")
            for a in extra:
                extra[a]["eff"][side][k]["rank"] = r[a]

    rows = []
    for t in model_rows:
        a = t["abbr"]
        tz = {m: z[m][a] for m in WEIGHTS}
        score = round(sum(WEIGHTS[m] * (tz[m] or 0) for m in WEIGHTS), 2)
        rows.append({
            "team": t["team"], "abbr": a, "short": t.get("short"),
            "conf": t["conf"], "div": t["div"],
            "score": score, "z": tz, "raw": raw[a],
            "rank": {m: metric_ranks[m][a] for m in WEIGHTS},
            "oline": t.get("oline"),
            "odds": t.get("odds"),
            "pythag": extra[a]["pythag"],
            "qb": extra[a].get("qb"),
            "qbsFaced": extra[a]["qbsFaced"],
            "rzTargets": extra[a]["rzTargets"],
            "eff": extra[a]["eff"],
            "srs": dict(srs[a], ranks={k: srs_ranks[k][a] for k in srs_ranks}),
            "status": status[a],
        })
    return rows


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--season", type=int, default=2026)
    ap.add_argument("--eliminate", action="append", default=[], metavar="ABBR",
                    help="mark a team out by hand (tiebreakers); persists between runs")
    ap.add_argument("--restore", action="append", default=[], metavar="ABBR",
                    help="take a team back off the manual list")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--reuse-pbp", action="store_true",
                    help="use the cached play-by-play instead of downloading it")
    args = ap.parse_args()

    model_path = os.path.join(ROOT, "data", f"nfl_projections_{args.season}.json")
    out_path = os.path.join(ROOT, "data", f"playoff_manifesto_{args.season}.json")
    refuse_if_archived(out_path)

    with open(model_path) as f:
        model = json.load(f)
    known = {t["abbr"] for t in model["teams"]}

    manual = set()
    if os.path.exists(out_path):
        with open(out_path) as f:
            manual = set((json.load(f).get("overrides") or {}).get("eliminate") or [])
    for a in args.eliminate + args.restore:
        if a.upper() not in known:
            sys.exit(f"unknown team {a!r}")
    manual |= {a.upper() for a in args.eliminate}
    manual -= {a.upper() for a in args.restore}

    rec = standings(args.season)
    losers = playoff_losers(args.season)
    status, phase = build_status(rec, losers, manual)

    missing = known - set(status)
    if missing:
        sys.exit(f"no standings for {sorted(missing)}")

    pbp = manifesto_stats.tally(load_pbp(args.season, args.reuse_pbp))
    srs = load_srs(args.season)
    inputs = load_inputs(args.season)
    teams = build_model(model["teams"], rec, srs, pbp, inputs, status)

    out = {
        "title": "Playoff Manifesto",
        "season": args.season,
        "phase": phase,
        "asOf": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "statsThroughWeek": pbp["through_week"],
        "weights": WEIGHTS,
        "pffOlEndCount": sum(1 for t in teams if t["raw"]["oLineEnd"]),
        "sources": {
            "status": "balldontlie /nfl/v1/standings and postseason /nfl/v1/games",
            "pbp": manifesto_stats.PBP_URL.format(season=args.season),
            "srs": "Supabase srs_seasons (the SRS page)",
            "model": os.path.relpath(model_path, ROOT),
        },
        "overrides": {"eliminate": sorted(manual)},
        "teams": teams,
    }

    alive = sorted((s["seed"] or 99, a) for a, s in status.items() if s["alive"])
    for conf in ("AFC", "NFC"):
        names = [f"{a}({s})" for s, a in alive if rec[a]["conf"] == conf]
        print(f"{conf} alive ({len(names)}): {' '.join(names)}")
    print(f"phase: {phase}; manual: {sorted(manual) or 'none'}; "
          f"stats through week {pbp['through_week']}; "
          f"end-of-season PFF ranks: {out['pffOlEndCount']}/32")
    for t in sorted(teams, key=lambda t: -t["score"]):
        if t["status"]["alive"]:
            print(f"  {t['abbr']:<4} {t['score']:+.2f}  " +
                  " ".join(f"{m}={t['z'][m]:+.1f}" if t["z"][m] is not None else f"{m}=--"
                           for m in WEIGHTS))

    if args.dry_run:
        return
    with open(out_path, "w") as f:
        json.dump(out, f, indent=2)
    print(f"Wrote {os.path.relpath(out_path, ROOT)}")


if __name__ == "__main__":
    main()
