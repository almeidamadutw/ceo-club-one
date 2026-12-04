set local lock_timeout = '4s';

create table if not exists hub_private.legacy_directory_connections (
  app text primary key check (app in ('avera', 'nezva', 'lyvra', 'sterya', 're-human')),
  api_key text not null check (length(api_key) between 20 and 2048),
  secret_id uuid not null references vault.secrets(id)
);
alter table hub_private.legacy_directory_connections enable row level security;
revoke all on hub_private.legacy_directory_connections from public, anon, authenticated, service_role;

create or replace function public.hub_legacy_directory_config(p_session_hash text, p_app text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := hub_private.current_account(p_session_hash);
begin
  if (hub_private.profile(actor)->>'isSupport')::boolean is distinct from true then
    raise exception using errcode='PT403', message='Somente o suporte pode consultar o diretório.';
  end if;
  if p_app is null then
    return coalesce((select jsonb_agg(app order by app) from hub_private.legacy_directory_connections), '[]'::jsonb)
      || case when to_regprocedure('public.hub_find_central_legacy_profiles(text,text,text,text)') is null then '[]'::jsonb
              else '["central","mentoria"]'::jsonb end;
  end if;
  return (select jsonb_build_object('apiKey', connector.api_key, 'token', secret.decrypted_secret)
    from hub_private.legacy_directory_connections connector
    join vault.decrypted_secrets secret on secret.id=connector.secret_id
    where connector.app=p_app);
end;
$$;

revoke all on function public.hub_legacy_directory_config(text,text) from public, anon, authenticated;
grant execute on function public.hub_legacy_directory_config(text,text) to service_role;

create or replace function public.hub_find_central_legacy_profiles(
  p_session_hash text, p_app text, p_unit text, p_search text
) returns table(subject uuid, name text, role text, units text[])
language plpgsql stable security definer set search_path = ''
as $$
begin
  if (hub_private.profile(hub_private.current_account(p_session_hash))->>'isSupport')::boolean is distinct from true then
    raise exception using errcode='42501', message='Consulta restrita ao suporte.';
  end if;
  if p_app is null or p_app not in ('central','mentoria') or p_unit is distinct from 'mentoria'
    or p_search is null or char_length(trim(p_search)) not between 2 and 80
  then raise exception using errcode='22023', message='Informe um sistema, unidade e nome válidos.'; end if;

  if p_app='central' then
    return query
      select p.id, p.nome::text, native.derived_role, array['salto','sorocaba','mentoria','outra']::text[]
      from public.profiles p
      cross join lateral (select public.central_suporte_role(p.id) as derived_role) native
      where strpos(lower(p.nome), lower(trim(p_search)))>0 and native.derived_role is not null
      order by lower(p.nome),p.id limit 35;
  else
    return query
      select p.id, p.nome::text, p.role::text, array['mentoria']::text[]
      from public.profiles p
      where p.excluido_em is null and coalesce(nullif(lower(trim(p.status)),''),'ativo')='ativo'
        and p.role in ('mentor','mentorado','financeiro','suporte')
        -- The marker is introduced by the Mentoria provisioning migration.
        and not coalesce((to_jsonb(p)->>'hub_central_only')::boolean,false)
        and strpos(lower(p.nome),lower(trim(p_search)))>0
      order by lower(p.nome),p.id limit 35;
  end if;
end;
$$;
revoke all on function public.hub_find_central_legacy_profiles(text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.hub_find_central_legacy_profiles(text,text,text,text) to service_role;
notify pgrst, 'reload schema';
