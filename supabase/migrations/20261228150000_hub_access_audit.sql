-- Browser continuity is evidence of a shared cookie, never of a person's identity.
-- Audit IDs are unrelated to the login credential. No tokens are copied to history.
set local lock_timeout = '4s';
alter table hub_private.sessions add column if not exists audit_id uuid default gen_random_uuid();

create table if not exists hub_private.access_history (
  id uuid primary key,
  company_id uuid not null,
  account_id uuid not null,
  display_name text not null,
  username text not null,
  device_hash text not null check (device_hash ~ '^[0-9a-f]{64}$'),
  browser text not null,
  ip inet,
  started_at timestamptz not null,
  last_at timestamptz not null,
  expires_at timestamptz not null,
  ended_at timestamptz,
  apps jsonb not null default '{}',
  previous_id uuid references hub_private.access_history(id) on delete set null,
  reviewed_at timestamptz,
  reviewed_by uuid
);
alter table hub_private.access_history enable row level security;
revoke all on hub_private.access_history from public,anon,authenticated;
grant select,insert,update,delete on hub_private.access_history to service_role;
create index if not exists access_history_recent on hub_private.access_history(company_id,started_at desc);
create index if not exists access_history_device on hub_private.access_history(company_id,device_hash,started_at desc);
create index if not exists access_history_retention on hub_private.access_history(started_at);
create index if not exists access_history_previous on hub_private.access_history(previous_id) where previous_id is not null;

create or replace function hub_private.audit_close_session()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update hub_private.access_history set ended_at=least(clock_timestamp(),expires_at)
    where id=old.audit_id and ended_at is null;
  return old;
exception when others then
  raise warning 'Hub audit close failed (%)',sqlstate;
  return old;
end $$;
revoke all on function hub_private.audit_close_session() from public,anon,authenticated;
create or replace trigger audit_close_session after delete on hub_private.sessions
  for each row execute function hub_private.audit_close_session();

-- Called only after a successful authentication, session check or grant exchange.
-- The first observation of an existing session is recorded without backdating it.
create or replace function hub_private.audit_touch(session_key text, meta jsonb, area text default null)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  subject record;
  prior record;
  stamp timestamptz:=clock_timestamp();
  device text:=meta->>'deviceHash';
begin
  select s.audit_id,s.account_id,s.expires_at,a.company_id,a.display_name,a.username,h.id is null as missing
    into subject from hub_private.sessions s join hub_private.accounts a on a.id=s.account_id
    left join hub_private.access_history h on h.id=s.audit_id
    where s.token_hash=session_key and s.expires_at>now() and a.enabled and a.company_id is not null;
  if not found then return; end if;
  if subject.missing then
    if device is null or device !~ '^[a-f0-9]{64}$' then return; end if;
    -- Serialize new observations, including two concurrent requests from the same browser.
    perform pg_advisory_xact_lock(hashtextextended(subject.company_id::text || device, 37));
    stamp:=clock_timestamp();
    delete from hub_private.access_history where started_at < stamp - interval '30 days';
    select id,account_id into prior from hub_private.access_history
      where company_id=subject.company_id and device_hash=device and started_at>=stamp-interval '30 days'
      order by started_at desc,id desc limit 1;
    insert into hub_private.access_history(id,company_id,account_id,display_name,username,device_hash,
      browser,ip,started_at,last_at,expires_at,previous_id)
    values (subject.audit_id,subject.company_id,subject.account_id,subject.display_name,subject.username,device,
      coalesce(nullif(left(meta->>'browser',80),''),'Navegador desconhecido'),nullif(meta->>'ip','')::inet,
      stamp,stamp,subject.expires_at,case when prior.account_id<>subject.account_id then prior.id end)
    on conflict(id) do nothing;
  end if;
  if area in ('avera','lyvra','nezva','sterya','re-human','mentoria','central','metricas') then
    update hub_private.access_history set last_at=greatest(last_at,stamp),
      apps=jsonb_set(apps,array[area],jsonb_build_object('app',area,
        'firstAt',coalesce(apps->area->'firstAt',to_jsonb(stamp)),'lastAt',stamp))
      where id=subject.audit_id and company_id=subject.company_id and ended_at is null
        and (not apps ? area or (apps->area->>'lastAt')::timestamptz < stamp-interval '30 seconds');
  elsif not subject.missing then
    update hub_private.access_history set last_at=stamp
      where id=subject.audit_id and ended_at is null and last_at < stamp-interval '30 seconds';
  end if;
exception when others then
  -- Never fail a login/SSO or expose the input if audit storage is temporarily unavailable.
  raise warning 'Hub audit write failed (%)',sqlstate;
end $$;
revoke all on function hub_private.audit_touch(text,jsonb,text) from public,anon,authenticated;
grant execute on function hub_private.audit_touch(text,jsonb,text) to service_role;

create or replace function hub_private.audit_profile(actor uuid)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare profile jsonb:=hub_private.profile(actor);
begin
  if (profile->>'isSupport')::boolean is true then
    return profile || jsonb_build_object('auditPending',(
      select count(*) from hub_private.access_history h join hub_private.access_history prev on prev.id=h.previous_id
      where h.company_id=(select company_id from hub_private.accounts where id=actor)
        and h.company_id=prev.company_id and h.reviewed_at is null and prev.started_at>=now()-interval '30 days'
    ));
  end if;
  return profile;
end $$;
revoke all on function hub_private.audit_profile(uuid) from public,anon,authenticated;
grant execute on function hub_private.audit_profile(uuid) to service_role;

create or replace function public.hub_access_audit(p_session_hash text,p_review_id uuid)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  actor uuid:=hub_private.current_account(p_session_hash);
  tenant uuid;
  since timestamptz:=now()-interval '30 days';
  result jsonb;
begin
  if (hub_private.profile(actor)->>'isSupport')::boolean is distinct from true then
    raise exception using errcode='PT403', message='Somente o suporte pode consultar a auditoria.';
  end if;
  select company_id into tenant from hub_private.accounts where id=actor and enabled;
  if tenant is null then raise exception using errcode='PT403',message='Acesso restrito ao suporte da empresa.'; end if;
  if p_review_id is not null then
    update hub_private.access_history h set reviewed_at=coalesce(h.reviewed_at,clock_timestamp()),
      reviewed_by=coalesce(h.reviewed_by,actor)
      from hub_private.access_history prev
      where h.id=p_review_id and h.company_id=tenant and prev.company_id=tenant and prev.id=h.previous_id
        and h.started_at>=since and prev.started_at>=since;
    if not found then raise exception using errcode='PT404',message='Alerta não encontrado.'; end if;
    return jsonb_build_object('ok',true);
  end if;
  with recent as materialized (
    select h.* from hub_private.access_history h where company_id=tenant and started_at>=since
      order by started_at desc,id limit 501
  ), switches as materialized (
    select h.*,p.display_name as prev_name,p.username as prev_username,p.started_at as prev_time
    from hub_private.access_history h join hub_private.access_history p on p.id=h.previous_id
    where h.company_id=tenant and p.company_id=tenant and h.started_at>=since and p.started_at>=since
      order by h.reviewed_at is null desc,h.started_at desc,h.id limit 501
  )
  select jsonb_build_object(
    'sessions',coalesce((select jsonb_agg(jsonb_build_object(
      'id',r.id,'name',r.display_name,'username',r.username,
      'device',upper(left(r.device_hash,12)),'browser',r.browser,'ip',host(r.ip),
      'startedAt',r.started_at,'lastAt',r.last_at,'endedAt',coalesce(r.ended_at,case when r.expires_at<=now() then r.expires_at end),
      'active',r.ended_at is null and r.expires_at>now(),
      'apps',coalesce((select jsonb_agg(v order by v->>'lastAt' desc) from jsonb_each(r.apps) a(k,v)),'[]'::jsonb)
    ) order by r.started_at desc,r.id) from (select * from recent order by started_at desc,id limit 500) r),'[]'::jsonb),
    'alerts',coalesce((select jsonb_agg(jsonb_build_object(
      'id',w.id,'device',upper(left(w.device_hash,12)),'browser',w.browser,'at',w.started_at,
      'name',w.display_name,'username',w.username,'previousName',w.prev_name,'previousUsername',w.prev_username,
      'previousAt',w.prev_time,'reviewedAt',w.reviewed_at
    ) order by w.reviewed_at is null desc,w.started_at desc,w.id)
    from (select * from switches order by reviewed_at is null desc,started_at desc,id limit 500) w),'[]'::jsonb),
    'truncated',(select count(*)>500 from recent) or (select count(*)>500 from switches)
  ) into result;
  return result;
end $$;
revoke all on function public.hub_access_audit(text,uuid) from public,anon,authenticated;
grant execute on function public.hub_access_audit(text,uuid) to service_role;

-- Preserve existing SSO and provisioning. Observe only validated sessions and successful exchanges.
create or replace function public.hub_auth_operation(operation text, input jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  account_id_value uuid;
  grant_subject uuid;
  target hub_private.accounts%rowtype;
  launch hub_private.launch_codes%rowtype;
  identity_result jsonb;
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
    perform hub_private.audit_touch(input->>'tokenHash', input->'audit');
    return hub_private.audit_profile(target.id);
  when 'logout' then
    delete from hub_private.sessions where token_hash = input->>'tokenHash';
    return 'true'::jsonb;
  when 'session' then
    account_id_value:=hub_private.current_account(input->>'tokenHash');
    if input ? 'audit' then
      perform hub_private.audit_touch(input->>'tokenHash', input->'audit',
        case when input->'audit'->>'area' = 'central' then 'central' end);
    end if;
    return hub_private.audit_profile(account_id_value);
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
      where g.account_id = account_id_value and g.app = input->>'app' and hub_private.sector_allows(a.sectors,g.app);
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
    -- Check the live account and grant before permitting reuse. Always issue the
    -- fresh token above so a missing or expired native session can start normally.
    identity_result := hub_private.app_identity(launch.app, input->>'tokenHash');
    perform hub_private.audit_touch(launch.session_hash,null,launch.app);
    if launch.app = 'nezva'
       and input->>'previousTokenHash' ~ '^[0-9a-f]{64}$'
       and input->>'previousTokenHash' <> input->>'tokenHash'
       and exists (
         select 1 from hub_private.app_sessions prior
         where prior.token_hash = input->>'previousTokenHash'
           and prior.session_hash = launch.session_hash
           and prior.app = launch.app and prior.subject = launch.subject
       ) then
      return identity_result || jsonb_build_object('resumeAllowed', true);
    end if;
    return identity_result;
  when 'introspect' then
    identity_result:=hub_private.app_identity(input->>'app', input->>'tokenHash');
    perform hub_private.audit_touch(aps.session_hash,null,aps.app) from hub_private.app_sessions aps
      where aps.token_hash=input->>'tokenHash' and aps.app=input->>'app';
    return identity_result;
  else
    if operation in ('users','create','update-access','issue-code') then return hub_private.manage_access(operation, input); end if;
    raise exception using errcode = 'PT400', message = 'Operação inválida.';
  end case;
end
$$;
