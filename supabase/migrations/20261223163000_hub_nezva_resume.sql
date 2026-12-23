-- Replace the exchange branch only. CREATE OR REPLACE retains the service-role ACL.
set local lock_timeout = '4s';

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
    -- Check the live account and grant before permitting reuse. Always issue the
    -- fresh token above so a missing or expired native session can start normally.
    identity_result := hub_private.app_identity(launch.app, input->>'tokenHash');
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
  when 'introspect' then return hub_private.app_identity(input->>'app', input->>'tokenHash');
  else
    if operation in ('users','create','update-access','issue-code') then return hub_private.manage_access(operation, input); end if;
    raise exception using errcode = 'PT400', message = 'Operação inválida.';
  end case;
end
$$;
