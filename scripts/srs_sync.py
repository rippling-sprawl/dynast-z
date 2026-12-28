"""Backfill Supabase `srs_seasons` (scripts/sql/srs_seasons.sql), the table
behind /football/srs and /football/preseason-olines.

    python3 scripts/srs_sync.py records                   # W-L-T off schedules
    python3 scripts/srs_sync.py prefill-ol 2026           # PFF OL off Baker's Buns
    python3 scripts/srs_sync.py check                     # counts, no writes

The table was seeded once from the original Google Sheet by
archive/srs_import_sheet.py; it is the copy of record now, edited by admins
on the two pages.

records
    For every data/nfl_schedule_{season}.json whose season is over, tallies
    W-L-T from the final scores -- the same games /football/standings counts --
    and writes them with record_src='standings'. Prints every team-season
    where that disagrees with what was stored. The season in progress is left
    alone: the pages tally it live.

prefill-ol SEASON
    Copies PFF's offensive line rank from data/nfl_projections_{season}.json
    (raw.oLineRank, Baker's Buns' input) into any of that season's rows that
    have none. Never overwrites an admin's rank.
"""
import glob
import importlib.util
import json
import os
import sys
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(ROOT, ".env"))
except ImportError:
    pass

spec = importlib.util.spec_from_file_location("srs_api", os.path.join(ROOT, "api", "srs.py"))
api = importlib.util.module_from_spec(spec)
spec.loader.exec_module(api)

BATCH = 500

# Current franchise names, as data/nfl_projections_{season}.json spells them.
BY_NAME = {name: abbr for abbr, (name, _) in api.FRANCHISES.items()}


def upsert(rows):
    """Bulk upsert. Every row in one call must carry the same keys."""
    for i in range(0, len(rows), BATCH):
        api.supabase_request("srs_seasons?on_conflict=season,team", method="POST",
                             body=rows[i:i + BATCH],
                             headers={"Prefer": "resolution=merge-duplicates,return=minimal"})


def stamp():
    return datetime.now(timezone.utc).isoformat()


def season_over(doc):
    """Every game scored, or kicked off more than a week ago -- the 2022
    Bills-Bengals game was never finished and never will be."""
    cutoff = datetime.now(timezone.utc) - timedelta(days=7)
    for wk in doc["weeks"]:
        for g in wk["games"]:
            if g.get("score"):
                continue
            kick = datetime.fromisoformat(g["kickoff"].replace("Z", "+00:00"))
            if kick > cutoff:
                return False
    return True


def tally(doc):
    rec = {t["abbr"]: [0, 0, 0] for t in doc["teams"]}
    for wk in doc["weeks"]:
        for g in wk["games"]:
            if not g.get("score"):
                continue
            a, h = g["score"]
            if a > h:
                rec[g["away"]][0] += 1
                rec[g["home"]][1] += 1
            elif h > a:
                rec[g["home"]][0] += 1
                rec[g["away"]][1] += 1
            else:
                rec[g["away"]][2] += 1
                rec[g["home"]][2] += 1
    return rec


def records():
    stored = {(r["season"], r["team"]): r for r in api.fetch_all()}
    rows, diffs, skipped = [], [], []
    for path in sorted(glob.glob(os.path.join(ROOT, "data", "nfl_schedule_[0-9][0-9][0-9][0-9].json"))):
        with open(path) as f:
            doc = json.load(f)
        season = doc["season"]
        if not season_over(doc):
            skipped.append(season)
            continue
        for team, (w, l, t) in sorted(tally(doc).items()):
            if team not in api.FRANCHISES:
                sys.exit(f"{season}: {team} in the schedule is not a franchise")
            old = stored.get((season, team))
            if old and old.get("w") is not None and (old["w"], old["l"], old.get("t") or 0) != (w, l, t):
                diffs.append(f"  {season} {team}: stored {old['w']}-{old['l']}-{old.get('t') or 0}"
                             f" ({old.get('record_src')}), schedule {w}-{l}-{t}")
            rows.append({
                "season": season, "team": team,
                "name": old["name"] if old else api.FRANCHISES[team][0],
                "conf": old["conf"] if old else api.FRANCHISES[team][1],
                "w": w, "l": l, "t": t, "record_src": "standings",
            })
    upsert(rows)
    print(f"wrote {len(rows)} records from {len({r['season'] for r in rows})} seasons"
          + (f"; skipped {skipped} (in progress)" if skipped else ""))
    if diffs:
        print(f"{len(diffs)} differ from what was stored:")
        print("\n".join(diffs))


def prefill_ol(season):
    path = os.path.join(ROOT, "data", f"nfl_projections_{season}.json")
    with open(path) as f:
        doc = json.load(f)
    stored = {r["team"]: r for r in api.fetch_all() if r["season"] == season}
    rows = []
    for t in doc["teams"]:
        team = BY_NAME.get(t["team"])
        rank = (t.get("raw") or {}).get("oLineRank")
        if not team or rank is None:
            continue
        old = stored.get(team)
        if old and old.get("pff_ol") is not None:
            if old["pff_ol"] != int(rank):
                print(f"  {team}: kept stored rank {old['pff_ol']} (Buns has {int(rank)})")
            continue
        rows.append({"season": season, "team": team,
                     "name": old["name"] if old else api.FRANCHISES[team][0],
                     "conf": old["conf"] if old else api.FRANCHISES[team][1],
                     "pff_ol": int(rank)})
    upsert(rows)
    print(f"prefilled {len(rows)} {season} PFF OL ranks")


def check():
    rows = api.fetch_all()
    by = {}
    for r in rows:
        by.setdefault(r["season"], []).append(r)
    print(f"{len(rows)} rows")
    for season in sorted(by):
        rs = by[season]
        print(f"  {season}: {len(rs):>2} teams, "
              f"{sum(r['w'] is not None for r in rs):>2} records "
              f"({', '.join(sorted({r['record_src'] or '-' for r in rs}))}), "
              f"{sum(r['srs'] is not None for r in rs):>2} SRS, "
              f"{sum(r['pff_ol'] is not None for r in rs):>2} OL, "
              f"{sum(r['pff_dl'] is not None for r in rs):>2} DL")


def main(argv):
    if len(argv) < 2:
        sys.exit(__doc__)
    cmd = argv[1]
    if cmd == "records":
        records()
    elif cmd == "prefill-ol" and len(argv) == 3:
        prefill_ol(int(argv[2]))
    elif cmd == "check":
        check()
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
