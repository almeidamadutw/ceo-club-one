set local lock_timeout = '4s';

-- One native identity per person per authentication backend, independent of which apps are enabled.
create or replace function hub_private.native_backend(app text)
returns text language sql immutable strict security invoker set search_path = '' as $$
  select case when app in ('avera','nezva') then 'avera'
    when app in ('mentoria','central') then 'mentoria' else app end
$$;
create table if not exists hub_private.native_identities (
  account_id uuid not null references hub_private.accounts(id) on delete cascade,
  backend text not null check (backend in ('avera','mentoria','re-human','lyvra','sterya')),
  subject uuid not null,
  reserved_by_hub boolean not null,
  primary key (account_id,backend),
  unique (backend,subject)
);
alter table hub_private.native_identities enable row level security;
revoke all on hub_private.native_identities from public, anon, authenticated;
grant select, insert on hub_private.native_identities to service_role;

alter table hub_private.grants add column if not exists provision jsonb
  check (provision is null or (jsonb_typeof(provision)='object' and provision->>'kind'='new'));
-- Abort on any ambiguous legacy association instead of selecting or overwriting a person's identity.
do $check_existing$
begin
  if exists (
    select from hub_private.grants group by account_id,hub_private.native_backend(app) having count(distinct subject)>1
  ) or exists (
    select from hub_private.grants group by subject,hub_private.native_backend(app) having count(distinct account_id)>1
  ) then raise exception 'Confira os vínculos existentes dos aplicativos que compartilham autenticação.'; end if;
end
$check_existing$;
insert into hub_private.native_identities(account_id,backend,subject,reserved_by_hub)
  select distinct account_id,hub_private.native_backend(app),subject,false from hub_private.grants
  on conflict (account_id,backend) do nothing;

-- Defense at the persistence boundary too: do not forward arbitrary metadata or roles to a native app.
create or replace function hub_private.validate_provision(app text, role_name text, units text[], extras jsonb)
returns boolean language sql immutable security invoker set search_path = '' as $$
  select coalesce(jsonb_typeof(extras)='object' and extras->>'kind'='new' and cardinality(units)>0 and
    case app
      when 'central' then role_name='requester' and extras - 'kind' = '{}'::jsonb
      when 'mentoria' then role_name in ('mentor','mentorado','financeiro') and 'mentoria'=any(units) and extras - 'kind'='{}'::jsonb
      when 're-human' then role_name in ('rh','colaborador') and units <@ array['salto','sorocaba']
        and (role_name <> 'colaborador' or cardinality(units)=1) and extras - 'kind'='{}'::jsonb
      when 'avera' then role_name in ('member','leader','support') and (role_name <> 'member' or cardinality(units)=1) and extras - 'kind'='{}'::jsonb
      when 'nezva' then role_name in ('operator','admin') and extras - 'kind'='{}'::jsonb
      when 'lyvra' then case when role_name='membro' then
        extras->>'area' in ('invoices','collections','reminders') and extras - array['kind','area']='{}'::jsonb
        else role_name in ('gestora','ceo','suporte') and extras - 'kind'='{}'::jsonb end
      when 'sterya' then extras->>'tenantId' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' and
        case when role_name='laboratorio' then extras->>'laboratoryId' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' and
          extras - array['kind','tenantId','laboratoryId']='{}'::jsonb
        else role_name in ('gestor','suporte','equipe') and extras - array['kind','tenantId']='{}'::jsonb end
      else false end, false)
$$;

-- Also registers manually linked bootstrap/legacy grants. A new record must have a matching Hub reservation.
create or replace function hub_private.check_native_identity()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  identity_row hub_private.native_identities%rowtype;
  provider text := hub_private.native_backend(new.app);
begin
  if new.provision is not null and not hub_private.validate_provision(new.app,new.role,new.units,new.provision) then
    raise exception using errcode='PT400',message='Dados de criação inválidos para este aplicativo.';
  end if;
  if new.provision is null then
    insert into hub_private.native_identities(account_id, backend, subject, reserved_by_hub)
      values (new.account_id, provider, new.subject, false) on conflict (account_id,backend) do nothing;
  end if;
  select * into identity_row from hub_private.native_identities where account_id=new.account_id and backend=provider;
  if not found or identity_row.subject <> new.subject or (new.provision is not null and not identity_row.reserved_by_hub) then
    raise exception using errcode='PT409',message='O perfil informado não corresponde à identidade vinculada ao Hub.';
  end if;
  return new;
end
$$;
create or replace trigger hub_grants_native_identity
  before insert or update on hub_private.grants for each row execute function hub_private.check_native_identity();

create or replace function hub_private.replace_grants(account uuid, selection jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  item jsonb;
  provider text;
  requested_subject uuid;
  identity_row hub_private.native_identities%rowtype;
  extras jsonb;
begin
  -- Serialize the whole change, also for support calls running at the same time.
  perform 1 from hub_private.accounts where id=account for update;
  delete from hub_private.grants where account_id = account;
  -- Register explicit existing links first, regardless of the order delivered by the UI.
  for item in select value from jsonb_array_elements(selection) order by (value->'provision'->>'kind'='new') nulls first loop
    provider := hub_private.native_backend(item->>'app');
    extras := nullif(item->'provision','null'::jsonb);
    requested_subject := (item->>'subject')::uuid;
    if (extras is null) = (requested_subject is null)
      or (extras is not null and not hub_private.validate_provision(item->>'app',item->>'role',
            array(select jsonb_array_elements_text(item->'units')),extras)) then
      raise exception using errcode='PT400',message='Escolha cadastrar um perfil ou vincular um perfil existente.';
    end if;
    insert into hub_private.native_identities(account_id,backend,subject,reserved_by_hub)
      values (account,provider,coalesce(requested_subject,gen_random_uuid()),extras is not null)
      on conflict (account_id,backend) do nothing;
    select * into strict identity_row from hub_private.native_identities
      where account_id=account and backend=provider;
    if requested_subject is not null and requested_subject <> identity_row.subject then
      raise exception using errcode='PT409',message='Este login já está vinculado a outro perfil deste sistema.';
    end if;
    -- A verified legacy identity is link-only. Never adopt or replace its native profile through JIT.
    if not identity_row.reserved_by_hub then extras := null; end if;
    insert into hub_private.grants(account_id,app,subject,role,units,provision)
      values(account,item->>'app',identity_row.subject,item->>'role',
        array(select jsonb_array_elements_text(item->'units')), extras);
  end loop;
end
$$;

create or replace function hub_private.profile(account uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('id', a.id, 'username', a.username, 'displayName', a.display_name,
    'sector', a.sector, 'isSupport', a.is_support and a.sector = 'Suporte' and exists (
      select 1 from hub_private.grants cg where cg.account_id = a.id and cg.app = 'central' and cg.role = 'support'
      and cg.units @> array['salto','sorocaba','mentoria','outra'] and public.central_suporte_role(cg.subject) = 'support'
    ), 'enabled', a.enabled, 'activated', a.password_hash is not null,
    'grants', coalesce((select jsonb_agg(jsonb_build_object('app', g.app, 'subject', g.subject, 'role', g.role,
      'units', g.units, 'provision', g.provision) order by g.app)
      from hub_private.grants g where g.account_id = a.id and hub_private.sector_allows(a.sector,g.app)), '[]'::jsonb))
  from hub_private.accounts a where a.id = account
$$;

create or replace function hub_private.app_identity(app_id text, app_token text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare result jsonb;
begin
  select jsonb_build_object('user', hub_private.profile(a.id) - array['grants','enabled','activated'],
    'grant', jsonb_build_object('app',g.app,'subject',g.subject,'role',g.role,'units',g.units,'provision',
      case when g.app='central' and g.provision is not null and g.role='requester' and m.role is not null
        then g.provision || jsonb_build_object('mentoriaRole',m.role) else g.provision end),
    'expiresAt',s.expires_at)
    into result from hub_private.app_sessions aps
      join hub_private.sessions s on s.token_hash = aps.session_hash
      join hub_private.accounts a on a.id = s.account_id
      join hub_private.grants g on g.account_id = a.id and g.app = aps.app and g.subject = aps.subject and hub_private.sector_allows(a.sector,g.app)
      left join hub_private.grants m on g.app='central' and m.account_id=a.id and m.app='mentoria' and m.subject=g.subject
        and m.role in ('mentor','mentorado','financeiro') and 'mentoria'=any(m.units) and hub_private.sector_allows(a.sector,m.app)
    where aps.app = app_id and aps.token_hash = app_token and a.enabled and s.expires_at > now();
  if result is null then raise exception using errcode = 'PT401', message = 'A sessão do aplicativo foi encerrada.'; end if;
  return result;
end
$$;

revoke all on function hub_private.native_backend(text), hub_private.validate_provision(text,text,text[],jsonb), hub_private.check_native_identity() from public,anon,authenticated;
grant execute on function hub_private.native_backend(text), hub_private.validate_provision(text,text,text[],jsonb), hub_private.check_native_identity() to service_role;
