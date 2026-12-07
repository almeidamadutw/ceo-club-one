set local lock_timeout = '4s';

create or replace function public.hub_nezva_dentist_target()
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('url', connection.endpoint, 'secret', secret.decrypted_secret)
  from hub_private.integration_connections connection
  join vault.decrypted_secrets secret on secret.id = connection.secret_id
  where connection.system = 'avera-support'
    and connection.endpoint = 'https://uurlfnpuorqunlbvybau.supabase.co/functions/v1/hub-support-operations';
$$;
revoke all on function public.hub_nezva_dentist_target() from public, anon, authenticated, service_role;
grant execute on function public.hub_nezva_dentist_target() to service_role;
notify pgrst, 'reload schema';
