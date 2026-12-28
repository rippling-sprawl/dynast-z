#!/usr/bin/env python3
"""
Freeze Baker's Buns 2026: snapshot the two inputs the page read live.

Everything else the archived page reads is already a committed file that
nothing writes any more (see scripts/archive_guard.py). These two were not:

  notes.json       the Supabase `bun_notes` table, which stays live — the game
                   page and the Playoff Manifesto keep writing to it — so the
                   archive reads this copy instead. Author ids are dropped: a
                   read-only page has no edit rights to work out, and a
                   committed file is no place for account ids.
  outrights.json   data/outrights.json as the page last saw it. That file is
                   shared, and re-importing futures for the playoffs would
                   otherwise move the archived Board.

Output: data/archive/bakers-buns-2026/{notes,outrights}.json

Run once. It refuses to overwrite a snapshot that already exists, because the
point of the folder is that it never changes; --force exists for a botched
first run and nothing else.

    python3 scripts/archive_bakers_buns_2026.py [--dry-run] [--force]
"""
import argparse
import json
import os
import shutil
import sys
import urllib.request
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "data", "archive", "bakers-buns-2026")
NOTES_OUT = os.path.join(OUT_DIR, "notes.json")
OUTRIGHTS_SRC = os.path.join(ROOT, "data", "outrights.json")
OUTRIGHTS_OUT = os.path.join(OUT_DIR, "outrights.json")

try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(ROOT, ".env"))
except ImportError:
    pass

SUPABASE_URL = os.environ.get("SUPABASE_URL", "")
SUPABASE_KEY = os.environ.get("SUPABASE_KEY", "")


def fetch_notes():
    req = urllib.request.Request(
        f"{SUPABASE_URL}/rest/v1/bun_notes?select=data&order=created_at")
    req.add_header("apikey", SUPABASE_KEY)
    req.add_header("Authorization", f"Bearer {SUPABASE_KEY}")
    with urllib.request.urlopen(req) as resp:
        rows = json.loads(resp.read())
    notes = []
    for r in rows:
        n = dict(r.get("data") or {})
        n.pop("authorId", None)
        notes.append(n)
    return notes


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dry-run", action="store_true", help="fetch and count, write nothing")
    ap.add_argument("--force", action="store_true", help="overwrite an existing snapshot")
    args = ap.parse_args()

    if not args.dry_run and not args.force:
        for path in (NOTES_OUT, OUTRIGHTS_OUT):
            if os.path.exists(path):
                sys.exit(f"{os.path.relpath(path, ROOT)} already exists; the archive "
                         f"is frozen. Pass --force only to redo a botched first run.")

    if not SUPABASE_URL or not SUPABASE_KEY:
        sys.exit("No Supabase credentials: expected SUPABASE_URL and SUPABASE_KEY "
                 "in the environment or in .env")

    notes = fetch_notes()
    teams = len({n.get("team") for n in notes if n.get("team")})
    print(f"{len(notes)} notes across {teams} teams "
          f"({sum(1 for n in notes if not n.get('team'))} league-wide)")
    if args.dry_run:
        return

    os.makedirs(OUT_DIR, exist_ok=True)
    with open(NOTES_OUT, "w") as f:
        json.dump({
            "archivedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "source": "Supabase bun_notes",
            "notes": notes,
        }, f, indent=1)
    shutil.copyfile(OUTRIGHTS_SRC, OUTRIGHTS_OUT)
    print(f"Wrote {os.path.relpath(NOTES_OUT, ROOT)} and {os.path.relpath(OUTRIGHTS_OUT, ROOT)}")


if __name__ == "__main__":
    main()
