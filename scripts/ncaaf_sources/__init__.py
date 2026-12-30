"""College football data sources for scripts/build_ncaaf_playoffs.py.

Each module exposes the same functions, so the build can switch with
--source without touching anything downstream:

    regular_weeks()            -> [int]   the season's regular-season weeks
    scoreboard(week, post)     -> [game]  one week's FBS games (post=True: the postseason)
    team(team_id)              -> team    identity, color, logo
    team_stats(team_id)        -> {name: value}  season totals, flattened
    rankings()                 -> {poll: [{rank, seed, team_id}]}
    game_leaders(event_id)     -> {team_id: passer name}

`game` is normalized: {id, date, week, post, name, neutral, status, venue,
away, home} with each side {id, abbr, name, color, logo, score, line[],
rank}, plus vegas {spread, total, provider} or None.
"""
