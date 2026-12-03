set local lock_timeout = '4s';

create schema if not exists hub_private;
revoke all on schema hub_private from public, anon, authenticated;
grant usage on schema hub_private to service_role;

create table if not exists hub_private.accounts (
  id uuid primary key default gen_random_uuid(),
  username text not null unique check (username ~ '^[a-z0-9][a-z0-9._-]{0,47}@ceoclubhub$'),
  display_name text not null check (length(display_name) between 1 and 120),
  sector text not null check (sector in ('RH','Financeiro','CRC / Comercial','Administrativo / Clínico',
    'Esterilização / Protético','Mentoria','Direção','Suporte')),
  enabled boolean not null default true,
  is_support boolean not null default false,
  password_hash text,
  created_at timestamptz not null default now()
);
create table if not exists hub_private.grants (
  account_id uuid not null references hub_private.accounts(id) on delete cascade,
  app text not null check (app in ('avera','nezva','lyvra','sterya','re-human','mentoria','central')),
  subject uuid not null,
  role text not null check (length(role) between 1 and 64),
  units text[] not null,
  primary key(account_id, app),
  unique(app, subject)
);
create table if not exists hub_private.codes (
  account_id uuid primary key references hub_private.accounts(id) on delete cascade,
  purpose text not null check (purpose in ('activate','reset')),
  code_hash text not null check (length(code_hash) = 64),
  expires_at timestamptz not null
);
create table if not exists hub_private.sessions (
  token_hash text primary key check (length(token_hash) = 64),
  account_id uuid not null references hub_private.accounts(id) on delete cascade,
  expires_at timestamptz not null
);
create index if not exists hub_sessions_account on hub_private.sessions(account_id);
create index if not exists hub_sessions_expiry on hub_private.sessions(expires_at);

create table if not exists hub_private.launch_codes (
  code_hash text primary key check (length(code_hash) = 64),
  session_hash text not null references hub_private.sessions(token_hash) on delete cascade,
  app text not null,
  subject uuid not null,
  challenge text not null check (length(challenge) = 43),
  expires_at timestamptz not null
);
create index if not exists hub_launches_session on hub_private.launch_codes(session_hash);
create index if not exists hub_launches_expiry on hub_private.launch_codes(expires_at);
create table if not exists hub_private.app_sessions (
  token_hash text primary key check (length(token_hash) = 64),
  session_hash text not null references hub_private.sessions(token_hash) on delete cascade,
  app text not null,
  subject uuid not null
);
create index if not exists hub_app_sessions_session on hub_private.app_sessions(session_hash);
create table if not exists hub_private.rates (
  key text primary key,
  start_at timestamptz not null,
  attempts integer not null
);
create index if not exists hub_rates_start on hub_private.rates(start_at);

alter table hub_private.accounts enable row level security;
alter table hub_private.grants enable row level security;
alter table hub_private.codes enable row level security;
alter table hub_private.sessions enable row level security;
alter table hub_private.launch_codes enable row level security;
alter table hub_private.app_sessions enable row level security;
alter table hub_private.rates enable row level security;
revoke all on all tables in schema hub_private from public, anon, authenticated;
grant select, insert, update, delete on hub_private.accounts, hub_private.grants,
  hub_private.codes, hub_private.sessions, hub_private.launch_codes, hub_private.app_sessions,
  hub_private.rates to service_role;

-- The sector sets a ceiling. Each application still requires an explicit linked subject.
create or replace function hub_private.sector_allows(sector text, app text)
returns boolean language sql immutable strict security invoker set search_path = '' as $$
  select app = 'central' or sector in ('Direção','Suporte') or (sector,app) in
    (('RH','re-human'),('Financeiro','lyvra'),('CRC / Comercial','avera'),('Administrativo / Clínico','nezva'),
     ('Esterilização / Protético','sterya'),('Mentoria','mentoria'))
$$;
create or replace function hub_private.check_sector()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if not exists (select 1 from hub_private.accounts a where a.id = new.account_id and hub_private.sector_allows(a.sector,new.app))
    then raise exception using errcode = 'PT400', message = 'Esse aplicativo não pertence ao setor selecionado.'; end if;
  return new;
end
$$;
create or replace trigger hub_grants_sector before insert or update on hub_private.grants
  for each row execute function hub_private.check_sector();

create or replace function hub_private.profile(account uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('id', a.id, 'username', a.username, 'displayName', a.display_name,
    'sector', a.sector, 'isSupport', a.is_support and a.sector = 'Suporte' and exists (
      select 1 from hub_private.grants cg where cg.account_id = a.id and cg.app = 'central' and cg.role = 'support'
      and cg.units @> array['salto','sorocaba','mentoria','outra'] and public.central_suporte_role(cg.subject) = 'support'
    ), 'enabled', a.enabled, 'activated', a.password_hash is not null,
    'grants', coalesce((select jsonb_agg(jsonb_build_object('app', g.app, 'subject', g.subject, 'role', g.role, 'units', g.units) order by g.app)
      from hub_private.grants g where g.account_id = a.id and hub_private.sector_allows(a.sector,g.app)), '[]'::jsonb))
  from hub_private.accounts a where a.id = account
$$;

create or replace function hub_private.count_attempt(key_value text)
returns integer language sql volatile security invoker set search_path = '' as $$
  insert into hub_private.rates as r (key, start_at, attempts) values (key_value, now(), 1)
  on conflict (key) do update set
    attempts = case when r.start_at <= now() - interval '10 minutes' then 1 else least(1000, r.attempts + 1) end,
    start_at = case when r.start_at <= now() - interval '10 minutes' then now() else r.start_at end
  returning attempts
$$;

create or replace function hub_private.replace_grants(account uuid, selection jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  delete from hub_private.grants where account_id = account;
  insert into hub_private.grants(account_id, app, subject, role, units)
    select account, g.app, g.subject, g.role, g.units from jsonb_to_recordset(selection)
      as g(app text, subject uuid, role text, units text[]);
end
$$;

create or replace function hub_private.current_account(session_key text)
returns uuid language plpgsql volatile security invoker set search_path = '' as $$
declare account uuid;
begin
  select a.id into account from hub_private.sessions s join hub_private.accounts a on a.id = s.account_id
    where s.token_hash = session_key and s.expires_at > now() and a.enabled and a.password_hash is not null;
  if account is null then raise exception using errcode = 'PT401', message = 'A sessão expirou. Entre novamente.'; end if;
  return account;
end
$$;

create or replace function hub_private.manage_access(operation text, input jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  actor uuid := hub_private.current_account(input->>'sessionHash');
  target hub_private.accounts%rowtype;
  expires timestamptz := now() + interval '15 minutes';
  requested jsonb := input - array['sessionHash','codeHash','ticketId','username'];
  target_name text := input->>'username';
begin
  if (hub_private.profile(actor)->>'isSupport')::boolean is distinct from true then
    raise exception using errcode = 'PT403', message = 'Somente o suporte pode administrar os acessos.';
  end if;
  if operation = 'users' then
    return (select coalesce(jsonb_agg(hub_private.profile(a.id) order by lower(a.display_name), a.username), '[]'::jsonb) from hub_private.accounts a);
  end if;
  if operation in ('issue-code', 'create') and (input->'identityConfirmed') is distinct from 'true'::jsonb then
    raise exception using errcode = 'PT400', message = 'Confirme a identidade da pessoa antes de emitir o código.';
  end if;
  -- The approval and its one-time receipt roll back together with any failed mutation.
  perform hub_private.consume_ticket(input->>'ticketId', actor, operation, target_name, requested);
  if operation = 'create' then
    insert into hub_private.accounts(username, display_name, sector)
      values (target_name, input->>'displayName', input->>'sector') returning * into target;
    perform hub_private.replace_grants(target.id, input->'grants');
  else
    select * into target from hub_private.accounts where username = target_name for update;
    if not found then raise exception using errcode = 'PT404', message = 'Usuário não encontrado.'; end if;
  end if;
  if operation = 'update-access' then
    -- Support management is reserved to the already verified Central identity.
    if target.is_support and not exists (
      select 1 from hub_private.grants g, jsonb_array_elements(input->'grants') as new_grant
      where g.account_id = target.id and g.app = 'central' and new_grant->>'app' = 'central'
        and (new_grant->>'subject')::uuid = g.subject
    ) then raise exception using errcode = 'PT403', message = 'O vínculo da conta de suporte precisa ser preservado.'; end if;
    update hub_private.accounts set display_name = input->>'displayName', sector = input->>'sector',
      enabled = (input->>'enabled')::boolean where id = target.id;
    perform hub_private.replace_grants(target.id, input->'grants');
    delete from hub_private.sessions where account_id = target.id;
    delete from hub_private.codes where account_id = target.id;
    return hub_private.profile(target.id);
  end if;
  if not target.enabled or (target.password_hash is null) is distinct from (input->>'purpose' = 'activate') then
    raise exception using errcode = 'PT409', message = 'A situação da conta não permite esse tipo de código.';
  end if;
  insert into hub_private.codes(account_id, purpose, code_hash, expires_at)
    values (target.id, input->>'purpose', input->>'codeHash', expires)
    on conflict (account_id) do update set purpose = excluded.purpose, code_hash = excluded.code_hash, expires_at = excluded.expires_at;
  return jsonb_build_object('user', hub_private.profile(target.id), 'expiresAt', expires);
end
$$;

create or replace function hub_private.app_identity(app_id text, app_token text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare result jsonb;
begin
  select jsonb_build_object('user', hub_private.profile(a.id) - array['grants','enabled','activated'],
    'grant', jsonb_build_object('app',g.app,'subject',g.subject,'role',g.role,'units',g.units), 'expiresAt', s.expires_at)
    into result from hub_private.app_sessions aps
      join hub_private.sessions s on s.token_hash = aps.session_hash
      join hub_private.accounts a on a.id = s.account_id
      join hub_private.grants g on g.account_id = a.id and g.app = aps.app and g.subject = aps.subject and hub_private.sector_allows(a.sector,g.app)
    where aps.app = app_id and aps.token_hash = app_token and a.enabled and s.expires_at > now();
  if result is null then raise exception using errcode = 'PT401', message = 'A sessão do aplicativo foi encerrada.'; end if;
  return result;
end
$$;

create or replace function public.hub_auth_operation(operation text, input jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  account_id_value uuid;
  grant_subject uuid;
  target hub_private.accounts%rowtype;
  launch hub_private.launch_codes%rowtype;
  ip_count integer;
  user_count integer;
begin
  case operation
  when 'rate' then
    ip_count := hub_private.count_attempt(input->>'ip');
    if ip_count > 80 then return 'false'::jsonb; end if;
    user_count := hub_private.count_attempt(input->>'account');
    if random() < 0.005 then delete from hub_private.rates where start_at < now() - interval '1 day'; end if;
    return to_jsonb(user_count <= 15);
  when 'credentials' then
    return coalesce((select to_jsonb(password_hash) from hub_private.accounts where username = input->>'username' and enabled), 'null'::jsonb);
  when 'login' then
    select * into target from hub_private.accounts where username = input->>'username'
      and enabled and password_hash = input->>'expectedHash' for update;
    if not found then raise exception using errcode = 'PT401', message = 'Usuário ou senha incorretos.'; end if;
    delete from hub_private.sessions where expires_at <= now();
    insert into hub_private.sessions(token_hash, account_id, expires_at)
      values (input->>'tokenHash', target.id, now() + interval '8 hours');
    return hub_private.profile(target.id);
  when 'logout' then
    delete from hub_private.sessions where token_hash = input->>'tokenHash';
    return 'true'::jsonb;
  when 'session' then return hub_private.profile(hub_private.current_account(input->>'tokenHash'));
  when 'set-password' then
    select * into target from hub_private.accounts where username = input->>'username' and enabled for update;
    if found and ((target.password_hash is null) = (input->>'purpose' = 'activate')) then
      delete from hub_private.codes where account_id = target.id and purpose = input->>'purpose'
        and code_hash = input->>'codeHash' and expires_at > now();
      if found then
        update hub_private.accounts set password_hash = input->>'passwordHash' where id = target.id;
        delete from hub_private.sessions where account_id = target.id;
        return 'true'::jsonb;
      end if;
    end if;
    raise exception using errcode = 'PT401', message = 'Código inválido ou vencido para este usuário.';
  when 'authorize' then
    account_id_value := hub_private.current_account(input->>'sessionHash');
    select g.subject into grant_subject from hub_private.grants g join hub_private.accounts a on a.id = g.account_id
      where g.account_id = account_id_value and g.app = input->>'app' and hub_private.sector_allows(a.sector,g.app);
    if not found then raise exception using errcode = 'PT403', message = 'Sem permissão para este aplicativo.'; end if;
    delete from hub_private.launch_codes where expires_at <= now();
    insert into hub_private.launch_codes(code_hash, session_hash, app, subject, challenge, expires_at)
      values (input->>'codeHash',input->>'sessionHash',input->>'app',grant_subject,input->>'challenge',now() + interval '60 seconds');
    return 'true'::jsonb;
  when 'exchange' then
    delete from hub_private.launch_codes where code_hash = input->>'codeHash' and app = input->>'app'
      and challenge = input->>'challenge' and expires_at > now() returning * into launch;
    if not found then raise exception using errcode = 'PT401', message = 'Código de entrada inválido ou vencido.'; end if;
    insert into hub_private.app_sessions(token_hash,session_hash,app,subject)
      values (input->>'tokenHash', launch.session_hash, launch.app, launch.subject);
    return hub_private.app_identity(launch.app, input->>'tokenHash');
  when 'introspect' then return hub_private.app_identity(input->>'app', input->>'tokenHash');
  else
    if operation in ('users','create','update-access','issue-code') then return hub_private.manage_access(operation, input); end if;
    raise exception using errcode = 'PT400', message = 'Operação inválida.';
  end case;
end
$$;

revoke all on function public.hub_auth_operation(text,jsonb) from public, anon, authenticated;
grant execute on function public.hub_auth_operation(text,jsonb) to service_role;
revoke all on all functions in schema hub_private from public, anon, authenticated;
grant execute on function hub_private.sector_allows(text,text), hub_private.check_sector(), hub_private.profile(uuid), hub_private.count_attempt(text),
  hub_private.replace_grants(uuid,jsonb), hub_private.current_account(text), hub_private.manage_access(text,jsonb),
  hub_private.app_identity(text,text) to service_role;
