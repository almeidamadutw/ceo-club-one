-- Mentoria keeps immutable staff events independently of the current contents
-- of a course, calendar or folder. No learner identities or free text.
set local lock_timeout = '3s';

create table if not exists hub_private.mentoria_activity (
  subject uuid not null,
  created_at timestamptz not null,
  area text not null,
  action text not null,
  transaction_id bigint
);
alter table hub_private.mentoria_activity enable row level security;
revoke all on hub_private.mentoria_activity from public,anon,authenticated,service_role;
create index if not exists mentoria_activity_period on hub_private.mentoria_activity (created_at,subject);
-- A bulk release or reorder is one command of each type.
create unique index if not exists mentoria_activity_command
  on hub_private.mentoria_activity (transaction_id,subject,area,action) where transaction_id is not null;

create or replace function hub_private.capture_mentoria_activity()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  label text;
begin
  if actor is null or not exists (
    select from public.profiles p
    where p.id=actor and p.role in ('mentor','financeiro')
      and lower(p.status)='ativo' and p.excluido_em is null
  ) then return null; end if;
  -- Don't turn cascades from e.g. deleting a module into manual work.
  if pg_trigger_depth()>1 then return null; end if;
  label:=case tg_op when 'INSERT' then tg_argv[1] when 'UPDATE' then tg_argv[2] else tg_argv[3] end;
  if label is null or label='' then return null; end if;
  if tg_op='UPDATE' then
    if tg_table_name='simulado_respostas' then
      if new.feedback_mentor is not distinct from old.feedback_mentor then return null; end if;
    elsif tg_table_name='modulo_liberacoes_mentorados' then
      if new.liberado is distinct from old.liberado then
        label:=case when new.liberado then 'Módulo liberado' else 'Liberação de módulo retirada' end;
      end if;
    elsif tg_table_name='agenda_eventos' then
      if old.status is distinct from new.status then label:='Status de compromisso alterado';
      elsif (new.data,new.horario) is distinct from (old.data,old.horario) then label:='Compromisso reagendado'; end if;
    elsif tg_table_name='simulado_tentativas' then
      if new.corrigido_em is null or old.corrigido_em is not distinct from new.corrigido_em then return null; end if;
    end if;
    if (to_jsonb(old)-'updated_at')=(to_jsonb(new)-'updated_at') then return null; end if;
  end if;
  insert into hub_private.mentoria_activity(subject,created_at,area,action,transaction_id)
    values(actor,statement_timestamp(),tg_argv[0],label,pg_current_xact_id()::text::bigint)
    on conflict do nothing;
  return null;
end;
$$;
revoke all on function hub_private.capture_mentoria_activity() from public,anon,authenticated,service_role;

do $$
declare r record;
begin
  for r in select * from (values
    ('agenda_eventos','Agenda','Compromisso criado','Compromisso atualizado','Compromisso excluído'),
    ('biblioteca_arquivos','Biblioteca','Arquivo adicionado','Arquivo atualizado','Arquivo excluído'),
    ('biblioteca_pastas','Biblioteca','Pasta criada','Pasta atualizada','Pasta excluída'),
    ('modulos','Conteúdo','Módulo criado','Módulo atualizado','Módulo excluído'),
    ('aulas','Conteúdo','Aula criada','Aula atualizada','Aula excluída'),
    ('materiais_aula','Conteúdo','Material de aula incluído','Material de aula atualizado','Material de aula excluído'),
    ('modulo_liberacoes_mentorados','Acompanhamento','Liberação de módulo configurada','Liberação de módulo ajustada','Liberação de módulo retirada'),
    ('modulo_atividades_mentorados','Acompanhamento','Atividade atribuída','Atividade acompanhada','Atividade retirada'),
    ('simulados','Simulados','Simulado criado','Simulado atualizado','Simulado excluído'),
    ('simulado_tentativas','Simulados','','Simulado corrigido',''),
    ('simulado_respostas','Simulados','','Feedback de simulado registrado','')
  ) v(rel,area,created,edited,removed) loop
    execute format('create or replace trigger hub_mentoria_action after insert or update or delete on public.%I
      for each row execute function hub_private.capture_mentoria_activity(%L,%L,%L,%L)',
      r.rel,r.area,r.created,r.edited,r.removed);
  end loop;
end;
$$;

-- Recover only dated creations with a known staff author. Mark the seed once
-- so subsequent applications cannot count a new record a second time.
create table if not exists hub_private.mentoria_activity_seed (
  singleton boolean primary key check(singleton)
);
alter table hub_private.mentoria_activity_seed enable row level security;
revoke all on hub_private.mentoria_activity_seed from public,anon,authenticated,service_role;
with first_run as (
  insert into hub_private.mentoria_activity_seed values(true) on conflict do nothing returning singleton
), history(actor,stamp,area,action) as (
  select criado_por,created_at,'Agenda','Compromisso criado' from public.agenda_eventos
  union all select criado_por,created_at,'Biblioteca','Arquivo adicionado' from public.biblioteca_arquivos
  union all select criada_por,created_at,'Biblioteca','Pasta criada' from public.biblioteca_pastas
  union all select criado_por,created_at,'Conteúdo','Módulo criado' from public.modulos
  union all select criado_por,created_at,'Simulados','Simulado criado' from public.simulados
)
insert into hub_private.mentoria_activity(subject,created_at,area,action)
select h.actor,h.stamp,h.area,h.action from history h join public.profiles p on p.id=h.actor
cross join first_run where h.stamp is not null and p.role in ('mentor','financeiro')
  and lower(p.status)='ativo' and p.excluido_em is null;

create or replace function public.hub_metrics_context(
  p_session_hash text,p_native_hash text,p_month date
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  company uuid;
  actor uuid;
  access_level text;
  interim_end timestamptz;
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
    select i.expires_at into interim_end from hub_private.metric_interim_managers i
      where i.account_id=actor and i.expires_at>statement_timestamp()
      and exists(select from hub_private.metric_memberships m where m.account_id=actor
        and m.app='nezva' and m.role='admin' and m.subject=i.subject);
    if (hub_private.profile(actor)->>'isSupport')::boolean then
      access_level:='support';
    elsif exists(select from hub_private.grants g join hub_private.metrics_ceo c on c.subject=g.subject
        where g.account_id=actor and g.app='central' and g.role='approver'
          and public.central_suporte_role(g.subject)='approver') then
      access_level:='ceo';
    elsif interim_end is not null or exists(select from hub_private.metric_memberships m where m.account_id=actor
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
  if p_month is null then return jsonb_build_object('access',access_level,'expiresAt',interim_end,'checkedAt',statement_timestamp()); end if;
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
          or (interim_end is not null and lead.app='nezva' and lead.role='admin')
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
      'Chamados' as area, null::text as outcome,
      case e.action when 'created' then 'Chamado aberto' when 'reply' then 'Resposta enviada'
        when 'cancel' then 'Chamado cancelado' when 'complete' then 'Chamado concluído'
        when 'approve' then 'Chamado aprovado' when 'triage' then 'Triagem realizada'
        when 'start' then 'Atendimento iniciado' end as action
    from public.central_suporte_events e join public.suporte_tickets t on t.id=e.ticket_id
    left join hub_private.company_branches b on b.id=t.hub_branch_id and b.company_id=company
    where e.created_at>=start_at and e.created_at<end_at and (t.hub_company_id is null or t.hub_company_id=company)
    union all
    select 'mentoria',h.alterado_por,'mentoria',h.created_at,'Cobranças',
      case h.status_novo when 'Pago' then 'pagamento' when 'Cancelado' then 'cancelada'
        when 'Pendente' then 'pendente' when 'Atrasado' then 'atrasado' end,
      case h.acao when 'criado' then 'Cobrança criada' when 'atualizado' then 'Cobrança atualizada'
        when 'excluido' then 'Cobrança excluída' end
    from public.financeiro_cobrancas_historico h
    where h.created_at>=start_at and h.created_at<end_at and h.origem='gestao'
    union all
    select 'mentoria',h.subject,'mentoria',h.created_at,h.area,null,h.action
    from hub_private.mentoria_activity h where h.created_at>=start_at and h.created_at<end_at
  ), grouped as (
    select app,subject,unit,action,area,outcome,(created_at at time zone 'America/Sao_Paulo')::date as day,
      count(*) as count,max(created_at) as "lastAt"
      from local_actions e where e.action is not null and exists (
        select from jsonb_array_elements(roster) x where x->>'app'=e.app
          and x->>'subject'=e.subject::text and x->>'unit'=e.unit
      ) group by 1,2,3,4,5,6,7
  ) select coalesce(jsonb_agg(jsonb_strip_nulls(to_jsonb(g)) order by day,app,subject,unit,action,outcome),'[]') into events from grouped g;
  return jsonb_build_object('access',access_level,'expiresAt',interim_end,'checkedAt',statement_timestamp(),'roster',roster,'connections',connections,'events',events);
end;
$$;
revoke all on function public.hub_metrics_context(text,text,date) from public,anon,authenticated;
grant execute on function public.hub_metrics_context(text,text,date) to service_role;
notify pgrst,'reload schema';
