set local lock_timeout = '4s';

create or replace function hub_private.valid_sector_list(primary_sector text, selected text[])
returns boolean language sql immutable strict security invoker set search_path = '' as $$
  select coalesce(array_ndims(selected)=1 and cardinality(selected) between 1 and 8
    and primary_sector=any(selected) and array_position(selected,null) is null
    and selected <@ array['RH','Financeiro','CRC / Comercial','Administrativo / Clínico',
      'Esterilização / Protético','Mentoria','Direção','Suporte']
    and cardinality(selected)=(select count(distinct name) from unnest(selected) as s(name)),false)
$$;
alter table hub_private.accounts add column if not exists additional_sectors text[] not null default '{}'
   check (hub_private.valid_sector_list(sector, array_prepend(sector,additional_sectors)));
-- Existing rows and bootstrap inserts automatically project their original single sector.
alter table hub_private.accounts add column if not exists sectors text[]
   generated always as (array_prepend(sector,additional_sectors)) stored;

create or replace function hub_private.sector_allows(selected text[], app text)
returns boolean language sql immutable strict security invoker set search_path = '' as $$
  select exists (select from unnest(selected) as s(name) where hub_private.sector_allows(s.name,app))
$$;

create or replace function hub_private.check_sector()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if not exists (select from hub_private.accounts a where a.id=new.account_id and hub_private.sector_allows(a.sectors,new.app)) then
    raise exception using errcode='PT400',message='Esse aplicativo não pertence aos setores selecionados.';
  end if;
  return new;
end
$$;

create or replace function hub_private.profile(account uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('id', a.id, 'username', a.username, 'displayName', a.display_name,
    'sector', a.sector, 'sectors', a.sectors, 'isSupport', a.is_support and 'Suporte' = any(a.sectors) and exists (
      select 1 from hub_private.grants cg where cg.account_id = a.id and cg.app = 'central' and cg.role = 'support'
      and cg.units @> array['salto','sorocaba','mentoria','outra'] and public.central_suporte_role(cg.subject) = 'support'
    ), 'enabled', a.enabled, 'activated', a.password_hash is not null,
    'grants', coalesce((select jsonb_agg(jsonb_build_object('app', g.app, 'subject', g.subject, 'role', g.role,
      'units', g.units, 'provision', g.provision) order by g.app)
      from hub_private.grants g where g.account_id = a.id and hub_private.sector_allows(a.sectors,g.app)), '[]'::jsonb))
  from hub_private.accounts a where a.id = account
$$;

create or replace function hub_private.app_identity(app_id text, app_token text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare result jsonb;
begin
  select jsonb_build_object('user', hub_private.profile(a.id) - array['grants','enabled','activated','sectors'],
    'grant', jsonb_build_object('app',g.app,'subject',g.subject,'role',g.role,'units',g.units,'provision',
      case when g.app='central' and g.provision is not null and g.role='requester' and m.role is not null
        then g.provision || jsonb_build_object('mentoriaRole',m.role) else g.provision end),
    'expiresAt',s.expires_at)
    into result from hub_private.app_sessions aps
      join hub_private.sessions s on s.token_hash = aps.session_hash
      join hub_private.accounts a on a.id = s.account_id
      join hub_private.grants g on g.account_id = a.id and g.app = aps.app and g.subject = aps.subject and hub_private.sector_allows(a.sectors,g.app)
      left join hub_private.grants m on g.app='central' and m.account_id=a.id and m.app='mentoria' and m.subject=g.subject
        and m.role in ('mentor','mentorado','financeiro') and 'mentoria'=any(m.units) and hub_private.sector_allows(a.sectors,m.app)
    where aps.app = app_id and aps.token_hash = app_token and a.enabled and s.expires_at > now();
  if result is null then raise exception using errcode = 'PT401', message = 'A sessão do aplicativo foi encerrada.'; end if;
  return result;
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
  primary_sector text := input->>'sector';
  selected text[];
  selection jsonb := input->'grants';
  retained jsonb;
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
  if operation <> 'create' then
    select * into target from hub_private.accounts where username=target_name for update;
    if not found then raise exception using errcode='PT404',message='Usuário não encontrado.'; end if;
  end if;
  if operation in ('create','update-access') then
    if input ? 'sectors' then
      if jsonb_typeof(input->'sectors') is distinct from 'array' then
        raise exception using errcode='PT400',message='Informe a lista de setores da conta.'; end if;
      selected := array(select jsonb_array_elements_text(input->'sectors'));
    else
      -- Legacy clients send only the primary sector. Preserve secondary assignments, including apps
      -- the legacy editor could not display. Explicit multi-sector requests replace the whole selection.
      selected := array_prepend(primary_sector,array_remove(coalesce(target.additional_sectors,'{}'),primary_sector));
      if operation='update-access' and cardinality(target.additional_sectors)>0 then
        select coalesce(jsonb_agg(jsonb_build_object('app',g.app,'role',g.role,'units',g.units) ||
          case when g.provision is null then jsonb_build_object('subject',g.subject)
            else jsonb_build_object('provision',g.provision) end), '[]'::jsonb) into retained
        from hub_private.grants g where g.account_id=target.id
          and hub_private.sector_allows(target.additional_sectors,g.app)
          and not hub_private.sector_allows(primary_sector,g.app)
          and not exists (select from jsonb_array_elements(selection) item where item->>'app'=g.app);
        selection := selection || retained;
      end if;
    end if;
    if hub_private.valid_sector_list(primary_sector,selected) is distinct from true then
      raise exception using errcode='PT400',message='Confira os setores selecionados e inclua o setor principal.';
    end if;
    selected := array_prepend(primary_sector,array_remove(selected,primary_sector));
    requested := requested || jsonb_build_object('grants',selection,'sectors',selected);
  end if;
  -- The approval (including the effective unit scope) and the account changes commit together.
  perform hub_private.consume_ticket(input->>'ticketId',actor,operation,target_name,requested);
  if operation='create' then
    insert into hub_private.accounts(username,display_name,sector,additional_sectors)
      values(target_name,input->>'displayName',primary_sector,array_remove(selected,primary_sector)) returning * into target;
    perform hub_private.replace_grants(target.id,selection);
  end if;
  if operation = 'update-access' then
    -- Support management is reserved to the already verified Central identity.
    if target.is_support and not exists (
      select 1 from hub_private.grants g, jsonb_array_elements(selection) as new_grant
      where g.account_id = target.id and g.app = 'central' and new_grant->>'app' = 'central'
        and (new_grant->>'subject')::uuid = g.subject
    ) then raise exception using errcode = 'PT403', message = 'O vínculo da conta de suporte precisa ser preservado.'; end if;
    update hub_private.accounts set display_name = input->>'displayName', sector=primary_sector,
      additional_sectors=array_remove(selected,primary_sector),
      enabled = (input->>'enabled')::boolean where id = target.id;
    perform hub_private.replace_grants(target.id,selection);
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
    return hub_private.app_identity(launch.app, input->>'tokenHash');
  when 'introspect' then return hub_private.app_identity(input->>'app', input->>'tokenHash');
  else
    if operation in ('users','create','update-access','issue-code') then return hub_private.manage_access(operation, input); end if;
    raise exception using errcode = 'PT400', message = 'Operação inválida.';
  end case;
end
$$;

revoke all on function hub_private.valid_sector_list(text,text[]), hub_private.sector_allows(text[],text) from public, anon, authenticated;
grant execute on function hub_private.valid_sector_list(text,text[]), hub_private.sector_allows(text[],text) to service_role;
