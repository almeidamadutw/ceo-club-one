set local lock_timeout = '4s';

create table if not exists hub_private.companies (
  id uuid primary key default gen_random_uuid(),
  legal_name text not null check (char_length(legal_name) between 2 and 160),
  trading_name text not null default '',
  tax_id text unique,
  details jsonb not null default '{}',
  public_intake boolean not null default false,
  updated_at timestamptz not null default now()
);
create table if not exists hub_private.company_owners (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references hub_private.companies(id),
  details jsonb not null
);
create index if not exists company_owners_company_idx on hub_private.company_owners(company_id);

create table if not exists hub_private.company_branches (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references hub_private.companies(id),
  name text not null check (char_length(name) between 2 and 160),
  legacy_unit text unique check (legacy_unit in ('salto','sorocaba')),
  details jsonb not null default '{}',
  unique (company_id,id)
);
create unique index if not exists company_branches_name_idx on hub_private.company_branches(company_id,lower(name));
alter table hub_private.companies enable row level security;
alter table hub_private.company_owners enable row level security;
alter table hub_private.company_branches enable row level security;
revoke all on hub_private.companies,hub_private.company_owners,hub_private.company_branches from public,anon,authenticated,service_role;
grant select on hub_private.companies,hub_private.company_branches to service_role;

alter table hub_private.accounts
  add column if not exists company_id uuid references hub_private.companies(id),
  add column if not exists branch_ids uuid[] not null default '{}';

do $constraints$
begin
  if not exists(select from pg_constraint where conrelid='hub_private.accounts'::regclass and conname='hub_account_company_branch_scope') then
    alter table hub_private.accounts add constraint hub_account_company_branch_scope check (
    (company_id is null and cardinality(branch_ids)=0) or
    (company_id is not null and cardinality(branch_ids) between 1 and 50 and array_position(branch_ids,null) is null)
    );
  end if;
end;
$constraints$;

alter table public.suporte_tickets
  add column if not exists hub_company_id uuid references hub_private.companies(id),
  add column if not exists hub_branch_id uuid,
  add column if not exists hub_company_name text,
  add column if not exists hub_branch_name text;

do $constraints$
begin
  if not exists(select from pg_constraint where conrelid='public.suporte_tickets'::regclass and conname='hub_ticket_company_branch_membership') then
    alter table public.suporte_tickets add constraint hub_ticket_company_branch_membership
      foreign key (hub_company_id,hub_branch_id) references hub_private.company_branches(company_id,id);
  end if;
  if not exists(select from pg_constraint where conrelid='public.suporte_tickets'::regclass and conname='hub_ticket_company_scope') then
    alter table public.suporte_tickets add constraint hub_ticket_company_scope check (
    (hub_company_id is null and hub_branch_id is null and hub_company_name is null and hub_branch_name is null) or
    (hub_company_id is not null and hub_company_name is not null
      and (hub_branch_id is null) = (hub_branch_name is null))
    );
  end if;
end;
$constraints$;

-- Stable product IDs for the existing directory. They are separate from native application IDs.
insert into hub_private.companies(id,legal_name,trading_name,public_intake)
values ('f66543ea-8f46-4a91-a2dc-f85df7b24f94','Casal Odonto','Casal Odonto',true)
on conflict (id) do nothing;
insert into hub_private.company_branches(id,company_id,name,legacy_unit,details)
values ('0c98d409-8a31-4730-b63c-f7f6b5f8f671','f66543ea-8f46-4a91-a2dc-f85df7b24f94','Salto de Pirapora','salto',
        '{"address":{"city":"Salto de Pirapora","state":"SP"}}'),
       ('76afafcd-c9aa-43ae-a9ca-de42e16d345c','f66543ea-8f46-4a91-a2dc-f85df7b24f94','Sorocaba','sorocaba',
        '{"address":{"city":"Sorocaba","state":"SP"}}')
on conflict (id) do nothing;

-- Different native identifiers for the two verified branches. A directory entry alone never licenses an app.
create table if not exists hub_private.company_branch_app_units (
  branch_id uuid not null references hub_private.company_branches(id),
  app text not null check (app in ('lyvra','sterya')),
  unit_alias text not null,
  primary key (branch_id,app,unit_alias),
  unique(app,unit_alias)
);
alter table hub_private.company_branch_app_units enable row level security;
revoke all on hub_private.company_branch_app_units from public,anon,authenticated,service_role;
insert into hub_private.company_branch_app_units(branch_id,app,unit_alias) values
  ('0c98d409-8a31-4730-b63c-f7f6b5f8f671','lyvra','2'),
  ('76afafcd-c9aa-43ae-a9ca-de42e16d345c','lyvra','1'),
  ('0c98d409-8a31-4730-b63c-f7f6b5f8f671','sterya','17f3d9c4-becc-48ed-92b8-6f91b9002d6a'),
  ('76afafcd-c9aa-43ae-a9ca-de42e16d345c','sterya','bb48813a-8121-4b38-bcf8-e027a5e4985c')
on conflict do nothing;

create or replace function public.hub_company_directory(p_session_hash text,p_company_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with actor as (
    select a.company_id, (hub_private.profile(a.id)->>'isSupport')::boolean as support
    from hub_private.accounts a join hub_private.sessions s on s.account_id=a.id
    where s.token_hash=p_session_hash and s.expires_at>now() and a.enabled and a.password_hash is not null
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',c.id,'name',coalesce(nullif(c.trading_name,''),c.legal_name),'units',coalesce((
      select jsonb_agg(jsonb_build_object('id',b.id,'name',b.name,'legacyUnit',b.legacy_unit)
        || case when exists(select from actor where support) then jsonb_build_object('appUnits',coalesce((
          select jsonb_object_agg(names.app,names.ids) from (
            select map.app,jsonb_agg(map.unit_alias order by map.unit_alias) as ids
            from hub_private.company_branch_app_units map where map.branch_id=b.id group by map.app
          ) names
        ),'{}'::jsonb)) else '{}'::jsonb end order by lower(b.name),b.id)
      from hub_private.company_branches b where b.company_id=c.id
    ),'[]'::jsonb)
  ) || case when c.id='f66543ea-8f46-4a91-a2dc-f85df7b24f94' and exists(select from actor where support)
    then jsonb_build_object('appTenants',jsonb_build_object('sterya','7720cc57-97b3-4a02-b2c6-7f4eb00af305'))
    else '{}'::jsonb end
    order by lower(coalesce(nullif(c.trading_name,''),c.legal_name)),c.id),'[]'::jsonb)
  from hub_private.companies c
  where (p_company_id is null or p_company_id=c.id)
    and (c.public_intake or p_company_id=c.id or exists(select from actor where support or actor.company_id=c.id));
$$;

create or replace function hub_private.company_text(record jsonb,label text,max_length int,min_length int default 0)
returns text language plpgsql immutable security invoker set search_path = '' as $$
declare
  value text := btrim(coalesce(record->>label,''));
begin
  if jsonb_typeof(record) is distinct from 'object' or
    (record ? label and record->label is distinct from 'null'::jsonb and jsonb_typeof(record->label) is distinct from 'string')
    or char_length(value) not between min_length and max_length
  then raise exception using errcode='PT400',message='Confira os dados da empresa, dos proprietários e das unidades.'; end if;
  return value;
end;
$$;

create or replace function hub_private.company_tax(record jsonb,length_required int)
returns text language plpgsql immutable security invoker set search_path = '' as $$
declare
  value text := hub_private.company_text(record,'taxId',30);
  clean text := upper(regexp_replace(value,'[ .\/\-]','','g'));
begin
  if value='' then return null; end if;
  if (length_required=11 and clean !~ '^[0-9]{11}$')
    or (length_required=14 and clean !~ '^[A-Z0-9]{12}[0-9]{2}$')
    or (length_required=0 and clean !~ '^([0-9]{11}|[A-Z0-9]{12}[0-9]{2})$')
  then raise exception using errcode='PT400',message='Confira o CPF ou CNPJ informado.'; end if;
  return clean;
end;
$$;

create or replace function hub_private.company_contact(record jsonb)
returns jsonb language plpgsql immutable security invoker set search_path = '' as $$
declare
  email text := lower(hub_private.company_text(record,'email',254));
  phone text := hub_private.company_text(record,'phone',32);
begin
  if email<>'' and email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  then raise exception using errcode='PT400',message='Confira o e-mail de contato.'; end if;
  return jsonb_build_object('email',email,'phone',phone);
end;
$$;

create or replace function hub_private.company_location(record jsonb, required boolean)
returns jsonb language plpgsql immutable security invoker set search_path = '' as $$
declare
  address jsonb := coalesce(nullif(record->'address','null'::jsonb),'{}'::jsonb);
  postal_code text := regexp_replace(hub_private.company_text(address,'postalCode',12),'[ .\-]','','g');
  state text := upper(hub_private.company_text(address,'state',2,case when required then 2 else 0 end));
begin
  if (postal_code<>'' and postal_code !~ '^[0-9]{8}$') or (state<>'' and state not in
    ('AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'))
  then raise exception using errcode='PT400',message='Confira o CEP e o estado do endereço.'; end if;
  return jsonb_build_object(
    'address',jsonb_build_object(
      'postalCode',postal_code,'state',state,
      'street',hub_private.company_text(address,'street',160),
      'number',hub_private.company_text(address,'number',25),
      'complement',hub_private.company_text(address,'complement',100),
      'district',hub_private.company_text(address,'district',100),
      'city',hub_private.company_text(address,'city',120,case when required then 2 else 0 end)
    ),
    'website',hub_private.company_text(record,'website',254),
    'stateRegistration',hub_private.company_text(record,'stateRegistration',40),
    'municipalRegistration',hub_private.company_text(record,'municipalRegistration',40)
  );
end;
$$;

create or replace function hub_private.company_person(record jsonb)
returns jsonb language sql immutable security invoker set search_path = '' as $$
  select hub_private.company_contact(record) || jsonb_build_object(
    'name',hub_private.company_text(record,'name',120,2),
    'taxId',hub_private.company_tax(record,11)
  );
$$;

create or replace function hub_private.company_admin_record(company uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select c.details || jsonb_build_object(
    'id',c.id,'legalName',c.legal_name,'tradingName',c.trading_name,'taxId',c.tax_id,
    'owners',coalesce((select jsonb_agg(o.details || jsonb_build_object('id',o.id) order by lower(o.details->>'name'),o.id)
      from hub_private.company_owners o where o.company_id=c.id),'[]'::jsonb),
    'units',coalesce((select jsonb_agg(b.details || jsonb_build_object('id',b.id,'name',b.name) order by lower(b.name),b.id)
      from hub_private.company_branches b where b.company_id=c.id),'[]'::jsonb)
  )
  from hub_private.companies c where c.id=company;
$$;

create or replace function public.hub_company_admin(p_session_hash text,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := hub_private.current_account(p_session_hash);
  company uuid;
  company_name text;
  chosen_trading_name text;
  chosen_tax_id text;
  item jsonb;
  item_id uuid;
  item_data jsonb;
  owner_ids uuid[] := '{}';
  branch_ids uuid[] := '{}';
begin
  if (hub_private.profile(actor)->>'isSupport')::boolean is distinct from true
  then raise exception using errcode='PT403',message='Somente o suporte pode administrar as empresas.'; end if;
  if p_action='list' then
    return (select coalesce(jsonb_agg(hub_private.company_admin_record(c.id) order by lower(coalesce(nullif(c.trading_name,''),c.legal_name)),c.id),'[]'::jsonb)
      from hub_private.companies c);
  end if;

  if p_action is null or p_action not in ('create','update')
    or jsonb_typeof(p_input) is distinct from 'object' or length(p_input::text)>45000
    or jsonb_typeof(p_input->'owners') is distinct from 'array'
    or jsonb_typeof(p_input->'units') is distinct from 'array'
  then raise exception using errcode='PT400',message='Confira os dados da empresa, dos proprietários e das unidades.'; end if;
  if jsonb_array_length(p_input->'owners')>30 or jsonb_array_length(p_input->'units')>50
  then raise exception using errcode='PT400',message='Informe pelo menos um proprietário e confira a quantidade de unidades.'; end if;

  company_name := hub_private.company_text(p_input,'legalName',160,2);
  chosen_trading_name := hub_private.company_text(p_input,'tradingName',160);
  chosen_tax_id := hub_private.company_tax(p_input,14);
  item_data := hub_private.company_contact(p_input) || hub_private.company_location(p_input,false);

  if p_action='create' then
    insert into hub_private.companies(legal_name,trading_name,tax_id,details)
    values (company_name,chosen_trading_name,chosen_tax_id,item_data) returning id into company;
  else
    update hub_private.companies c set legal_name=company_name,trading_name=chosen_trading_name,
      tax_id=chosen_tax_id,details=item_data,updated_at=now()
    where c.id=(p_input->>'id')::uuid returning id into company;
    if company is null then raise exception using errcode='PT404',message='Empresa não encontrada.'; end if;
  end if;

  if jsonb_array_length(p_input->'owners')=0 and not (p_action='update' and exists(
    select from hub_private.companies c where c.id=company and c.public_intake
  ) and not exists(select from hub_private.company_owners o where o.company_id=company))
  then raise exception using errcode='PT400',message='Informe pelo menos um proprietário.'; end if;

  for item in select value from jsonb_array_elements(p_input->'owners') loop
    item_id := nullif(item->>'id','')::uuid;
    item_data := hub_private.company_contact(item) || jsonb_build_object(
      'name',hub_private.company_text(item,'name',120,2),
      'role',hub_private.company_text(item,'role',80),
      'taxId',hub_private.company_tax(item,0)
    );
    if item_id is null then
      insert into hub_private.company_owners(company_id,details) values(company,item_data) returning id into item_id;
    else
      update hub_private.company_owners set details=item_data where id=item_id and company_id=company;
      if not found then raise exception using errcode='PT400',message='O proprietário informado pertence a outra empresa.'; end if;
    end if;
    if item_id=any(owner_ids) then raise exception using errcode='PT400',message='Confira os proprietários repetidos.'; end if;
    owner_ids := array_append(owner_ids,item_id);
  end loop;
  if exists(select from hub_private.company_owners o where o.company_id=company and not o.id=any(owner_ids))
  then raise exception using errcode='PT400',message='Inclua também os proprietários já cadastrados antes de salvar.'; end if;

  for item in select value from jsonb_array_elements(p_input->'units') loop
    item_id := nullif(item->>'id','')::uuid;
    item_data := hub_private.company_contact(item) || hub_private.company_location(item,true) ||
      jsonb_build_object('taxId',hub_private.company_tax(item,14));
    if exists (
      select from hub_private.company_branches b where b.id=item_id and b.company_id=company and b.legacy_unit is not null
        and coalesce(b.details->'manager'->>'name','')=''
        and coalesce(item->'manager'->>'name','')='' and coalesce(item->'manager'->>'taxId','')=''
        and coalesce(item->'manager'->>'email','')='' and coalesce(item->'manager'->>'phone','')=''
    ) then
      item_data := item_data || jsonb_build_object('manager',jsonb_build_object('name',''));
    else
      item_data := item_data || jsonb_build_object('manager',hub_private.company_person(item->'manager'));
    end if;
    if item_id is null then
      insert into hub_private.company_branches(company_id,name,details)
      values(company,hub_private.company_text(item,'name',160,2),item_data) returning id into item_id;
    else
      update hub_private.company_branches set name=hub_private.company_text(item,'name',160,2),details=item_data where id=item_id and company_id=company;
      if not found then raise exception using errcode='PT400',message='A unidade informada pertence a outra empresa.'; end if;
    end if;
    if item_id=any(branch_ids) then raise exception using errcode='PT400',message='Confira as unidades repetidas.'; end if;
    branch_ids := array_append(branch_ids,item_id);
  end loop;
  if exists(select from hub_private.company_branches b where b.company_id=company and not b.id=any(branch_ids))
  then raise exception using errcode='PT400',message='Inclua também as unidades já cadastradas antes de salvar.'; end if;

  return hub_private.company_admin_record(company);
exception
  when invalid_text_representation then raise exception using errcode='PT400',message='Confira os identificadores da empresa, dos proprietários e das unidades.';
  when unique_violation then raise exception using errcode='PT409',message='Já existe uma empresa com este CNPJ ou uma unidade com este nome.';
end;
$$;

create or replace function public.hub_create_company_ticket(
  p_actor_id uuid,p_sistema text,p_company_id uuid,p_branch_id uuid,p_categoria text,
  p_assunto text,p_mensagem text,p_nome text,p_email text,p_rate_bucket text,p_idempotencia uuid,p_login_alvo text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  target text := nullif(lower(btrim(p_login_alvo)),'');
  company_name text;
  branch_name text;
  legacy_unit text := 'outra';
  access boolean := p_categoria in ('acesso','ativacao_acesso','desativacao_acesso','alteracao_senha','codigo','troca_perfil');
  created_id uuid;
  stored public.suporte_tickets%rowtype;
begin
  if p_idempotencia is null then
    raise exception using errcode='PT400',message='Não foi possível identificar este envio.';
  end if;
  if access and (p_sistema is distinct from 'cc-one' or target is null or target !~ '^[a-z0-9][a-z0-9._-]{0,47}@ceoclubhub$')
  then raise exception using errcode='PT400',message='Informe o usuário de acesso do CEO Club Hub.'; end if;
  select coalesce(nullif(c.trading_name,''),c.legal_name) into company_name
  from hub_private.companies c where c.id=p_company_id;
  if company_name is null then raise exception using errcode='PT400',message='Selecione uma empresa cadastrada.'; end if;

  if p_branch_id is not null then
    select b.name,coalesce(b.legacy_unit,'outra') into branch_name,legacy_unit
    from hub_private.company_branches b where b.id=p_branch_id and b.company_id=p_company_id;
    if branch_name is null then raise exception using errcode='PT400',message='Selecione uma unidade desta empresa.'; end if;
  elsif access and not exists(select from hub_private.company_branches where company_id=p_company_id) then
    raise exception using errcode='PT400',message='A empresa precisa ter uma unidade cadastrada para pedir acesso.';
  end if;

  -- Serialize the stamp with both this RPC and the legacy Central creation RPC.
  perform pg_advisory_xact_lock(hashtextextended('central-suporte:' || p_idempotencia::text,0));
  select * into stored from public.suporte_tickets where central_idempotencia=p_idempotencia;
  if found and (stored.hub_company_id is distinct from p_company_id
     or stored.hub_branch_id is distinct from p_branch_id
     or stored.hub_login_alvo is distinct from (case when access then target end))
  then raise exception using errcode='PT409',message='Este envio já foi utilizado para outra empresa, unidade ou usuário.'; end if;

  created_id := public.central_suporte_create(p_actor_id,p_sistema,legacy_unit,p_categoria,
    p_assunto,p_mensagem,p_nome,p_email,p_rate_bucket,p_idempotencia,null);
  update public.suporte_tickets set hub_company_id=p_company_id,hub_branch_id=p_branch_id,
    hub_company_name=company_name,hub_branch_name=branch_name,hub_login_alvo=case when access then target end
  where id=created_id and hub_company_id is null;
  return created_id;
end;
$$;

create or replace function hub_private.account_company_branches(company uuid, selection jsonb)
returns uuid[] language plpgsql stable security invoker set search_path = '' as $$
declare
  picked uuid[];
begin
  if jsonb_typeof(selection) is distinct from 'array' or jsonb_array_length(selection) not between 1 and 50
  then raise exception using errcode='PT400',message='Selecione as unidades da empresa para este acesso.'; end if;
  select array_agg(distinct id::uuid order by id::uuid) into picked from jsonb_array_elements_text(selection) unit(id);
  if company is null or array_position(picked,null) is not null or exists(
    select from unnest(picked) as selected(id)
    where not exists(select from hub_private.company_branches b where b.company_id=company and b.id=selected.id)
  ) then raise exception using errcode='PT400',message='Todas as unidades precisam pertencer à empresa selecionada.'; end if;
  return picked;
exception
  when invalid_text_representation then raise exception using errcode='PT400',message='Confira os identificadores das unidades.';
end;
$$;

revoke all on function public.hub_company_directory(text,uuid),public.hub_company_admin(text,text,jsonb),
  public.hub_create_company_ticket(uuid,text,uuid,uuid,text,text,text,text,text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.hub_company_directory(text,uuid),public.hub_company_admin(text,text,jsonb),
  public.hub_create_company_ticket(uuid,text,uuid,uuid,text,text,text,text,text,text,uuid,text) to service_role;
revoke all on function hub_private.company_text(jsonb,text,int,int),hub_private.company_tax(jsonb,int),
  hub_private.company_contact(jsonb),hub_private.company_location(jsonb,boolean),hub_private.company_person(jsonb),
  hub_private.company_admin_record(uuid),hub_private.account_company_branches(uuid,jsonb) from public,anon,authenticated;
grant execute on function hub_private.account_company_branches(uuid,jsonb) to service_role;

create or replace function hub_private.company_grants_cover(
  company uuid, branches uuid[], selection jsonb, whole_scope boolean, allow_global_central boolean default false
) returns boolean language sql stable security invoker set search_path = '' as $$
  select not exists (
    select from jsonb_array_elements(coalesce(selection,'[]'::jsonb)) grant_row(g)
    where case
      when g->>'app'='central' and g->>'role'='requester' then false
      when g->>'app'='central' then not (allow_global_central and whole_scope)
      when g->>'app'='mentoria' then not (whole_scope and company='f66543ea-8f46-4a91-a2dc-f85df7b24f94'
        and exists(select from hub_private.company_branches b where b.company_id=company and b.id=any(branches) and b.legacy_unit is not null)
        and g->'units'='["mentoria"]'::jsonb)
      else jsonb_array_length(g->'units')=0 or
        (g->>'app'='sterya' and g->'provision'->>'kind'='new'
          and g->'provision'->>'tenantId' is distinct from '7720cc57-97b3-4a02-b2c6-7f4eb00af305')
        or exists (
          select from jsonb_array_elements_text(g->'units') as grant_unit(label)
          where not exists (
            select from hub_private.company_branches b where b.company_id=company and b.id=any(branches)
              and (case when g->>'app' in ('avera','nezva','lyvra','re-human')
                then b.legacy_unit=hub_private.ticket_unit(g->>'app',grant_unit.label) else false end
                or exists(select from hub_private.company_branch_app_units map
                  where map.branch_id=b.id and map.app=g->>'app' and map.unit_alias=lower(grant_unit.label)))
          )
        )
    end
  );
$$;
revoke all on function hub_private.company_grants_cover(uuid,uuid[],jsonb,boolean,boolean) from public,anon,authenticated,service_role;

notify pgrst, 'reload schema';
