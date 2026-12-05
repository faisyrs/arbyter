-- The reach grids a plan_move made before it ran out of time, kept so the call that carries the plan on (with its
-- continue token) rebuilds them instead of searching again. One row per grid, in the order the plan made them.
-- Owner-only, like games; rows older than an hour are no use to any plan and are deleted as new ones are kept.
create table public.tabletop_plan_grids (
  plan_id uuid not null,
  idx integer not null check (idx >= 0),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  data text not null,
  created_at timestamptz not null default now(),
  primary key (plan_id, idx)
);
alter table public.tabletop_plan_grids enable row level security;
create policy tabletop_plan_grids_owner on public.tabletop_plan_grids for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
grant select, insert, delete on public.tabletop_plan_grids to authenticated;
create index tabletop_plan_grids_created on public.tabletop_plan_grids (created_at);
