#!/usr/bin/env python3
"""
Build the NFL contract sheet behind the league Contracts tab
(/league/{id}/contracts): data/nfl_contracts.json.

Why this exists
---------------
A dynasty roster is worth what its players will be doing in two years, and the
loudest thing that changes that is the contract running out. A receiver in the
last year of his deal is a free agent in March — new team, new quarterback, new
role — and a veteran whose guarantees have run out is a cut away from the same.
The tab answers one question per rostered player: when can his team move on?

Two answers, kept apart because they mean different things:

    Free agency   The league year the contract ends, and how: UFA, RFA, ERFA,
                  SFA, or Void (void years — the deal ends early by design and
                  he is a UFA). A free agent year one past the current league
                  year means this is his final season under contract.
    Cuttable      The first offseason, before free agency, in which cutting him
                  (pre-June 1) saves more cap than it leaves behind in dead
                  money. Past that point the contract is no longer what keeps
                  him on the roster — his play is.

Sources
-------
Over The Cap, both halves. Spotrac carries the same numbers but answers a
script with a 403; balldontlie has no contract endpoint; nflverse's contracts
release is OTC's data again, but parquet-only (so not stdlib) and its per-year
history runs straight through void years with no flag on them.

Free agency comes from the ajax call behind overthecap.com/free-agency, one
POST per league year. Every player under contract is in exactly one of those
lists — the year he becomes a free agent — so that call alone is the answer
to the first question, type included.

    POST https://overthecap.com/wp-admin/admin-ajax.php
         action=get_free_agents&season={year}

The cut math comes from each club's cap page, which publishes one table per
league year with, per player, the cap number, the guaranteed salary, and the
dead money and cap savings of every transaction type. Only pre-June 1 cut is
kept: it is the honest one — post-June 1 spreads the same dead money over two
years, which flatters the first.

    https://overthecap.com/salary-cap/{club-slug}

Players are keyed by OTC's id, which both pages put in the player link, so the
two halves join exactly. The join to Sleeper happens in server.py, by name and
team, at request time.

Usage:
    python3 scripts/fetch_nfl_contracts.py
    python3 scripts/fetch_nfl_contracts.py --delay 2     # gentler on OTC
"""

import argparse
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone

OTC = "https://overthecap.com"
FA_AJAX = OTC + "/wp-admin/admin-ajax.php"
FA_PAGE = OTC + "/free-agency"
TEAM_PAGE = OTC + "/salary-cap/{slug}/"

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
      "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36")

# OTC's two codes that are not Sleeper's. Sleeper is what server.py joins
# against, so the file is written in its convention.
OTC_ABBR = {}

EXPECTED_TEAMS = 32
# A league year's free-agent class is 600-800 deep once the season is under
# way; well under that and the ajax answered with something other than the list.
MIN_NEXT_CLASS = 300
MIN_PLAYERS = 1500


def repo_path(*parts):
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", *parts)


def curl_text(url, data=None):
    """Body as text, via curl. Over The Cap serves an interstitial to curl's
    default UA, so this always asks for a browser string."""
    cmd = ["curl", "-sL", "--max-time", "60", "-A", UA]
    if data:
        cmd += ["-X", "POST", "--data", data]
    result = subprocess.run(cmd + [url], capture_output=True)
    if result.returncode != 0:
        raise RuntimeError(f"curl failed for {url}: {result.stderr.decode()[:200]}")
    if not result.stdout:
        raise RuntimeError(f"empty response for {url}")
    return result.stdout.decode("utf-8", "replace")


def strip_tags(html):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html)).strip()


def money(text):
    """"$36,520,240" to an int. A cut that costs cap rather than saving it is
    written "($1,204,988)", so parentheses are a minus sign."""
    text = strip_tags(text)
    neg = text.startswith("(") or text.startswith("-")
    text = re.sub(r"[^\d.]", "", text)
    if not text:
        return None
    n = int(float(text))
    return -n if neg else n


def player_id(html):
    m = re.search(r'href="/player/[^/"]+/(\d+)/?"', html)
    return int(m.group(1)) if m else None


# ---------- free agency ----------

def fa_years():
    """The league years the free-agency page offers, read off its tab strip.
    The first is next offseason's class, so the current league year is one
    before it — the file says so rather than anyone deriving it from a date."""
    html = curl_text(FA_PAGE)
    years = sorted({int(y) for y in re.findall(r'id="y(\d{4})"', html)})
    if not years:
        raise RuntimeError("no league years on the free-agency page")
    return years


def parse_fa(html, year):
    out = {}
    for m in re.finditer(r"<tr[^>]*data-old-team=\"([^\"]*)\"[^>]*data-position=\"([^\"]*)\""
                         r"[^>]*data-fatype=\"([^\"]*)\"[^>]*>(.*?)</tr>", html, re.S):
        team, pos, fatype, row = m.groups()
        pid = player_id(row)
        cells = re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)
        if pid is None or not cells:
            continue
        out[pid] = {
            "name": strip_tags(cells[0]),
            "pos": pos,
            "team": OTC_ABBR.get(team, team),
            "faYear": year,
            "faType": fatype,
        }
    return out


def team_slugs(html):
    slugs = sorted(set(re.findall(r'href="/salary-cap/([a-z0-9-]+)/"', html)))
    if len(slugs) != EXPECTED_TEAMS:
        raise RuntimeError(f"expected {EXPECTED_TEAMS} club pages, found {len(slugs)}")
    return slugs


# ---------- club cap pages ----------

def parse_team(html):
    """{otc_id: {year: [cap, guaranteed, dead, savings]}} plus {otc_id: name}.

    Each league year is a div id="y{year}" holding the active-roster table
    first; the non-active tables after it (dead money, practice squad, IR) carry
    a cap number and nothing else, so they are skipped. A player on IR this
    year is back in next year's active table if he is still under contract."""
    years = {}
    names = {}
    blocks = re.split(r'<div[^>]*id="y(\d{4})"', html)
    for i in range(1, len(blocks) - 1, 2):
        year, block = blocks[i], blocks[i + 1]
        m = re.search(r'<table class="salary-cap-table contracted-players">(.*?)</table>', block, re.S)
        if not m:
            continue
        for row in re.findall(r"<tr[^>]*>(.*?)</tr>", m.group(1), re.S):
            if "player-information" not in row:
                continue
            pid = player_id(row)
            if pid is None:
                continue
            tds = re.findall(r"<td([^>]*)>(.*?)</td>", row, re.S)
            # The cap number is the one plain cell — every other money column is
            # mobile_drop. Guaranteed salary sits just before it, across a
            # spacer: ... | guaranteed | spacer | cap | spacer | dead | savings.
            ci = next((j for j, (a, _) in enumerate(tds) if j and not a.strip()), None)
            cap = money(tds[ci][1]) if ci else None
            guar = money(tds[ci - 2][1]) if ci and "spacer" in tds[ci - 1][0] else None
            dead = re.search(r'player-dead-money.*?<div class="cut"[^>]*>(.*?)</div>', row, re.S)
            save = re.search(r'player-cap-savings.*?<div class="cut"[^>]*>(.*?)</div>', row, re.S)
            names[pid] = strip_tags(tds[0][1])
            years.setdefault(pid, {})[year] = [
                cap, guar,
                money(dead.group(1)) if dead else None,
                money(save.group(1)) if save else None,
            ]
    return years, names


def cut_year(years, league_year, fa_year):
    """First offseason (next league year on, before free agency) where a pre-
    June 1 cut saves at least as much cap as it leaves in dead money."""
    for y in range(league_year + 1, (fa_year or league_year + 8)):
        row = years.get(str(y))
        if not row:
            continue
        _, _, dead, save = row
        if save is not None and save > 0 and (dead or 0) <= save:
            return y
    return None


# ---------- assembly ----------

def verify(players, league_year):
    ok = True
    nxt = sum(1 for p in players.values() if p.get("faYear") == league_year + 1)
    print(f"  {len(players)} players, {nxt} in the {league_year + 1} class")
    if len(players) < MIN_PLAYERS:
        print(f"  FAIL: fewer than {MIN_PLAYERS} players", file=sys.stderr)
        ok = False
    if nxt < MIN_NEXT_CLASS:
        print(f"  FAIL: {league_year + 1} class under {MIN_NEXT_CLASS}", file=sys.stderr)
        ok = False
    no_fa = sum(1 for p in players.values() if not p.get("faYear"))
    print(f"  {no_fa} on a cap page but in no free-agent class")
    with_money = sum(1 for p in players.values() if p.get("years"))
    if with_money < MIN_PLAYERS * 0.8:
        print(f"  FAIL: only {with_money} players with cap rows", file=sys.stderr)
        ok = False
    return ok


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--delay", type=float, default=0.75,
                    help="seconds between requests to Over The Cap (default 0.75)")
    args = ap.parse_args()
    now = datetime.now(timezone.utc)

    print("Free agency: Over The Cap")
    years = fa_years()
    league_year = years[0] - 1
    print(f"  league year {league_year}, classes {years[0]}-{years[-1]}")

    players = {}
    slug_html = ""
    for y in years:
        html = curl_text(FA_AJAX, data=f"action=get_free_agents&season={y}&team_id=")
        slug_html += html
        cls = parse_fa(html, y)
        print(f"  {y}: {len(cls)}")
        for pid, p in cls.items():
            players.setdefault(pid, p)
        time.sleep(args.delay)

    slugs = team_slugs(slug_html)
    print(f"Cap pages: {len(slugs)} clubs")
    for slug in slugs:
        rows, names = parse_team(curl_text(TEAM_PAGE.format(slug=slug)))
        for pid, by_year in rows.items():
            p = players.setdefault(pid, {"name": names[pid]})
            p["years"] = by_year
        print(f"  {slug}: {len(rows)}")
        time.sleep(args.delay)

    for p in players.values():
        p["cutYear"] = cut_year(p.get("years", {}), league_year, p.get("faYear"))

    if not verify(players, league_year):
        print("\nRefusing to overwrite good data.", file=sys.stderr)
        return 1

    out = {
        "leagueYear": league_year,
        "note": ("Contracts from Over The Cap, keyed by OTC player id. faYear is "
                 "the league year the player becomes a free agent and faType how "
                 "(UFA, RFA, ERFA, SFA, or Void — void years, effectively UFA); "
                 f"faYear {league_year + 1} means {league_year} is his final season. "
                 "years maps league year to [cap number, guaranteed salary, dead "
                 "money if cut pre-June 1, cap savings if cut pre-June 1]; savings "
                 "is negative when the cut costs cap. cutYear is the first league "
                 "year after this one, before faYear, where that cut saves at least "
                 "as much as it leaves in dead money."),
        "sources": {"freeAgency": FA_PAGE, "capPages": TEAM_PAGE.format(slug="{club}")},
        "fetchedAt": now.isoformat(timespec="seconds"),
        "players": {str(pid): p for pid, p in sorted(players.items())},
    }
    out_path = repo_path("data", "nfl_contracts.json")
    with open(out_path, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"\nWrote {len(players)} players to {os.path.abspath(out_path)} "
          f"({os.path.getsize(out_path) / 1024:.0f} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
