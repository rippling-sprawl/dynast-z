-- Every team's season as Pro Football Reference rates it, and where it
-- finished: one row per team per season, behind /football/srs and
-- /football/preseason-olines.
--
--   team        the franchise's current abbreviation (San Diego Chargers ->
--               LAC, Houston Oilers -> TEN), so a franchise's history lines up
--   name        the franchise's name that season, as the page prints it
--   finish      '--' missed the playoffs, else the round it went out in:
--               WC, DIV, CONF, 'SB 2nd' (lost the Super Bowl), 'SB 1st' (won it)
--   w, l, t     the record. record_src says where it came from: 'standings'
--               is a tally of data/nfl_schedule_{season}.json's final scores
--               (2002 on), 'sheet' the original spreadsheet import (before)
--   sos..dsrs   PFR's Simple Rating System: strength of schedule, the rating,
--               and its offensive and defensive halves
--   pff_ol/dl   PFF's preseason offensive / defensive line rank, 1-32
--
-- Seeded once from the original spreadsheet by archive/srs_import_sheet.py,
-- backfilled by scripts/srs_sync.py; read and edited through
-- api/srs.py (anyone may read, an admin may edit finish, SoS/SRS/OSRS/DSRS and
-- the PFF ranks). The record is never edited by hand.
--
-- Run once in the Supabase SQL editor.

create table if not exists srs_seasons (
  season      int         not null,
  team        text        not null,
  name        text        not null,
  conf        text,
  finish      text        check (finish in ('--', 'WC', 'DIV', 'CONF', 'SB 2nd', 'SB 1st')),
  w           int,
  l           int,
  t           int,
  sos         numeric(5,1),
  srs         numeric(5,1),
  osrs        numeric(5,1),
  dsrs        numeric(5,1),
  pff_ol      int         check (pff_ol between 1 and 32),
  pff_dl      int         check (pff_dl between 1 and 32),
  record_src  text,
  updated_by  text,
  updated_at  timestamptz not null default now(),
  primary key (season, team)
);

-- Reads and writes go through the endpoint (service key), so RLS can stay closed.
alter table srs_seasons enable row level security;
