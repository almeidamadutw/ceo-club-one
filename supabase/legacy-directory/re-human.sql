begin;

create schema if not exists hub_legacy_directory;
revoke all on schema hub_legacy_directory from public, anon, authenticated, service_role;
create table if not exists hub_legacy_directory.credentials (
  app text primary key,
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$')
);
alter table hub_legacy_directory.credentials enable row level security;
revoke all on table hub_legacy_directory.credentials from public, anon, authenticated, service_role;

create or replace function public.hub_search_legacy_profiles(
  p_app text, p_unit text, p_search text, p_token text
) returns table(subject uuid, name text, role text, units text[])
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if p_app is distinct from 're-human'
    or p_token is null or octet_length(p_token) <> 43 or p_token !~ '^[A-Za-z0-9_-]{43}$'
    or not exists (
      select 1 from hub_legacy_directory.credentials c
      where c.app = 're-human'
        and c.token_hash = encode(sha256(convert_to(p_token,'UTF8')), 'hex')
    )
  then raise exception using errcode='42501', message='Consulta não autorizada.'; end if;

  if p_unit is null or char_length(p_unit) not between 1 and 100
    or p_search is null or char_length(trim(p_search)) not between 2 and 80
  then raise exception using errcode='22023', message='Informe a unidade e o nome para buscar.'; end if;

  return query
    select p.id, p.full_name::text, p.role::text, scope.units
    from public.profiles p cross join lateral (
      select array_agg(distinct allowed.unit_id order by allowed.unit_id) as units
      from (
        select p.unit_id::text as unit_id
        union all
        select m.unit_id::text from app_private.rh_unit_memberships m
        where p.role='rh' and m.profile_id=p.id
      ) allowed
    ) scope
    where p.active and p.role in ('rh','colaborador') and p_unit=any(scope.units)
      and strpos(lower(p.full_name), lower(trim(p_search)))>0
    order by lower(p.full_name), p.id limit 35;
end;
$$;
revoke all on function public.hub_search_legacy_profiles(text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.hub_search_legacy_profiles(text,text,text,text) to anon, service_role;
notify pgrst, 'reload schema';
commit;
