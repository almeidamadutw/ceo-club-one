-- Restricted lookup for existing AVERA/NEZVA native profiles. Leaves Auth and business records untouched.
create schema if not exists hub_legacy_directory;
revoke all on schema hub_legacy_directory from public, anon, authenticated, service_role;

create table if not exists hub_legacy_directory.credentials (
  app text primary key,
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$')
);
alter table hub_legacy_directory.credentials enable row level security;
revoke all on table hub_legacy_directory.credentials from public, anon, authenticated, service_role;

-- VOLATILE disallows GET on PostgREST so the bearer is passed in the POST body.
-- The implementation only reads records after an independent key check for the requested app.
create or replace function public.hub_search_legacy_profiles(p_app text, p_unit text, p_search text, p_token text)
returns table(subject uuid, name text, role text, units text[])
language plpgsql volatile security definer set search_path = '' as $function$
begin
  if p_app is null or p_app not in ('avera', 'nezva') or p_token is null
      or pg_catalog.octet_length(p_token) <> 43
      or p_token !~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$' then
    raise insufficient_privilege using message = 'Directory access denied';
  end if;
  if not exists (
    select 1 from hub_legacy_directory.credentials k
    where k.app = p_app and k.token_hash = pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8')), 'hex')
  ) then
    raise insufficient_privilege using message = 'Directory access denied';
  end if;
  if p_search is null or pg_catalog.char_length(pg_catalog.btrim(p_search)) not between 2 and 80
      or p_unit is null or pg_catalog.char_length(p_unit) not between 1 and 100 then
    return;
  end if;
  return query
  with unit_roles as (
    select m.user_id,m.clinic_id,m.role from public.user_clinic_memberships m
    where p_app='avera' and m.active
    union all
    select a.user_id,a.clinic_id,a.access_role from public.nezva_access a
    where p_app='nezva' and a.active and (
      a.nezva_only or exists(select 1 from public.user_clinic_memberships m
        where m.user_id=a.user_id and m.clinic_id=a.clinic_id and m.active)
    )
  )
  select p.id,p.full_name,min(m.role),array_agg(c.slug order by c.slug)
    from unit_roles m join public.user_profiles p on p.id=m.user_id and p.active
    join public.clinics c on c.id=m.clinic_id
    where length(btrim(p_search)) between 2 and 80 and (
      strpos(lower(p.full_name),lower(btrim(p_search)))>0 or strpos(lower(p.username),lower(btrim(p_search)))>0
      or p.id::text=lower(btrim(p_search))
    )
    group by p.id,p.full_name,p.role
    having bool_or(c.id::text=lower(p_unit) or c.slug=p_unit) and count(distinct m.role)=1
      and (p_app='nezva' or p.role=min(m.role))
    order by p.full_name,p.id limit 35;
end;
$function$;
revoke all on function public.hub_search_legacy_profiles(text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.hub_search_legacy_profiles(text,text,text,text) to anon, service_role;
notify pgrst,'reload schema';
