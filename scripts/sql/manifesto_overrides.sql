-- Hand edits to the Playoff Manifesto's raw metric values: one row per team per
-- season, `data` holding {metric: value} for each metric an admin has set,
-- e.g. {"oLine": 4, "havoc": 18.2}. A metric absent from `data` falls back to
-- the value data/playoff_manifesto_{season}.json was built with.
--
-- The keys are the page's metric keys (ptDiffPlayoff, oLine, havoc, downs,
-- redZone, sos, turnovers, coaches, luck, penalties), the values in the units
-- the card's Inputs table shows. The page applies them on load and re-scores
-- the whole league (z-scores, ranks, the composite) from the edited values.
--
-- Read and written by api/manifesto.py: anyone may read; only an active admin
-- may write. `updated_by` is the writer's username.
--
-- Run once in the Supabase SQL editor.

create table if not exists manifesto_overrides (
  season      int         not null,
  team        text        not null,
  data        jsonb       not null default '{}'::jsonb,
  updated_by  text,
  updated_at  timestamptz not null default now(),
  primary key (season, team)
);

-- Reads and writes go through the endpoint (service key), so RLS stays closed.
alter table manifesto_overrides enable row level security;
