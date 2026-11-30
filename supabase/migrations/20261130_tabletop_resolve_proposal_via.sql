-- A proposal can be approved or rejected from the app or, after the player says so out loud, by the AI in chat.
-- Each resolved proposal records where it was resolved, when, and the game revision it left; rows resolved before
-- this recorded none, so their columns stay null.
alter table public.tabletop_proposals
  add column if not exists resolved_via text,
  add column if not exists resolved_at timestamptz,
  add column if not exists resolved_revision bigint;
alter table public.tabletop_proposals drop constraint if exists tabletop_proposals_resolved_via_check;
alter table public.tabletop_proposals add constraint tabletop_proposals_resolved_via_check
  check (resolved_via is null or resolved_via = any (array['app', 'chat']));

-- The two-argument form is replaced by one whose extra arguments have defaults, so the app's two-argument call
-- still resolves to it (two overloads would make that call ambiguous).
drop function if exists public.tabletop_resolve_proposal(uuid, boolean);

-- Approve or reject the caller's proposal.
--  * Resolving it the way it was already resolved returns that outcome again (already_resolved = true); resolving it
--    the other way, or resolving a withdrawn proposal, is refused.
--  * With p_expected_revision (the revision the caller believes the game is at), resolving is refused when the game
--    is at another revision, and approving is refused when the proposal was made at an older revision.
--    Without it (the app), an approval still fails with a revision conflict unless the proposal is based on the
--    current revision.
--  * An approval commits the proposed state, with the proposal's log entry marked with p_via.
create or replace function public.tabletop_resolve_proposal(p_proposal uuid, p_approved boolean,
  p_expected_revision bigint default null, p_via text default 'app')
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  p public.tabletop_proposals%rowtype;
  want text;
  g_rev bigint;
  g_state jsonb;
  st jsonb;
  seq0 bigint;
  r bigint;
begin
 if auth.uid() is null then raise exception 'Authentication required' using errcode='28000'; end if;
 if p_approved is null then raise exception 'approved must be true or false' using errcode='22023'; end if;
 if p_via is null or p_via not in ('app','chat') then raise exception 'Invalid resolution channel: %', p_via using errcode='22023'; end if;
 select * into p from public.tabletop_proposals where id=p_proposal and proposed_by=auth.uid() for update;
 if not found then raise exception 'Proposal not found' using errcode='P0002'; end if;
 want := case when p_approved then 'accepted' else 'rejected' end;
 if p.status = want then
   return jsonb_build_object('proposal_id', p.id, 'game_id', p.game_id, 'status', p.status, 'revision', p.resolved_revision,
     'resolved_via', p.resolved_via, 'resolved_at', p.resolved_at, 'already_resolved', true);
 end if;
 if p.status <> 'pending' then
   raise exception 'Proposal already %, so it cannot be %', p.status, want using errcode='55000';
 end if;
 -- Read without a row lock: players cannot update games directly (only tabletop_commit can), and an approval's commit
 -- locks the game and checks its revision again.
 select g.revision, g.state into g_rev, g_state from public.tabletop_games g where g.id=p.game_id and g.owner_id=auth.uid();
 if not found then raise exception 'Game not found or not authorized'; end if;
 if p_expected_revision is not null and p_expected_revision <> g_rev then
   raise exception 'Stale: the game is at revision %, not %. Check what changed (get_events_since) and ask the player again', g_rev, p_expected_revision using errcode='40001';
 end if;
 if p_approved then
   if p_expected_revision is not null and p.based_on_revision <> g_rev then
     raise exception 'Stale proposal: made at revision %, the game is now at revision %. Propose again', p.based_on_revision, g_rev using errcode='40001';
   end if;
   st := p.proposed_state;
   -- Mark the proposal's own log entries (those numbered after the current game's last entry) with where it was approved.
   if jsonb_typeof(st->'log') = 'array' then
     seq0 := coalesce((g_state->>'logSeq')::bigint,
       (select max((e->>'seq')::bigint) from jsonb_array_elements(case when jsonb_typeof(g_state->'log') = 'array' then g_state->'log' else '[]'::jsonb end) e), 0);
     st := jsonb_set(st, '{log}', (select coalesce(jsonb_agg(case when e->>'kind' = 'proposal' and coalesce((e->>'seq')::bigint, 0) > seq0
       then e || jsonb_build_object('via', p_via) else e end order by i), '[]'::jsonb) from jsonb_array_elements(st->'log') with ordinality t(e, i)));
   end if;
   r := public.tabletop_commit(p.game_id, p.based_on_revision, st, 'proposal_accept');
 end if;
 update public.tabletop_proposals set status=want, resolved_via=p_via, resolved_at=now(), resolved_revision=coalesce(r, g_rev)
   where id=p.id returning * into p;
 if not found then raise exception 'Proposal update failed'; end if;
 return jsonb_build_object('proposal_id', p.id, 'game_id', p.game_id, 'status', p.status, 'revision', p.resolved_revision,
   'resolved_via', p.resolved_via, 'resolved_at', p.resolved_at, 'already_resolved', false);
end $$;
revoke all on function public.tabletop_resolve_proposal(uuid, boolean, bigint, text) from public, anon;
grant execute on function public.tabletop_resolve_proposal(uuid, boolean, bigint, text) to authenticated, service_role;
