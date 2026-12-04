set local lock_timeout = '4s';
-- Install alongside the existing Central de Suporte in the ceo-club database.
alter table public.suporte_tickets add column if not exists hub_login_alvo text
  check (hub_login_alvo is null or (
    sistema = 'cc-one' and hub_login_alvo ~ '^[a-z0-9][a-z0-9._-]{0,47}@ceoclubhub$'
  ));

create or replace function public.hub_create_access_ticket(
  p_actor_id uuid, p_sistema text, p_unidade text, p_categoria text, p_assunto text,
  p_mensagem text, p_nome text, p_email text, p_rate_bucket text, p_idempotencia uuid,
  p_login_alvo text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  target text := lower(btrim(p_login_alvo));
  created_id uuid;
  stored_target text;
begin
  if p_sistema is distinct from 'cc-one' or p_categoria is null or p_categoria not in
    ('acesso','ativacao_acesso','desativacao_acesso','alteracao_senha','codigo','troca_perfil')
    or p_idempotencia is null or target is null or target !~ '^[a-z0-9][a-z0-9._-]{0,47}@ceoclubhub$' then
    raise exception using errcode='PT400', message='Confira o login do Hub e o tipo do chamado.';
  end if;

  created_id := public.central_suporte_create(p_actor_id,p_sistema,p_unidade,p_categoria,
    p_assunto,p_mensagem,p_nome,p_email,p_rate_bucket,p_idempotencia,null);
  select hub_login_alvo into stored_target from public.suporte_tickets where id=created_id for update;
  if stored_target is not null and stored_target <> target then
    raise exception using errcode='PT409', message='Este envio já foi utilizado para outro login.';
  end if;
  update public.suporte_tickets set hub_login_alvo=target where id=created_id and hub_login_alvo is null;
  return created_id;
end;
$$;
revoke all on function public.hub_create_access_ticket(uuid,text,text,text,text,text,text,text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.hub_create_access_ticket(uuid,text,text,text,text,text,text,text,text,uuid,text) to service_role;

-- Each ticket permits exactly one transaction, including reissuing a code.
create table if not exists hub_private.ticket_executions (
  ticket_id uuid primary key references public.suporte_tickets(id),
  account_id uuid not null references hub_private.accounts(id),
  operation text not null,
  created_at timestamptz not null default now()
);
alter table hub_private.ticket_executions enable row level security;
revoke all on hub_private.ticket_executions from public,anon,authenticated,service_role;

create or replace function hub_private.consume_ticket(
  p_ticket_id text, p_actor_id uuid, p_action text, p_username text, p_requested jsonb
) returns void language plpgsql security definer set search_path = '' as $$
declare
  ticket public.suporte_tickets%rowtype;
  actor_profile uuid;
  operation_id uuid := gen_random_uuid();
  operation text;
  allowed_categories text[];
begin
  select g.subject into actor_profile from hub_private.grants g
    join hub_private.accounts a on a.id=g.account_id
    where g.account_id=p_actor_id and g.app='central' and a.is_support and a.enabled;
  if actor_profile is null or public.central_suporte_role(actor_profile) is distinct from 'support' then
    raise exception using errcode='PT403',message='Vincule o perfil autorizado da Central ao login de suporte.';
  end if;
  if p_ticket_id is null or p_ticket_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception using errcode='PT400',message='Selecione um chamado válido da Central.';
  end if;
  select * into ticket from public.suporte_tickets where id=p_ticket_id::uuid for update;
  if not found or ticket.sistema is distinct from 'cc-one' or ticket.etapa is distinct from 'em_execucao'
    or ticket.hub_login_alvo is null or ticket.hub_login_alvo is distinct from p_username
    or ticket.encaminhado_por_id is null or ticket.encaminhado_para_id is null
    or ticket.aprovador_id is distinct from ticket.encaminhado_para_id
    or ticket.aprovador_id = ticket.encaminhado_por_id or ticket.decidido_em is null then
    raise exception using errcode='PT403',message='O chamado deste login precisa da aprovação da Dra. e estar em execução.';
  end if;

  case p_action
    when 'create' then
      operation := 'account.create'; allowed_categories := array['acesso'];
    when 'issue-code' then
      operation := 'account.code';
      allowed_categories := case p_requested->>'purpose' when 'activate' then array['ativacao_acesso','codigo']
        when 'reset' then array['alteracao_senha','codigo'] end;
    when 'update-access' then
      operation := 'account.update'; allowed_categories := case when p_requested->'enabled'='false'::jsonb
        then array['desativacao_acesso'] else array['troca_perfil','ativacao_acesso'] end;
    else raise exception using errcode='PT400',message='Operação desconhecida.';
  end case;
  if (ticket.categoria=any(allowed_categories)) is not true then
    raise exception using errcode='PT403',message='O tipo de chamado precisa corresponder à operação.';
  end if;
  if p_action in ('issue-code','create') and (p_requested->'identityConfirmed') is distinct from 'true'::jsonb then
    raise exception using errcode='PT403',message='Confirme a identidade antes de emitir o código.';
  end if;
  -- A ticket for one clinic can only authorize assignments within that clinic.
  -- 'mentoria' is the Central's organization-wide scope for a Hub ticket.
  if p_action in ('create','update-access') and ticket.unidade is distinct from 'mentoria' and
    (ticket.unidade is null or ticket.unidade not in ('sorocaba','salto') or exists (
      select from jsonb_array_elements(p_requested->'grants') g
      where jsonb_array_length(g->'units')=0 or exists (
        select from jsonb_array_elements_text(g->'units') as u(label) where lower(u.label) <> ticket.unidade)
    ) or exists (
      select from hub_private.grants g join hub_private.accounts a on a.id=g.account_id
      where a.username=p_username and (cardinality(g.units)=0 or exists (
        select from unnest(g.units) as u(label) where lower(u.label) <> ticket.unidade))
    )) then
    raise exception using errcode='PT403',message='O chamado deve abranger todas as unidades deste acesso.';
  end if;
  insert into hub_private.ticket_executions(ticket_id,account_id,operation) values(ticket.id,p_actor_id,p_action)
    on conflict do nothing;
  if not found then raise exception using errcode='PT409',message='Este chamado já foi executado.'; end if;
  perform public.central_support_admin_claim(operation_id,ticket.id,actor_profile,'cc-one',ticket.unidade,operation,p_username);
  if not public.central_support_admin_finish(operation_id,actor_profile,'succeeded') then
    raise exception using errcode='PT409',message='Não foi possível registrar a execução do chamado.';
  end if;
end;
$$;
revoke all on function hub_private.consume_ticket(text,uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function hub_private.consume_ticket(text,uuid,text,text,jsonb) to service_role;

create or replace function public.hub_list_central_profiles()
returns table (id uuid, name text, email text, role text)
language sql stable security invoker set search_path='' as $$
  select p.id, p.nome::text, p.email::text, r.role
  from public.profiles p
  cross join lateral (select public.central_suporte_role(p.id) as role) r
  where r.role is not null order by p.nome nulls last,p.id limit 1000;
$$;
revoke all on function public.hub_list_central_profiles() from public,anon,authenticated;
grant execute on function public.hub_list_central_profiles() to service_role;
