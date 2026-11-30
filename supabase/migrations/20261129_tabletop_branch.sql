-- Branches: a game can start from any revision of another game the player owns, keeping a link back to it.
alter table public.tabletop_games
  add column if not exists parent_game_id uuid references public.tabletop_games(id) on delete set null,
  add column if not exists parent_revision bigint;

-- Saves record which kind of action they were; stratagem use is one.
alter table public.tabletop_events drop constraint if exists tabletop_events_action_check;
alter table public.tabletop_events add constraint tabletop_events_action_check check (action = any (array[
  'save','move','undo','redo','reset','import','turn','proposal_accept','damage','score','effect','batch','stratagem']));

create or replace function public.tabletop_commit(p_game uuid, p_expected_revision bigint, p_state jsonb, p_action text default 'save')
returns bigint language plpgsql security definer set search_path = '' as $$
declare old_game public.tabletop_games%rowtype; new_revision bigint;
begin
 if auth.uid() is null then raise exception 'Authentication required' using errcode='28000'; end if;
 if p_action not in ('save','move','undo','redo','reset','import','turn','proposal_accept','damage','score','effect','batch','stratagem') then raise exception 'Invalid action'; end if;
 if p_state is null or jsonb_typeof(p_state) <> 'object' or jsonb_typeof(p_state->'units') <> 'array' then raise exception 'Invalid game state'; end if;
 select * into old_game from public.tabletop_games where id=p_game and owner_id=auth.uid() for update;
 if not found then raise exception 'Game not found or not authorized'; end if;
 if old_game.revision <> p_expected_revision then raise exception 'Revision conflict: expected %, actual %',p_expected_revision,old_game.revision using errcode='40001'; end if;
 new_revision:=old_game.revision+1;
 update public.tabletop_games set state=p_state,revision=new_revision,updated_at=now(),
   turn_number=coalesce((p_state->'turn'->>'round')::int, turn_number),
   active_side=coalesce(p_state->'turn'->>'active', active_side),
   phase=coalesce(p_state->'turn'->>'phase', phase)
 where id=p_game;
 insert into public.tabletop_events(game_id,revision,actor_id,action,prior_state,next_state) values(p_game,new_revision,auth.uid(),p_action,old_game.state,p_state);
 return new_revision;
end $$;

-- A new game whose first state is the state saved at p_revision of p_game (revision 0: the state before the first
-- save). Runs as the caller, so row-level security limits it to the caller's own games.
create or replace function public.tabletop_branch(p_game uuid, p_revision bigint, p_name text)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare g public.tabletop_games%rowtype; st jsonb; new_id uuid;
begin
 if auth.uid() is null then raise exception 'Authentication required' using errcode='28000'; end if;
 select * into g from public.tabletop_games where id=p_game and owner_id=auth.uid();
 if not found then raise exception 'Game not found or not authorized'; end if;
 if p_revision = 0 then
   select e.prior_state into st from public.tabletop_events e where e.game_id=p_game order by e.revision asc limit 1;
   if st is null and g.revision = 0 then st := g.state; end if;
 else
   select e.next_state into st from public.tabletop_events e where e.game_id=p_game and e.revision=p_revision;
 end if;
 if st is null then raise exception 'Revision % not found', p_revision; end if;
 insert into public.tabletop_games(owner_id,name,board_width,board_height,turn_number,active_side,phase,state,parent_game_id,parent_revision)
 values(auth.uid(), left(coalesce(nullif(trim(p_name),''), g.name || ' (branch)'), 120), g.board_width, g.board_height,
   coalesce((st->'turn'->>'round')::int, 1), coalesce(st->'turn'->>'active', g.active_side), coalesce(st->'turn'->>'phase', g.phase),
   st, p_game, p_revision)
 returning id into new_id;
 return new_id;
end $$;
revoke all on function public.tabletop_branch(uuid, bigint, text) from public, anon;
grant execute on function public.tabletop_branch(uuid, bigint, text) to authenticated;
