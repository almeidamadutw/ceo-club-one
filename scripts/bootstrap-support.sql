-- Run once in psql against the Hub/Central database, using a database administrator.
-- Example invocation: psql "$DATABASE_URL" -v support_subject='...' -v hub_login='...@ceoclubhub' -f scripts/bootstrap-support.sql
-- The operator verifies the existing Central support identity and delivers the returned activation code privately.
\set ON_ERROR_STOP on
begin;
select set_config('hub.bootstrap_subject', :'support_subject', true);
select set_config('hub.bootstrap_login', lower(trim(:'hub_login')), true);
do $bootstrap$
declare
  subject_id uuid := current_setting('hub.bootstrap_subject')::uuid;
  target_name text := current_setting('hub.bootstrap_login');
  support_name text;
  account uuid;
  value text;
begin
  lock table hub_private.accounts in share row exclusive mode;
  if exists (select from hub_private.accounts where is_support and password_hash is not null) then
    raise exception 'O suporte inicial já foi ativado.';
  end if;
  if public.central_suporte_role(subject_id) is distinct from 'support' then
    raise exception 'Selecione um perfil de suporte ativo da Central.';
  end if;
  select nome into strict support_name from public.profiles where id = subject_id;
  if exists (select from hub_private.accounts where is_support) then
    select a.id into strict account from hub_private.accounts a join hub_private.grants g on g.account_id=a.id
      where a.username=target_name and a.is_support and a.enabled and a.password_hash is null
        and g.app='central' and g.subject=subject_id;
  else
    insert into hub_private.accounts(username, display_name, sector, is_support)
      values (target_name, support_name, 'Suporte', true) returning id into account;
    insert into hub_private.grants(account_id,app,subject,role,units)
      values (account,'central',subject_id,'support',array['salto','sorocaba','mentoria','outra']);
  end if;
  value := upper(substr(replace(gen_random_uuid()::text,'-',''),1,12) || substr(replace(gen_random_uuid()::text,'-',''),1,12));
  insert into hub_private.codes(account_id,purpose,code_hash,expires_at)
    values (account,'activate',encode(sha256(convert_to(value,'UTF8')),'hex'),now()+interval '15 minutes')
    on conflict(account_id) do update set code_hash=excluded.code_hash,expires_at=excluded.expires_at,purpose='activate';
  perform set_config('hub.bootstrap_code',value,true);
end
$bootstrap$;
select current_setting('hub.bootstrap_login') as usuario, current_setting('hub.bootstrap_code') as codigo_ativacao;
commit;
