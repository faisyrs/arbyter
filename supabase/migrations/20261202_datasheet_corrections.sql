-- Lets the content's editor (the app's owner) write one characteristic of one profile or weapon of a 11th-edition
-- datasheet from the app. The editors are listed in content_editors, which no client can read or write directly;
-- the functions below are the only way in, and datasheet_correct refuses everyone else.

create table if not exists public.content_editors (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.content_editors enable row level security;

create or replace function public.is_content_editor()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.content_editors e where e.user_id = auth.uid());
$$;

create or replace function public.datasheet_correct(p_slug text, p_part text, p_name text, p_key text, p_value text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare arr jsonb; idx int; entry jsonb;
begin
  if not public.is_content_editor() then raise exception 'Only a content editor can correct a datasheet'; end if;
  if p_part is null or p_part not in ('profiles', 'ranged', 'melee') then
    raise exception 'Part must be profiles, ranged or melee'; end if;
  if p_key is null or p_key !~ '^[A-Za-z]{1,8}$' then raise exception 'Key must be a plain characteristic name'; end if;
  if p_value is null then raise exception 'A value is required'; end if;

  select case p_part when 'profiles' then d.profiles when 'ranged' then d.ranged else d.melee end into arr
    from public.datasheets d where d.edition = 11 and d.slug = p_slug;
  if not found then raise exception 'No 11th-edition datasheet with slug %', p_slug; end if;

  select (o.ord - 1)::int into idx
    from jsonb_array_elements(coalesce(arr, '[]'::jsonb)) with ordinality as o(e, ord)
    where o.e ->> 'name' = p_name order by o.ord limit 1;
  if idx is null then raise exception 'No % entry named % on %', p_part, p_name, p_slug; end if;

  arr := jsonb_set(arr, array[idx::text, p_key], to_jsonb(p_value));
  entry := arr -> idx;
  update public.datasheets d set
    profiles = case when p_part = 'profiles' then arr else d.profiles end,
    ranged   = case when p_part = 'ranged'   then arr else d.ranged end,
    melee    = case when p_part = 'melee'    then arr else d.melee end
  where d.edition = 11 and d.slug = p_slug;
  return entry;
end $$;

revoke all on function public.is_content_editor() from public, anon;
revoke all on function public.datasheet_correct(text, text, text, text, text) from public, anon;
grant execute on function public.is_content_editor() to authenticated;
grant execute on function public.datasheet_correct(text, text, text, text, text) to authenticated;
