-- Saved history keeps a whole state only at keyframes and otherwise what each save changed.
--  * A keyframe row holds the whole state in next_state; any other row holds only its change (see js/engine/history.js:
--    whole units that differ, top-level keys that differ, log entries added, changed or removed), with next_state null.
--  * A save is a keyframe when the caller sends no change, when the game has no keyframe yet, when the turn's round,
--    active side, phase or started flag changed, or when 19 saves since the last keyframe were stored as changes
--    (E.isKeyframe is the same rule).
--  * prior_state is kept only on a game's first save, as the state before it (revision 0).
--  * Every row records the saved state's turn, highest log number (logSeq) and setup, so lists of revisions need no state.
-- Rows saved before this hold whole prior_state and next_state; they read as keyframes (keyframe defaults to true) and
-- are not converted.

alter table public.tabletop_events
  add column if not exists change jsonb,
  add column if not exists keyframe boolean not null default true,
  add column if not exists turn jsonb,
  add column if not exists log_seq bigint,
  add column if not exists setup jsonb;
alter table public.tabletop_events alter column prior_state drop not null, alter column next_state drop not null;
alter table public.tabletop_events drop constraint if exists tabletop_events_state_or_change;
-- Checked for new rows only: rows saved before this are left as they are.
alter table public.tabletop_events add constraint tabletop_events_state_or_change
  check (keyframe = (next_state is not null) and (keyframe or change is not null)) not valid;

-- The four-argument form is replaced by one whose extra argument has a default, so a four-argument call still resolves
-- to it (two overloads would make that call ambiguous).
drop function if exists public.tabletop_commit(uuid, bigint, jsonb, text);

-- Save p_state as the game's next revision. p_change: what changed since the state saved at p_expected_revision, as the
-- caller computed it; the row stores it unless the save is a keyframe.
create or replace function public.tabletop_commit(p_game uuid, p_expected_revision bigint, p_state jsonb,
  p_action text default 'save', p_change jsonb default null)
returns bigint language plpgsql security definer set search_path = '' as $$
declare old_game public.tabletop_games%rowtype; new_revision bigint; last_key bigint; since_key bigint; key boolean;
begin
 if auth.uid() is null then raise exception 'Authentication required' using errcode='28000'; end if;
 if p_action not in ('save','move','undo','redo','reset','import','turn','proposal_accept','damage','score','effect','batch','stratagem') then raise exception 'Invalid action'; end if;
 if p_state is null or jsonb_typeof(p_state) <> 'object' or jsonb_typeof(p_state->'units') <> 'array' then raise exception 'Invalid game state'; end if;
 if p_change is not null and jsonb_typeof(p_change) <> 'object' then raise exception 'Invalid change'; end if;
 select * into old_game from public.tabletop_games where id=p_game and owner_id=auth.uid() for update;
 if not found then raise exception 'Game not found or not authorized'; end if;
 if old_game.revision <> p_expected_revision then raise exception 'Revision conflict: expected %, actual %',p_expected_revision,old_game.revision using errcode='40001'; end if;
 new_revision:=old_game.revision+1;
 select max(e.revision) into last_key from public.tabletop_events e where e.game_id=p_game and e.keyframe;
 if last_key is not null then
   select count(*) into since_key from public.tabletop_events e where e.game_id=p_game and e.revision > last_key;
 end if;
 key := p_change is null or last_key is null or since_key >= 19
   or (old_game.state->'turn'->>'round', old_game.state->'turn'->>'active', old_game.state->'turn'->>'phase', old_game.state->'turn'->>'started')
      is distinct from (p_state->'turn'->>'round', p_state->'turn'->>'active', p_state->'turn'->>'phase', p_state->'turn'->>'started');
 update public.tabletop_games set state=p_state,revision=new_revision,updated_at=now(),
   turn_number=coalesce((p_state->'turn'->>'round')::int, turn_number),
   active_side=coalesce(p_state->'turn'->>'active', active_side),
   phase=coalesce(p_state->'turn'->>'phase', phase)
 where id=p_game;
 insert into public.tabletop_events(game_id,revision,actor_id,action,prior_state,next_state,change,keyframe,turn,log_seq,setup)
 values(p_game,new_revision,auth.uid(),p_action,
   case when old_game.revision = 0 then old_game.state end,
   case when key then p_state end,
   case when not key then p_change end,
   key,
   p_state->'turn',
   case when jsonb_typeof(p_state->'logSeq') = 'number' then floor((p_state->>'logSeq')::numeric)::bigint end,
   p_state->'setup');
 return new_revision;
end $$;
revoke all on function public.tabletop_commit(uuid, bigint, jsonb, text, jsonb) from public, anon;
grant execute on function public.tabletop_commit(uuid, bigint, jsonb, text, jsonb) to authenticated, service_role;

-- A log with every proposal entry numbered after p_seq0 marked with where the proposal was approved.
create or replace function public.tabletop_mark_via(p_log jsonb, p_seq0 bigint, p_via text)
returns jsonb language sql immutable set search_path = '' as $$
 select case when jsonb_typeof(p_log) = 'array' then
   (select coalesce(jsonb_agg(case when e->>'kind' = 'proposal' and coalesce((e->>'seq')::bigint, 0) > p_seq0
      then e || jsonb_build_object('via', p_via) else e end order by i), '[]'::jsonb)
    from jsonb_array_elements(p_log) with ordinality t(e, i))
 else p_log end
$$;
revoke all on function public.tabletop_mark_via(jsonb, bigint, text) from public, anon;
grant execute on function public.tabletop_mark_via(jsonb, bigint, text) to authenticated, service_role;

-- The four-argument form is replaced by one whose extra argument has a default, so the existing calls still resolve to it.
drop function if exists public.tabletop_resolve_proposal(uuid, boolean, bigint, text);

-- Approve or reject the caller's proposal.
--  * Resolving it the way it was already resolved returns that outcome again (already_resolved = true); resolving it
--    the other way, or resolving a withdrawn proposal, is refused.
--  * With p_expected_revision (the revision the caller believes the game is at), resolving is refused when the game
--    is at another revision, and approving is refused when the proposal was made at an older revision.
--    Without it (the app), an approval still fails with a revision conflict unless the proposal is based on the
--    current revision.
--  * An approval commits the proposed state, with the proposal's log entry marked with p_via. p_change: what the
--    proposal changes from the state saved at its revision; it is marked the same way, and dropped (the save becomes a
--    keyframe) when it lacks a marked entry.
create or replace function public.tabletop_resolve_proposal(p_proposal uuid, p_approved boolean,
  p_expected_revision bigint default null, p_via text default 'app', p_change jsonb default null)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  p public.tabletop_proposals%rowtype;
  want text;
  g_rev bigint;
  g_state jsonb;
  st jsonb;
  ch jsonb := p_change;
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
     st := jsonb_set(st, '{log}', public.tabletop_mark_via(st->'log', seq0, p_via));
     if ch is not null then
       if jsonb_typeof(ch->'log'->'set') = 'array' then ch := jsonb_set(ch, '{log,set}', public.tabletop_mark_via(ch->'log'->'set', seq0, p_via)); end if;
       if jsonb_typeof(ch->'keys'->'set'->'log') = 'array' then ch := jsonb_set(ch, '{keys,set,log}', public.tabletop_mark_via(ch->'keys'->'set'->'log', seq0, p_via));
       elsif exists (select 1 from jsonb_array_elements(st->'log') e
           where e->>'kind' = 'proposal' and coalesce((e->>'seq')::bigint, 0) > seq0
             and not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(ch->'log'->'set') = 'array' then ch->'log'->'set' else '[]'::jsonb end) c where c->'seq' = e->'seq')) then
         ch := null;
       end if;
     end if;
   end if;
   r := public.tabletop_commit(p.game_id, p.based_on_revision, st, 'proposal_accept', ch);
 end if;
 update public.tabletop_proposals set status=want, resolved_via=p_via, resolved_at=now(), resolved_revision=coalesce(r, g_rev)
   where id=p.id returning * into p;
 if not found then raise exception 'Proposal update failed'; end if;
 return jsonb_build_object('proposal_id', p.id, 'game_id', p.game_id, 'status', p.status, 'revision', p.resolved_revision,
   'resolved_via', p.resolved_via, 'resolved_at', p.resolved_at, 'already_resolved', false);
end $$;
revoke all on function public.tabletop_resolve_proposal(uuid, boolean, bigint, text, jsonb) from public, anon;
grant execute on function public.tabletop_resolve_proposal(uuid, boolean, bigint, text, jsonb) to authenticated, service_role;

-- A branch: a new game whose first state is p_state, the state the caller rebuilt for p_revision of p_game (revision
-- 0: the state before the first save). Runs as the caller, so row-level security limits it to the caller's own games.
drop function if exists public.tabletop_branch(uuid, bigint, text);
create or replace function public.tabletop_branch(p_game uuid, p_revision bigint, p_name text, p_state jsonb)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare g public.tabletop_games%rowtype; new_id uuid;
begin
 if auth.uid() is null then raise exception 'Authentication required' using errcode='28000'; end if;
 if p_state is null or jsonb_typeof(p_state) <> 'object' or jsonb_typeof(p_state->'units') <> 'array' then raise exception 'Invalid game state'; end if;
 select * into g from public.tabletop_games where id=p_game and owner_id=auth.uid();
 if not found then raise exception 'Game not found or not authorized'; end if;
 if p_revision is null or p_revision < 0 or p_revision > g.revision then raise exception 'Revision % not found', p_revision; end if;
 insert into public.tabletop_games(owner_id,name,board_width,board_height,turn_number,active_side,phase,state,parent_game_id,parent_revision)
 values(auth.uid(), left(coalesce(nullif(trim(p_name),''), g.name || ' (branch)'), 120), g.board_width, g.board_height,
   coalesce((p_state->'turn'->>'round')::int, 1), coalesce(p_state->'turn'->>'active', g.active_side), coalesce(p_state->'turn'->>'phase', g.phase),
   p_state, p_game, p_revision)
 returning id into new_id;
 return new_id;
end $$;
revoke all on function public.tabletop_branch(uuid, bigint, text, jsonb) from public, anon;
grant execute on function public.tabletop_branch(uuid, bigint, text, jsonb) to authenticated;
