create or replace function public.tabletop_rename(p_game uuid, p_name text)
returns table(id uuid, name text) language plpgsql security definer set search_path = public as $$
begin
  if coalesce(trim(p_name), '') = '' then raise exception 'Name required'; end if;
  return query update tabletop_games g set name = left(trim(p_name), 120)
    where g.id = p_game and g.owner_id = auth.uid() returning g.id, g.name;
  if not found then raise exception 'Game not found or not authorized'; end if;
end $$;
revoke all on function public.tabletop_rename(uuid, text) from public, anon;
grant execute on function public.tabletop_rename(uuid, text) to authenticated;
