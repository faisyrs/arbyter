-- A player's saved armies: each imported army list, kept as its original export text so any later game can import it
-- again without pasting. Owner-only, like games.
create table public.tabletop_armies (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  raw text not null,
  raw_hash text generated always as (md5(raw)) stored,
  faction text,
  points integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, raw_hash)
);
alter table public.tabletop_armies enable row level security;
create policy tabletop_armies_owner on public.tabletop_armies for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
grant select, update (name, updated_at), delete on public.tabletop_armies to authenticated;

-- Saves an imported list; the same text saved again returns the army already there, keeping its (possibly renamed) name.
create or replace function public.tabletop_save_army(p_name text, p_raw text, p_faction text, p_points integer)
returns table(id uuid, name text, created boolean) language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_name text;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if coalesce(trim(p_raw), '') = '' then raise exception 'Army list text required'; end if;
  insert into tabletop_armies(owner_id, name, raw, faction, points)
    values (auth.uid(), left(coalesce(nullif(trim(p_name), ''), 'Army list'), 120), p_raw, p_faction, p_points)
    on conflict (owner_id, raw_hash) do nothing
    returning tabletop_armies.id, tabletop_armies.name into v_id, v_name;
  if v_id is not null then return query select v_id, v_name, true; return; end if;
  return query select a.id, a.name, false from tabletop_armies a where a.owner_id = auth.uid() and a.raw_hash = md5(p_raw);
end $$;
revoke all on function public.tabletop_save_army(text, text, text, integer) from public, anon;
grant execute on function public.tabletop_save_army(text, text, text, integer) to authenticated;
