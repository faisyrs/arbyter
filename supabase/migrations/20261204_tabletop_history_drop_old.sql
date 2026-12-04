-- The forms of these functions that saved history before changes were stored; nothing calls them now.
-- Run in the Supabase SQL editor (the connector cannot run DROP).
drop function if exists public.tabletop_commit(uuid, bigint, jsonb, text);
drop function if exists public.tabletop_resolve_proposal(uuid, boolean, bigint, text);
drop function if exists public.tabletop_branch(uuid, bigint, text);
notify pgrst, 'reload schema';
