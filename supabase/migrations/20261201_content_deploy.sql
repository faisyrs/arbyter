-- Load the game content from its private repository straight into the database: the rules and abilities documents
-- and the stratagem catalog, in one transaction. The repository is read with a read-only token kept in Vault under
-- the name content_repo_token. Only the database owner and the service role can run it; players can't.
-- Usage: select public.content_deploy();            -- main branch
--        select public.content_deploy('<commit sha>'); -- a pinned version

create or replace function public.content_fetch(p_token text, p_repo text, p_path text, p_ref text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare st int; body text;
begin
  select r.status, r.content into st, body from extensions.http((
    'GET', 'https://api.github.com/repos/' || p_repo || '/contents/' || p_path || '?ref=' || p_ref,
    array[extensions.http_header('Authorization', 'Bearer ' || p_token),
          extensions.http_header('Accept', 'application/vnd.github.raw+json'),
          extensions.http_header('User-Agent', 'content-deploy')],
    null, null)::extensions.http_request) r;
  if st is distinct from 200 then raise exception 'Fetching % at % returned HTTP %', p_path, p_ref, st; end if;
  return body::jsonb;
end $$;

create or replace function public.content_deploy(p_ref text default 'main', p_repo text default 'faisyrs/gdb-data')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare tok text; rules jsonb; abil jsonb; strat jsonb; n int;
begin
  select decrypted_secret into tok from vault.decrypted_secrets where name = 'content_repo_token';
  if tok is null then raise exception 'Vault secret content_repo_token is missing: store a read-only token for the content repository'; end if;
  rules := public.content_fetch(tok, p_repo, 'content/rules.json', p_ref);
  abil  := public.content_fetch(tok, p_repo, 'content/abilities.json', p_ref);
  strat := public.content_fetch(tok, p_repo, 'content/stratagems.json', p_ref);
  if jsonb_typeof(rules) <> 'object' or jsonb_typeof(abil -> 'units') <> 'object' or jsonb_typeof(strat -> 'rows') <> 'array'
    then raise exception 'Content files are not in the expected shape'; end if;

  insert into public.content_documents(key, body) values ('rules', rules), ('abilities', abil)
    on conflict (key) do update set body = excluded.body, updated_at = now();

  delete from public.stratagems where edition = 11;
  insert into public.stratagems(edition, faction, detachment, name, cp, category, phases, turn, target_any, target_none,
                                summary, source_url, when_text, target_text, tags)
  select 11, r ->> 0, r ->> 1, r ->> 2, r ->> 3, case when r ->> 0 = 'core' then 'Core' else 'Detachment' end,
         array(select jsonb_array_elements_text(r -> 4)), r ->> 5,
         array(select jsonb_array_elements_text(r -> 6)), array(select jsonb_array_elements_text(r -> 7)),
         r ->> 11, coalesce(strat -> 'sources' ->> (r ->> 0), ''), r ->> 9, r ->> 10,
         array(select jsonb_array_elements_text(r -> 8))
  from jsonb_array_elements(strat -> 'rows') r;
  get diagnostics n = row_count;

  return jsonb_build_object('ref', p_ref, 'stratagems', n,
    'rules_keys', (select count(*) from jsonb_object_keys(rules)), 'ability_units', (select count(*) from jsonb_object_keys(abil -> 'units')));
end $$;

revoke all on function public.content_fetch(text, text, text, text) from public, anon, authenticated;
revoke all on function public.content_deploy(text, text) from public, anon, authenticated;
