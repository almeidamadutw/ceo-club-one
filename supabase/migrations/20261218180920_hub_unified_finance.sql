-- One operational role for new finance staff. Preserve already issued grants.
set local lock_timeout = '4s';
CREATE OR REPLACE FUNCTION hub_private.validate_provision(app text, role_name text, units text[], extras jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_typeof(extras)='object' and extras->>'kind'='new' and cardinality(units)>0 and
    case app
      when 'central' then role_name='requester' and extras - 'kind' = '{}'::jsonb
      when 'mentoria' then role_name in ('mentor','mentorado','financeiro') and 'mentoria'=any(units) and extras - 'kind'='{}'::jsonb
      when 're-human' then role_name in ('rh','colaborador') and units <@ array['salto','sorocaba']
        and (role_name <> 'colaborador' or cardinality(units)=1) and extras - 'kind'='{}'::jsonb
      when 'avera' then role_name in ('member','leader','support') and (role_name <> 'member' or cardinality(units)=1) and extras - 'kind'='{}'::jsonb
      when 'nezva' then role_name in ('operator','admin') and extras - 'kind'='{}'::jsonb
      when 'lyvra' then case when role_name='membro' then
        extras->>'area' in ('financeiro','invoices','collections','reminders') and extras - array['kind','area']='{}'::jsonb
        else role_name in ('gestora','ceo','suporte') and extras - 'kind'='{}'::jsonb end
      when 'sterya' then extras->>'tenantId' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' and
        case when role_name='laboratorio' then extras->>'laboratoryId' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' and
          extras - array['kind','tenantId','laboratoryId']='{}'::jsonb
        else role_name in ('gestor','suporte','equipe') and extras - array['kind','tenantId']='{}'::jsonb end
      else false end, false)
$function$;
