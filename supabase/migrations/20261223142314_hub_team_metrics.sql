-- A metric is an attributed business event, never a page view or a login.
set local lock_timeout = '4s';

-- Pin the verified, unique Central approver at installation. A role string, a name
-- or a future change to the ticket approver cannot independently grant CEO access.
create table if not exists hub_private.metrics_ceo (
  singleton boolean primary key default true check (singleton),
  subject uuid not null unique references public.profiles(id)
);
alter table hub_private.metrics_ceo enable row level security;
revoke all on hub_private.metrics_ceo from public,anon,authenticated,service_role;
insert into hub_private.metrics_ceo(subject)
select profile_id from public.central_suporte_approvers
where singleton and public.central_suporte_role(profile_id)='approver'
on conflict(singleton) do nothing;

-- Resolve the physical branch from each grant, including secondary units.
create or replace view hub_private.metric_memberships with (security_invoker=true) as
select distinct a.company_id, a.id as account_id, a.display_name, g.app,g.role,g.subject,
  raw.unit as native_unit, b.legacy_unit as unit, b.name as unit_name
from hub_private.accounts a join hub_private.grants g on a.id=g.account_id
cross join lateral unnest(g.units) raw(unit)
join hub_private.company_branches b on b.company_id=a.company_id and b.legacy_unit is not null
  and ( (g.app in ('avera','nezva','lyvra','re-human','central')
      and b.legacy_unit=hub_private.ticket_unit(g.app,raw.unit))
    or exists (select from hub_private.company_branch_app_units alias
      where alias.branch_id=b.id and alias.app=g.app and alias.unit_alias=lower(raw.unit)))
where a.enabled and not a.is_support and hub_private.sector_allows(a.sectors,g.app)
  and g.role not in ('support','suporte','laboratorio','mentorado')
union all
select a.company_id,a.id,a.display_name,g.app,g.role,g.subject,'mentoria','mentoria','Mentoria'
from hub_private.accounts a join hub_private.grants g on g.account_id=a.id
where a.enabled and not a.is_support and hub_private.sector_allows(a.sectors,g.app)
  and g.app='mentoria' and g.role in ('mentor','financeiro') and 'mentoria'=any(g.units);
revoke all on hub_private.metric_memberships from public,anon,authenticated,service_role;

-- Output is an internal server-to-server plan. The gateway never forwards keys,
-- token hashes, native subject IDs or out-of-scope memberships to the browser.
create or replace function public.hub_metrics_context(
  p_session_hash text,p_native_hash text,p_month date
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  company uuid;
  actor uuid;
  access_level text;
  roster jsonb;
  connections jsonb;
  events jsonb;
  start_at timestamptz;
  end_at timestamptz;
begin
  if num_nonnulls(p_session_hash,p_native_hash)<>1 then
    raise exception using errcode='PT401',message='Entre com uma conta válida.';
  end if;
  -- Both native systems and the single Central approver belong to the pilot.
  select b.company_id into company from hub_private.company_branches b where b.legacy_unit='salto';
  if company is null then raise exception using errcode='PT403',message='Empresa sem vínculo.'; end if;
  if p_native_hash is not null then
    if exists (select from hub_private.mentoria_actor_for_token(p_native_hash) m
      join hub_private.metrics_ceo c on c.subject=m.subject where m.role='approver') then
      access_level:='ceo';
    end if;
  else
    actor:=hub_private.current_account(p_session_hash);
    if not exists(select from hub_private.accounts where id=actor and company_id=company) then
      raise exception using errcode='PT403',message='Empresa sem vínculo.';
    end if;
    if (hub_private.profile(actor)->>'isSupport')::boolean then
      access_level:='support';
    elsif exists(select from hub_private.grants g join hub_private.metrics_ceo c on c.subject=g.subject
        where g.account_id=actor and g.app='central' and g.role='approver'
          and public.central_suporte_role(g.subject)='approver') then
      access_level:='ceo';
    elsif exists(select from hub_private.metric_memberships m where m.account_id=actor
        and (m.app,m.role) in (('lyvra','gestora'),('sterya','gestor'))) then
      access_level:='manager';
    elsif exists(select from hub_private.metric_memberships m where m.account_id=actor
        and m.app='avera' and m.role='leader') then
      access_level:='leader';
    end if;
  end if;
  if access_level is null then
    raise exception using errcode='PT403',message='Sua conta não tem acesso às métricas.';
  end if;
  if p_month is null then return jsonb_build_object('access',access_level); end if;
  if p_month < date '2020-01-01' or p_month >= date '2100-01-01' or extract(day from p_month)<>1 then
    raise exception using errcode='PT400',message='Escolha um mês válido.';
  end if;
  start_at:=p_month::timestamp at time zone 'America/Sao_Paulo';
  end_at:=(p_month+interval '1 month') at time zone 'America/Sao_Paulo';

  select coalesce(jsonb_agg(jsonb_build_object('account',m.account_id,'name',m.display_name,
    'app',m.app,'subject',m.subject,'nativeUnit',m.native_unit,'unit',m.unit,'unitName',m.unit_name)
    order by m.display_name,m.app,m.unit),'[]') into roster
  from hub_private.metric_memberships m
  where m.company_id=company and (
    access_level in ('ceo','support') or exists (
      select from hub_private.metric_memberships lead where lead.account_id=actor
        and lead.unit=m.unit and (
          (lead.app,lead.role) in (('lyvra','gestora'),('sterya','gestor'))
          or (lead.app='avera' and lead.role='leader' and m.app=lead.app)
          or (access_level='manager' and lead.app='mentoria' and m.app='mentoria')
        )
    )
  );

  select coalesce(jsonb_object_agg(d.app,jsonb_build_object('apiKey',d.api_key,'token',v.decrypted_secret)),'{}')
    into connections from hub_private.legacy_directory_connections d
    join vault.decrypted_secrets v on v.id=d.secret_id
    where exists(select from jsonb_array_elements(roster) x where x->>'app'=d.app);

  with local_actions as (
    select 'central' as app,e.actor_id as subject,coalesce(b.legacy_unit,t.unidade) as unit,e.created_at,
      case e.action when 'created' then 'Chamado aberto' when 'reply' then 'Resposta enviada'
        when 'cancel' then 'Chamado cancelado' when 'complete' then 'Chamado concluído'
        when 'approve' then 'Chamado aprovado' when 'triage' then 'Triagem realizada'
        when 'start' then 'Atendimento iniciado' end as action
    from public.central_suporte_events e join public.suporte_tickets t on t.id=e.ticket_id
    left join hub_private.company_branches b on b.id=t.hub_branch_id and b.company_id=company
    where e.created_at>=start_at and e.created_at<end_at and (t.hub_company_id is null or t.hub_company_id=company)
    union all
    select 'mentoria',h.alterado_por,'mentoria',h.created_at,
      case h.acao when 'criado' then 'Cobrança criada' when 'atualizado' then 'Cobrança atualizada'
        when 'excluido' then 'Cobrança excluída' end
      from public.financeiro_cobrancas_historico h
      where h.created_at>=start_at and h.created_at<end_at and h.origem='gestao'
  ), grouped as (
    select app,subject,unit,action,(created_at at time zone 'America/Sao_Paulo')::date as day,
      count(*) as count,max(created_at) as "lastAt"
      from local_actions e where e.action is not null and exists (
        select from jsonb_array_elements(roster) x where x->>'app'=e.app
          and x->>'subject'=e.subject::text and x->>'unit'=e.unit
      ) group by 1,2,3,4,5
  ) select coalesce(jsonb_agg(to_jsonb(g)),'[]') into events from grouped g;
  return jsonb_build_object('access',access_level,'roster',roster,'connections',connections,'events',events);
end;
$$;
revoke all on function public.hub_metrics_context(text,text,date) from public,anon,authenticated;
grant execute on function public.hub_metrics_context(text,text,date) to service_role;
notify pgrst,'reload schema';
