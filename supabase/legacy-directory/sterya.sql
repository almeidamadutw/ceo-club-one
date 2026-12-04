-- Service credential hashes are provisioned separately by the operator of the Hub.
create schema if not exists hub_legacy_directory;
revoke all on schema hub_legacy_directory from public, anon, authenticated, service_role;
create table if not exists hub_legacy_directory.credentials (
  app text primary key,
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$')
);
revoke all on hub_legacy_directory.credentials from public, anon, authenticated, service_role;
alter table hub_legacy_directory.credentials enable row level security;

create or replace function public.hub_search_legacy_profiles(
  p_app text, p_unit text, p_search text, p_token text
)
returns table(subject uuid, name text, role text, units text[])
language plpgsql volatile security definer set search_path = '' as $function$
declare
  term text := lower(trim(p_search));
  unit_filter text := regexp_replace(lower(trim(p_unit)), '[ -]+', '_', 'g');
begin
  -- Keep credential validation outside the profile query so the planner can never reorder it.
  if p_app is distinct from 'sterya' or p_token is null
      or octet_length(p_token) <> 43 or p_token !~ '^[A-Za-z0-9_-]{43}$'
  then raise exception using errcode = 'PT403', message = 'Consulta não autorizada.'; end if;
  if not exists (
    select 1 from hub_legacy_directory.credentials c
    where c.app = p_app
      and c.token_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8')), 'hex')
  ) then raise exception using errcode = 'PT403', message = 'Consulta não autorizada.'; end if;

  if term is null or length(term) not between 2 and 80 or unit_filter is null or length(unit_filter) not between 1 and 100
  then return; end if;
  if unit_filter='salto_de_pirapora' then unit_filter := 'salto'; end if;
  return query
  select p.id, p.full_name::text, p.role::text, scope.allowed
  from public.profiles p
  cross join lateral (
    select array_agg(u.id::text order by u.name,u.id) as allowed,
      bool_or(lower(trim(p_unit))=u.id::text or unit_filter in (regexp_replace(lower(trim(u.name)), '[ -]+','_','g'),
        case when lower(trim(u.name)) in ('salto','salto de pirapora') then 'salto' else null end)) as matches
    from public.units u where u.tenant_id=p.tenant_id
  ) scope
  where p.active and scope.matches and (p.role<>'laboratorio' or exists (
    select 1 from public.laboratories l where l.id=p.laboratory_id and l.tenant_id=p.tenant_id and l.active
  ))
    and (strpos(lower(p.full_name),term)>0 or strpos(lower(coalesce(p.username,'')),term)>0)
  order by lower(p.full_name),p.id limit 35;
end;
$function$;
revoke all on function public.hub_search_legacy_profiles(text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.hub_search_legacy_profiles(text,text,text,text) to anon;
notify pgrst, 'reload schema';
