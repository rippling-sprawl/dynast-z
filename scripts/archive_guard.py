"""
Files that belong to an archived page and must never be written again.

Baker's Buns 2026 was archived on 2026-12-28. The page it serves,
/football/bakers-buns, is a read-only record of the 2026 preseason model as it
was published, and these are the files it reads. Every build script that used
to write one of them calls refuse_if_archived() before it opens the file, so a
re-run by habit fails loudly instead of quietly rewriting the record.

The 2027 edition is meant to be built into new files (…_2027.json), not these.
To change an archived file anyway, you have to edit this list on purpose.

The archive's live inputs were snapshotted into data/archive/bakers-buns-2026/
(notes from Supabase, outrights.json as the page last saw it). That whole
folder is frozen too.
"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

ARCHIVED_FILES = {
    "data/nfl_projections_2026.json",
    "data/nfl_coaches_2026.json",
    "data/nfl_regression_2026.json",
    "data/nfl_regression_2026_meta.json",
}

ARCHIVED_DIRS = (
    "data/archive/",
)


def is_archived(path):
    rel = os.path.relpath(os.path.abspath(path), ROOT).replace(os.sep, "/")
    return rel in ARCHIVED_FILES or any(rel.startswith(d) for d in ARCHIVED_DIRS)


def refuse_if_archived(path):
    """Exit before writing `path` if it belongs to an archived page."""
    if is_archived(path):
        rel = os.path.relpath(os.path.abspath(path), ROOT)
        sys.exit(f"refusing to write {rel}: it is part of the archived "
                 f"Baker's Buns 2026 data set (see scripts/archive_guard.py)")
