"""ARCHIVED -- the one-time seed of Supabase `srs_seasons` from the original
Google Sheet. Ran once, 2026-12-28. Do not run it again.

Since then the table, edited by admins on /football/srs and
/football/preseason-olines, is the copy of record. This upserts every column
the sheet has, so a re-run would overwrite every edit made on the site since
the seed. It refuses to run without --force for that reason. The ongoing jobs
(records, prefill-ol, check) live in scripts/srs_sync.py.

    python3 archive/srs_import_sheet.py --force [path.csv]

Reads the "SRS: All time" tab through its CSV export (the sheet is
link-shared), or a CSV saved from it. Every name is mapped to its franchise's
current abbreviation, so the St. Louis Rams' seasons sit with the Los Angeles
Rams'. Conference is the sheet's before 2002 (Seattle was AFC then) and the
current alignment from 2002 on, where the sheet's is unreliable (it files the
2025 Vikings in the AFC).
"""
import csv
import importlib.util
import io
import os
import sys
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# srs_sync.py loads .env and api/srs.py, and owns the upsert.
spec = importlib.util.spec_from_file_location("srs_sync", os.path.join(ROOT, "scripts", "srs_sync.py"))
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)
api = sync.api

SHEET_ID = "1qXzVYu03LtdGuo9_fZb7r-XTuViX7pxgPyTY07h7708"
SHEET_TAB = "SRS: All time"
ALIGNMENT_SINCE = 2002

# Every name a franchise has played under in the sheet, by its abbreviation
# today. Current names come from api/srs.py's FRANCHISES.
FORMER_NAMES = {
    "St. Louis Cardinals": "ARI",
    "Houston Oilers": "TEN",
    "Oakland Raiders": "LV",
    "Los Angeles Raiders": "LV",
    "San Diego Chargers": "LAC",
    "St. Louis Rams": "LAR",
    "Washington Redskins": "WSH",
    "Washington Football Team": "WSH",
}
BY_NAME = dict(sync.BY_NAME)
BY_NAME.update(FORMER_NAMES)


def blank(v):
    return v is None or str(v).strip() in ("", "-")


def to_int(v):
    return None if blank(v) else int(float(str(v).replace(",", "")))


def to_float(v):
    return None if blank(v) else round(float(str(v).replace(",", "")), 1)


def read_sheet(path):
    if path:
        with open(path, newline="") as f:
            return list(csv.DictReader(f))
    url = (f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/gviz/tq?tqx=out:csv&sheet="
           + urllib.parse.quote(SHEET_TAB))
    with urllib.request.urlopen(url, timeout=30) as resp:
        return list(csv.DictReader(io.StringIO(resp.read().decode("utf-8"))))


def import_sheet(path=None):
    raw = read_sheet(path)
    rows, unknown, seen = [], set(), set()
    for r in raw:
        season, name = to_int(r.get("Year")), (r.get("Tm") or "").strip()
        if not season or not name:
            continue
        team = BY_NAME.get(name)
        if not team:
            unknown.add(name)
            continue
        if (season, team) in seen:
            sys.exit(f"{season} {team} appears twice in the sheet")
        seen.add((season, team))
        conf = (api.FRANCHISES[team][1] if season >= ALIGNMENT_SINCE
                else (r.get("Conf") or "").strip() or None)
        finish = (r.get("Finish") or "").strip() or None
        if finish and finish not in api.FINISHES:
            sys.exit(f"{season} {name}: unknown finish {finish!r}")
        w, l, t = to_int(r.get("W")), to_int(r.get("L")), to_int(r.get("T"))
        # The sheet leaves T blank in seasons it had no tie column for; a
        # season with a record but no T had none.
        if w is not None and t is None:
            t = 0
        rows.append({
            "season": season, "team": team, "name": name, "conf": conf,
            "finish": finish, "w": w, "l": l, "t": t,
            "sos": to_float(r.get("SoS")), "srs": to_float(r.get("SRS")),
            "osrs": to_float(r.get("OSRS")), "dsrs": to_float(r.get("DSRS")),
            "pff_ol": to_int(r.get("PFF OL")), "pff_dl": to_int(r.get("PFF DL")),
            "record_src": "sheet" if w is not None else None,
            "updated_by": "sheet import", "updated_at": sync.stamp(),
        })
    if unknown:
        sys.exit("unmapped team names: " + ", ".join(sorted(unknown)))
    sync.upsert(rows)
    seasons = sorted({r["season"] for r in rows})
    print(f"imported {len(rows)} team-seasons, {seasons[0]}-{seasons[-1]} "
          f"({len(seasons)} seasons)")


def main(argv):
    args = [a for a in argv[1:] if a != "--force"]
    if "--force" not in argv:
        sys.exit("Archived: this would overwrite every SRS edit made on the site since "
                 "2026-12-28.\nPass --force only if that is what you want. See the docstring.")
    import_sheet(args[0] if args else None)


if __name__ == "__main__":
    main(sys.argv)
