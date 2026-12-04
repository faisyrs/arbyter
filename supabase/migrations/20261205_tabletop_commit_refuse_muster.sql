-- tabletop_commit refuses a Muster state: saves during Muster go through tabletop_muster_save and keep no history.
-- Otherwise unchanged from 20261205_tabletop_commit_no_muster_prior.sql.

create or replace function public.tabletop_commit(p_game uuid, p_expected_revision bigint, p_state jsonb,
  p_action text, p_change jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare old_game public.tabletop_games%rowtype; new_revision bigint; key boolean; in_muster boolean;
begin
 if auth.uid() is null then raise exception 'Authentication required' using errcode='28000'; end if;
 if p_action not in ('save','move','undo','redo','reset','import','turn','proposal_accept','damage','score','effect','batch','stratagem') then raise exception 'Invalid action'; end if;
 if p_state is null or jsonb_typeof(p_state) <> 'object' or jsonb_typeof(p_state->'units') <> 'array' then raise exception 'Invalid game state'; end if;
 if p_change is not null and jsonb_typeof(p_change) <> 'object' then raise exception 'Invalid change'; end if;
 select * into old_game from public.tabletop_games where id=p_game and owner_id=auth.uid() for update;
 if not found then raise exception 'Game not found or not authorized'; end if;
 if old_game.revision <> p_expected_revision then raise exception 'Revision conflict: expected %, actual %',p_expected_revision,old_game.revision using errcode='40001'; end if;
 new_revision:=old_game.revision+1;
 in_muster := coalesce(jsonb_typeof(old_game.state->'setup'->'muster'), '') = 'object' and not coalesce(old_game.state->'setup'->'muster'->'done' = 'true'::jsonb, false);
 -- A save while the stored game and the saved state are both in Muster belongs to tabletop_muster_save (no history);
 -- this one would put a Muster state into history, so it is refused (an app tab older than Muster).
 if in_muster and coalesce(jsonb_typeof(p_state->'setup'->'muster'), '') = 'object' and not coalesce(p_state->'setup'->'muster'->'done' = 'true'::jsonb, false) then
   raise exception 'Muster saves keep no history: reload the game';
 end if;
 key := p_change is null or not exists (select 1 from public.tabletop_events where game_id = p_game);
 update public.tabletop_games set state=p_state,revision=new_revision,updated_at=now(),
   turn_number=coalesce((p_state->'turn'->>'round')::int, turn_number),
   active_side=coalesce(p_state->'turn'->>'active', active_side),
   phase=coalesce(p_state->'turn'->>'phase', phase)
 where id=p_game;
 insert into public.tabletop_events(game_id,revision,actor_id,action,prior_state,next_state,change,keyframe,turn,log_seq,setup)
 values(p_game,new_revision,auth.uid(),p_action,
   case when old_game.revision = 0 and not in_muster then old_game.state end,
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
