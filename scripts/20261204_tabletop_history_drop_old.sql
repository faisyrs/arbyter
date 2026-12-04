-- ONE-OFF, ALREADY RUN: run once by hand in the Supabase SQL editor on 2026-12-04. Do not run it again: it deletes
-- every saved game. It is kept as the record of what was run; it is not a migration.
--
-- The forms of these functions that saved history before changes were stored; nothing calls them now.
-- Run in the Supabase SQL editor (the connector cannot run DROP).
-- Every game saved so far: test games from before the change history (events, proposals, messages and notes go with
-- them).
delete from public.tabletop_games;

drop function if exists public.tabletop_commit(uuid, bigint, jsonb, text);
drop function if exists public.tabletop_resolve_proposal(uuid, boolean, bigint, text);
drop function if exists public.tabletop_branch(uuid, bigint, text);
notify pgrst, 'reload schema';
