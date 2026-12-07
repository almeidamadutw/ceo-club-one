set local lock_timeout = '4s';

create or replace function public.hub_verify_rh_identity(
  p_subject uuid, p_hub_username text, p_token text
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  native_email text;
begin
  if p_token is null or octet_length(p_token) <> 43 or p_token !~ '^[A-Za-z0-9_-]{43}$'
    or not exists (
      select 1 from hub_legacy_directory.credentials c
      where c.app = 're-human'
        and c.token_hash = encode(sha256(convert_to(p_token,'UTF8')), 'hex')
    )
  then raise exception using errcode='42501', message='Consulta não autorizada.'; end if;

  -- Use the same internal alias grammar as the native RE-HUMAN login.
  if p_subject is null or p_hub_username is null or octet_length(p_hub_username) > 75
    or p_hub_username collate pg_catalog."C" !~ '^[a-z]+([.][a-z]+)?@ceoclubhub$'
  then raise exception using errcode='22023', message='Identidade do Hub inválida.'; end if;
  native_email := p_hub_username || '.invalid';

  return (
    select jsonb_build_object('subject', p.id, 'units', array(
      select authorized.unit_id from (
        select p.unit_id
        union
        select m.unit_id from app_private.rh_unit_memberships m where m.profile_id = p.id
      ) authorized
      order by authorized.unit_id
    ))
    from public.profiles p
    join auth.users u on u.id = p.id
    where p.id = p_subject and p.active and p.role = 'rh'
      and lower(u.email) = native_email and u.email_confirmed_at is not null
      and not coalesce(u.is_sso_user, false) and not coalesce(u.is_anonymous, false)
      and u.deleted_at is null and coalesce(u.banned_until <= now(), true)
      and not exists (select 1 from auth.users other where other.id <> u.id and lower(other.email) = native_email)
  );
end;
$$;

revoke all on function public.hub_verify_rh_identity(uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function public.hub_verify_rh_identity(uuid,text,text) to anon, service_role;
notify pgrst, 'reload schema';
