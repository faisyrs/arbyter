-- Muster: the stage before the game where armies and terrain are set up.
--  * A game is in Muster when state.setup.muster is a JSON object whose done is not true.
--  * Saves during Muster go through tabletop_muster_save and add no history row, so Muster has no history to step through.
--  * tabletop_commit makes a save a keyframe whenever the game has no history row yet, so the first save after Muster
--    holds the whole state (the next row's change would have no earlier row to apply to).

-- Save p_state as the game's next revision without a history row. Allowed only while the stored state and p_state are
-- both in Muster.
create or replace function public.tabletop_muster_save(p_game uuid, p_expected_revision bigint, p_state jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare old_game public.tabletop_games%rowtype; new_revision bigint;
begin
 if auth.uid() is null then raise exception 'Authentication required' using errcode='28000'; end if;
 if p_state is null or jsonb_typeof(p_state) <> 'object' or jsonb_typeof(p_state->'units') <> 'array' then raise exception 'Invalid game state'; end if;
 select * into old_game from public.tabletop_games where id=p_game and owner_id=auth.uid() for update;
 if not found then raise exception 'Game not found or not authorized'; end if;
 if old_game.revision <> p_expected_revision then raise exception 'Revision conflict: expected %, actual %',p_expected_revision,old_game.revision using errcode='40001'; end if;
 if coalesce(jsonb_typeof(old_game.state->'setup'->'muster'), '') <> 'object' or coalesce(old_game.state->'setup'->'muster'->'done' = 'true'::jsonb, false)
   or coalesce(jsonb_typeof(p_state->'setup'->'muster'), '') <> 'object' or coalesce(p_state->'setup'->'muster'->'done' = 'true'::jsonb, false) then
   raise exception 'Not in Muster';
 end if;
 new_revision:=old_game.revision+1;
 update public.tabletop_games set state=p_state,revision=new_revision,updated_at=now() where id=p_game;
 return new_revision;
end $$;
revoke all on function public.tabletop_muster_save(uuid, bigint, jsonb) from public, anon;
grant execute on function public.tabletop_muster_save(uuid, bigint, jsonb) to authenticated;

-- Save p_state as the game's next revision. p_change: what changed since the state saved at p_expected_revision, as the
-- caller computed it; the row stores it unless the save is a keyframe. A save is a keyframe when it has no change or
-- the game has no history row yet.
create or replace function public.tabletop_commit(p_game uuid, p_expected_revision bigint, p_state jsonb,
  p_action text, p_change jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare old_game public.tabletop_games%rowtype; new_revision bigint; key boolean;
begin
 if auth.uid() is null then raise exception 'Authentication required' using errcode='28000'; end if;
 if p_action not in ('save','move','undo','redo','reset','import','turn','proposal_accept','damage','score','effect','batch','stratagem') then raise exception 'Invalid action'; end if;
 if p_state is null or jsonb_typeof(p_state) <> 'object' or jsonb_typeof(p_state->'units') <> 'array' then raise exception 'Invalid game state'; end if;
 if p_change is not null and jsonb_typeof(p_change) <> 'object' then raise exception 'Invalid change'; end if;
 select * into old_game from public.tabletop_games where id=p_game and owner_id=auth.uid() for update;
 if not found then raise exception 'Game not found or not authorized'; end if;
 if old_game.revision <> p_expected_revision then raise exception 'Revision conflict: expected %, actual %',p_expected_revision,old_game.revision using errcode='40001'; end if;
 new_revision:=old_game.revision+1;
 key := p_change is null or not exists (select 1 from public.tabletop_events where game_id = p_game);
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

notify pgrst, 'reload schema';
