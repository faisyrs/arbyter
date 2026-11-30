-- The custom OAuth bridge is retired: MCP clients now sign in with Supabase Auth's OAuth 2.1 server.
-- Drops the bridge's client registrations, codes and (hashed) token mappings, which held copies of user sessions.
drop function if exists public.battlefield_oauth_db(text, jsonb);
drop schema if exists battlefield_auth cascade;
