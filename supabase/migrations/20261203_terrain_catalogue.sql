-- Terrain pieces and area shapes are defined once (terrain_catalogue) and placed on maps
-- (battlefield_map_placements). The engine builds a map's terrain features from its placements, and falls back
-- to the traced battlefield_map_features rows for any map or feature without one.

create table if not exists public.terrain_catalogue (
  id text primary key,
  kind text not null check (kind in ('piece', 'area')),
  feature_type text,
  -- piece: one ring in piece-local inches (origin at its centroid); area: one ring in template coordinates
  outline jsonb not null,
  -- piece: {"floor": [ring, ..], "low": [ring, ..]} in the same coordinates as the outline
  parts jsonb not null default '{}'::jsonb
);

create table if not exists public.battlefield_map_placements (
  map_id text not null references public.battlefield_maps(id),
  placement_id text not null,
  catalogue_id text not null references public.terrain_catalogue(id),
  x float8 not null,
  y float8 not null,
  angle float8 not null default 0,
  mirrored boolean not null default false,
  group_id text,
  source_feature_id text,
  fit_error float8,
  primary key (map_id, placement_id)
);

alter table public.terrain_catalogue enable row level security;
alter table public.battlefield_map_placements enable row level security;

create policy terrain_catalogue_read on public.terrain_catalogue for select to authenticated using (true);
create policy battlefield_map_placements_read on public.battlefield_map_placements for select to authenticated using (true);

-- Area shapes are the area templates' own outlines, which template_transform maps into.
insert into public.terrain_catalogue (id, kind, feature_type, outline)
select 'area-' || t.id, 'area', 'terrain_area', t.geometry -> 'coordinates' -> 0
from public.terrain_templates t
on conflict (id) do update set outline = excluded.outline;
