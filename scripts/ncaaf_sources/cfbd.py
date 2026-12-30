"""CollegeFootballData.com (CFBD), the intended long-term NCAAF source.

Not wired yet: it needs a free API key (https://collegefootballdata.com/key)
in .env as CFBD_API_KEY. Each function below lists the CFBD endpoint that
replaces its ESPN counterpart in ncaaf_sources/espn.py. It must return the
same normalized shapes (see ncaaf_sources/__init__.py).

CFBD also has data ESPN does not, which would retire some of the page's
footnotes:
    /ratings/srs            an official-ish SRS (our own solve stands in)
    /stats/season/advanced  red-zone and havoc, offense and defense
    /lines                  several books' spreads and totals
"""

NEEDS_KEY = "CFBD source not wired: add CFBD_API_KEY to .env and implement ncaaf_sources/cfbd.py"


def _todo(*_a, **_k):
    raise NotImplementedError(NEEDS_KEY)


regular_weeks = _todo   # /calendar?year=
scoreboard = _todo      # /games?year=&week=&seasonType= + /games/teams (linescores)
team = _todo            # /teams/fbs (logos, color)
team_stats = _todo      # /stats/season?year=&team=
rankings = _todo        # /rankings?year=&seasonType=postseason
game_leaders = _todo    # /games/players?id=&category=passing
