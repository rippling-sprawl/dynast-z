"""
The current season's play-by-play, tallied per team for the Playoff Manifesto.

One pass over nflverse's play_by_play_{season}.csv.gz (regular season only)
for everything the Manifesto's metrics and card notes need that a standings
feed does not carry. Used by scripts/build_playoff_manifesto.py; not a script
of its own.

Per team, offense unless it says otherwise:

  pressures / dropbacks       defense: dropbacks faced ending in a sack or a
                              QB hit, the same definition Baker's Buns' Havoc
                              used (scripts/fetch_nfl_regression.py)
  takeaways / giveaways       interceptions and lost fumbles on scrimmage plays
  sacks / sacks_allowed       defense: sacks made; offense: sacks taken
  third_*, fourth_*           conversions and attempts on plays the team chose
                              to run; punts and field goals are not attempts
  rz_trips / rz_tds           drives that ran a play from the opponent's 20 or
                              closer, and those that ended in a touchdown
  def_third_*, def_fourth_*,  the same three, allowed: what opponents did
  def_rz_*                    against this team's defense
  pen_count / pen_yards       accepted penalties against the team, any phase
  games                       game id -> (opponent, points for, points against)

and across the league:

  qbs     passer id -> name, team, dropbacks, EPA; the team's starter is the
          one with the most dropbacks for it
  faced   defense -> [(week, opponent, passer id, game id)] — the opposing
          passer with the most dropbacks in each game
  rz_targets  offense -> receiver id -> {name, targets, tds} inside the 20
"""
import collections
import csv
import gzip
import io

PBP_URL = ("https://github.com/nflverse/nflverse-data/releases/download/pbp/"
           "play_by_play_{season}.csv.gz")
PBP_ABBR = {"LA": "LAR", "WAS": "WSH"}


def _abbr(t):
    return PBP_ABBR.get(t, t)


def _flag(row, key):
    return row.get(key) == "1"


def _num(text):
    if text in (None, "", "NA"):
        return None
    try:
        return float(text)
    except ValueError:
        return None


def tally(blob):
    teams = {}

    def team(t):
        t = _abbr(t)
        if t not in teams:
            teams[t] = dict(dropbacks=0, pressures=0, sacks=0, sacks_allowed=0,
                            takeaways=0, giveaways=0,
                            third_conv=0, third_att=0, fourth_conv=0, fourth_att=0,
                            rz_trips=0, rz_tds=0, pen_count=0, pen_yards=0,
                            def_third_conv=0, def_third_att=0, def_fourth_conv=0,
                            def_fourth_att=0, def_rz_trips=0, def_rz_tds=0, games={})
        return teams[t]

    qbs = {}
    game_qb = collections.defaultdict(collections.Counter)   # (game, offense) -> passer -> dropbacks
    game_meta = {}                                            # game -> (week, home, away)
    drives = {}                                               # (game, drive) -> [offense, defense, in_rz, td]
    rz_targets = collections.defaultdict(dict)
    last_week = 0

    reader = csv.DictReader(io.TextIOWrapper(gzip.open(io.BytesIO(blob)), encoding="utf-8"))
    for row in reader:
        if row["season_type"] != "REG":
            continue
        gid = row["game_id"]
        week = int(row["week"])
        last_week = max(last_week, week)
        home, away = _abbr(row["home_team"]), _abbr(row["away_team"])
        game_meta[gid] = (week, home, away)
        if row["home_score"] and row["away_score"]:
            hs, aws = int(float(row["home_score"])), int(float(row["away_score"]))
            team(home)["games"][gid] = (away, hs, aws)
            team(away)["games"][gid] = (home, aws, hs)

        # Penalties first: they ride on every kind of play, no_play included.
        if _flag(row, "penalty") and row.get("penalty_team"):
            yards = _num(row.get("penalty_yards")) or 0
            if yards > 0:
                pt = team(row["penalty_team"])
                pt["pen_count"] += 1
                pt["pen_yards"] += yards

        if not row["posteam"] or not row["defteam"]:
            continue
        off_abbr = _abbr(row["posteam"])
        if row["play_type"] not in ("pass", "run"):
            continue
        off, dfn = team(row["posteam"]), team(row["defteam"])

        # A drive is a red-zone trip if any scrimmage play on it started at the
        # 20 or closer. Two-point tries are not drives.
        yl = _num(row.get("yardline_100"))
        if row.get("fixed_drive") and not _flag(row, "two_point_attempt"):
            d = drives.setdefault((gid, row["fixed_drive"]),
                                  [off_abbr, _abbr(row["defteam"]), False, False])
            if yl is not None and yl <= 20:
                d[2] = True
            if row.get("fixed_drive_result") == "Touchdown":
                d[3] = True

        if _flag(row, "qb_dropback"):
            dfn["dropbacks"] += 1
            if _flag(row, "sack") or _flag(row, "qb_hit"):
                dfn["pressures"] += 1
            if _flag(row, "sack"):
                dfn["sacks"] += 1
                off["sacks_allowed"] += 1
            pid = row.get("passer_player_id") or (
                row.get("rusher_player_id") if _flag(row, "qb_scramble") else "")
            name = row.get("passer_player_name") or (
                row.get("rusher_player_name") if _flag(row, "qb_scramble") else "")
            if pid:
                q = qbs.setdefault(pid, {"name": name, "teams": collections.Counter(),
                                         "dropbacks": 0, "epa": 0.0})
                q["dropbacks"] += 1
                q["teams"][off_abbr] += 1
                q["epa"] += _num(row.get("qb_epa")) or 0.0
                game_qb[(gid, off_abbr)][pid] += 1

        turnovers = _flag(row, "interception") + _flag(row, "fumble_lost")
        off["giveaways"] += turnovers
        dfn["takeaways"] += turnovers

        for down in ("third", "fourth"):
            if _flag(row, f"{down}_down_converted"):
                off[f"{down}_conv"] += 1
                off[f"{down}_att"] += 1
                dfn[f"def_{down}_conv"] += 1
                dfn[f"def_{down}_att"] += 1
            elif _flag(row, f"{down}_down_failed"):
                off[f"{down}_att"] += 1
                dfn[f"def_{down}_att"] += 1

        rid = row.get("receiver_player_id")
        if rid and yl is not None and yl <= 20 and _flag(row, "pass_attempt") \
                and not _flag(row, "two_point_attempt"):
            r = rz_targets[off_abbr].setdefault(
                rid, {"name": row.get("receiver_player_name") or "", "targets": 0, "tds": 0})
            r["targets"] += 1
            r["tds"] += _flag(row, "pass_touchdown")

    for offense, defense, in_rz, td in drives.values():
        if in_rz:
            team(offense)["rz_trips"] += 1
            team(offense)["rz_tds"] += td
            team(defense)["def_rz_trips"] += 1
            team(defense)["def_rz_tds"] += td

    faced = collections.defaultdict(list)
    for (gid, offense), counts in game_qb.items():
        week, home, away = game_meta[gid]
        defense = home if offense == away else away
        faced[defense].append((week, offense, counts.most_common(1)[0][0], gid))
    for lst in faced.values():
        lst.sort()

    return {"teams": teams, "qbs": qbs, "faced": dict(faced),
            "rz_targets": dict(rz_targets), "through_week": last_week}
