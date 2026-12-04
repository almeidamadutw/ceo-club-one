set local lock_timeout = '4s';

create table if not exists hub_private.integration_connections (
  system text primary key check (system in ('avera','nezva','lyvra','sterya','re-human','mentoria','central','avera-support')),
  endpoint text not null check (length(endpoint) <= 500 and endpoint like 'https://%'),
  secret_id uuid not null references vault.secrets(id)
);
alter table hub_private.integration_connections enable row level security;
revoke all on hub_private.integration_connections from public, anon, authenticated, service_role;

create or replace function public.hub_integration_config(p_session_hash text, p_system text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if (hub_private.profile(hub_private.current_account(p_session_hash))->>'isSupport')::boolean is distinct from true then
    raise exception using errcode = 'PT403', message = 'Somente o suporte pode administrar as integrações.';
  end if;
  return (
    select jsonb_build_object('url', connection.endpoint, 'secret', secret.decrypted_secret)
    from hub_private.integration_connections connection
    join vault.decrypted_secrets secret on secret.id = connection.secret_id
    where connection.system = p_system or (p_system = 'nezva' and connection.system = 'avera')
    order by (connection.system = p_system) desc
    limit 1
  );
end;
$$;

create or replace function public.hub_verify_integration_secret(p_system text, p_digest text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_system in ('central','mentoria')
    and p_digest ~ '^[a-f0-9]{64}$'
    and exists (
      select 1 from hub_private.integration_connections connection
      join vault.decrypted_secrets secret on secret.id = connection.secret_id
      where connection.system = p_system
        and encode(sha256(convert_to(secret.decrypted_secret,'UTF8')),'hex') = p_digest
    );
$$;

revoke all on function public.hub_integration_config(text,text) from public, anon, authenticated;
revoke all on function public.hub_verify_integration_secret(text,text) from public, anon, authenticated;
grant execute on function public.hub_integration_config(text,text) to service_role;
grant execute on function public.hub_verify_integration_secret(text,text) to service_role;

notify pgrst, 'reload schema';
