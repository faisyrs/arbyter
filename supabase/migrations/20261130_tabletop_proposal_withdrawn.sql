-- The AI can take back a proposal it no longer wants approved: a revised proposal replaces its earlier ones.
alter table public.tabletop_proposals drop constraint tabletop_proposals_status_check;
alter table public.tabletop_proposals add constraint tabletop_proposals_status_check
  check (status = any (array['pending', 'accepted', 'rejected', 'withdrawn']));
