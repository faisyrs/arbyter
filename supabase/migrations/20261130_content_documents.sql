-- Whole content documents (rules, abilities) that the app and the MCP server read. They are loaded from a private
-- source with a direct SQL deploy; signed-in players can read them and no client can write them.
create table if not exists public.content_documents (
  key text primary key,
  body jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.content_documents enable row level security;
create policy content_documents_read on public.content_documents for select to authenticated using (true);
