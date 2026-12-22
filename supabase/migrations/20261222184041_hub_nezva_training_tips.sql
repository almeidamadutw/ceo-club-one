-- One preference per account's NEZVA grant. No changes to roles, units or sessions.
set local lock_timeout = '4s';

alter table hub_private.grants
  add column if not exists training_tips boolean not null default false
    constraint hub_training_tips_scope check (not training_tips or app = 'nezva');

CREATE OR REPLACE FUNCTION hub_private.replace_grants(account uuid, selection jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  item jsonb;
  provider text;
  requested_subject uuid;
  identity_row hub_private.native_identities%rowtype;
  extras jsonb;
  previous_tips boolean;
begin
  -- Serialize the whole change, also for support calls running at the same time.
  perform 1 from hub_private.accounts where id=account for update;
  -- Older forms omit the field. Preserve it only while this link exists.
  select g.training_tips into previous_tips from hub_private.grants g where g.account_id = account and g.app = 'nezva';
  delete from hub_private.grants where account_id = account;
  -- Register explicit existing links first, regardless of the order delivered by the UI.
  for item in select value from jsonb_array_elements(selection) order by (value->'provision'->>'kind'='new') nulls first loop
    if item ? 'trainingTips' and (item->>'app' is distinct from 'nezva' or jsonb_typeof(item->'trainingTips') is distinct from 'boolean') then
      raise exception using errcode='PT400',message='Confira a opção de dicas de treinamento do NEZVA.';
    end if;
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
    insert into hub_private.grants(account_id,app,subject,role,units,provision,training_tips)
      values(account,item->>'app',identity_row.subject,item->>'role',
        array(select jsonb_array_elements_text(item->'units')), extras,
        case when item->>'app'='nezva' then coalesce((item->>'trainingTips')::boolean,previous_tips,false)
          else false end);
  end loop;
end
$function$;

CREATE OR REPLACE FUNCTION hub_private.profile(account uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select jsonb_build_object('id', a.id, 'username', a.username, 'displayName', a.display_name,
    'sector', a.sector, 'sectors', a.sectors, 'companyId', a.company_id, 'branchIds', a.branch_ids, 'isSupport', a.is_support and 'Suporte' = any(a.sectors) and exists (
      select 1 from hub_private.grants cg where cg.account_id = a.id and cg.app = 'central' and cg.role = 'support'
      and cg.units @> array['salto','sorocaba','mentoria','outra'] and public.central_suporte_role(cg.subject) = 'support'
    ), 'enabled', a.enabled, 'activated', a.password_hash is not null,
    'grants', coalesce((select jsonb_agg(jsonb_build_object('app', g.app, 'subject', g.subject, 'role', g.role,
      'units', g.units, 'provision', g.provision)
      || case when g.app='nezva' then jsonb_build_object('trainingTips',g.training_tips) else '{}'::jsonb end
      order by g.app)
      from hub_private.grants g where g.account_id = a.id and hub_private.sector_allows(a.sectors,g.app)), '[]'::jsonb))
  from hub_private.accounts a where a.id = account
$function$;

CREATE OR REPLACE FUNCTION hub_private.app_identity(app_id text, app_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare result jsonb;
begin
  select jsonb_build_object('user', hub_private.profile(a.id) - array['grants','enabled','activated','sectors','companyId','branchIds'],
    'grant', jsonb_build_object('app',g.app,'subject',g.subject,'role',g.role,'units',g.units,'provision',
      case when g.app='central' and g.provision is not null and g.role='requester' and m.role is not null
        then g.provision || jsonb_build_object('mentoriaRole',m.role) else g.provision end)
      || case when g.app='nezva' then jsonb_build_object('trainingTips',g.training_tips) else '{}'::jsonb end,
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
$function$;
