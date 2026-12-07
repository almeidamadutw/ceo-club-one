set local lock_timeout = '4s';

create table if not exists hub_private.mentoria_native_entries (
  code_hash text primary key check (code_hash ~ '^[a-f0-9]{64}$'),
  state_hash text not null check (state_hash ~ '^[a-f0-9]{64}$'),
  native_session uuid not null,
  subject uuid not null,
  native_expiry timestamptz not null,
  expires_at timestamptz not null
);
create index if not exists mentoria_native_entries_expiry on hub_private.mentoria_native_entries(expires_at);
create table if not exists hub_private.mentoria_native_sessions (
  token_hash text primary key check (token_hash ~ '^[a-f0-9]{64}$'),
  native_session uuid not null,
  subject uuid not null,
  expires_at timestamptz not null
);
create index if not exists mentoria_native_sessions_expiry on hub_private.mentoria_native_sessions(expires_at);
alter table hub_private.mentoria_native_entries enable row level security;
alter table hub_private.mentoria_native_sessions enable row level security;
revoke all on hub_private.mentoria_native_entries, hub_private.mentoria_native_sessions from public, anon, authenticated, service_role;

create or replace function hub_private.mentoria_native_actor(p_session uuid, p_subject uuid, p_expiry timestamptz)
returns table (subject uuid, role text, can_operate boolean, expires_at timestamptz)
language sql stable security invoker set search_path = ''
as $function$
  select p.id, native.role,
    lower(trim(p.role)) = 'suporte' or coalesce(p.acesso_suporte, false),
    least(p_expiry, s.not_after)
  from auth.sessions s
  join public.profiles p on p.id = s.user_id
  cross join lateral (select public.central_suporte_role(p.id) role) native
  where s.id = p_session and s.user_id = p_subject
    and p_expiry > statement_timestamp()
    and (s.not_after is null or s.not_after > statement_timestamp())
    and native.role in ('support', 'approver', 'requester')
$function$;

create or replace function hub_private.mentoria_actor_for_token(p_token_hash text)
returns table (subject uuid, role text, can_operate boolean, expires_at timestamptz)
language sql stable security invoker set search_path = ''
as $function$
  select actor.*
  from hub_private.mentoria_native_sessions s
  cross join lateral hub_private.mentoria_native_actor(s.native_session, s.subject, s.expires_at) actor
  where s.token_hash = p_token_hash
$function$;

create or replace function public.hub_issue_mentoria_requester_entry(
  p_native_session uuid, p_subject uuid, p_native_expiry timestamptz, p_code_hash text, p_state_hash text
)
returns void language plpgsql security definer set search_path = ''
as $function$
declare actor record;
begin
  if p_code_hash is null or p_code_hash !~ '^[a-f0-9]{64}$' or
     p_state_hash is null or p_state_hash !~ '^[a-f0-9]{64}$' or p_code_hash = p_state_hash then
    raise exception using errcode = 'PT400', message = 'Entrada da Central inválida.';
  end if;
  select * into actor from hub_private.mentoria_native_actor(p_native_session, p_subject, p_native_expiry);
  if not found or p_native_expiry > statement_timestamp() + interval '1 day' then
    raise exception using errcode = 'PT401', message = 'A sessão da Mentoria expirou.';
  end if;

  delete from hub_private.mentoria_native_entries where expires_at <= statement_timestamp();
  delete from hub_private.mentoria_native_sessions where expires_at <= statement_timestamp();
  insert into hub_private.mentoria_native_entries(code_hash, state_hash, native_session, subject, native_expiry, expires_at)
  values (p_code_hash, p_state_hash, p_native_session, actor.subject, actor.expires_at,
    least(actor.expires_at, statement_timestamp() + interval '60 seconds'));
end;
$function$;

create or replace function public.hub_exchange_mentoria_requester_entry(p_code_hash text, p_state_hash text, p_token_hash text)
returns void language plpgsql security definer set search_path = ''
as $function$
declare
  entry hub_private.mentoria_native_entries%rowtype;
  actor record;
begin
  if p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$'
    or p_token_hash = p_code_hash or p_token_hash = p_state_hash then
    raise exception using errcode = 'PT400', message = 'Sessão da Central inválida.';
  end if;
  delete from hub_private.mentoria_native_entries
  where code_hash = p_code_hash and state_hash = p_state_hash and expires_at > statement_timestamp()
  returning * into entry;
  if not found then
    raise exception using errcode = 'PT401', message = 'A entrada pela Mentoria expirou. Entre novamente.';
  end if;
  select * into actor from hub_private.mentoria_native_actor(entry.native_session, entry.subject, entry.native_expiry);
  if not found then
    raise exception using errcode = 'PT401', message = 'A sessão da Mentoria expirou.';
  end if;
  insert into hub_private.mentoria_native_sessions(token_hash, native_session, subject, expires_at)
  values (p_token_hash, entry.native_session, actor.subject, least(actor.expires_at, statement_timestamp() + interval '30 minutes'));
end;
$function$;

create or replace function public.hub_resolve_mentoria_requester_session(p_token_hash text)
returns jsonb language plpgsql stable security definer set search_path = ''
as $function$
declare identity jsonb;
begin
  select jsonb_build_object('userId',actor.subject,'role',actor.role,'canOperateMentoria',actor.can_operate)
    into identity from hub_private.mentoria_actor_for_token(p_token_hash) actor;
  if identity is null then
    raise exception using errcode = 'PT401', message = 'A sessão da Mentoria expirou. Entre novamente.';
  end if;
  return identity;
end;
$function$;

create or replace function public.hub_revoke_mentoria_requester_session(p_token_hash text)
returns void language sql security definer set search_path = ''
as $function$
  delete from hub_private.mentoria_native_sessions where token_hash = p_token_hash
$function$;

create or replace function public.hub_resolve_central_ticket_session(p_local_hash text)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $function$
declare identity jsonb;
begin
  select jsonb_build_object('userId',actor.subject,'role',actor.role) into identity
    from hub_private.central_ticket_sessions s cross join lateral hub_private.central_ticket_actor(s.session_hash) actor
    where s.local_hash=p_local_hash and s.expires_at>statement_timestamp() and s.subject=actor.subject and s.role=actor.role;
  if identity is not null then return identity; end if;
  return public.hub_resolve_mentoria_requester_session(p_local_hash);
end;
$function$;

revoke all on function hub_private.mentoria_native_actor(uuid,uuid,timestamptz),
  hub_private.mentoria_actor_for_token(text) from public, anon, authenticated, service_role;
revoke all on function public.hub_issue_mentoria_requester_entry(uuid,uuid,timestamptz,text,text),
  public.hub_exchange_mentoria_requester_entry(text,text,text),
  public.hub_resolve_mentoria_requester_session(text),
  public.hub_revoke_mentoria_requester_session(text),
  public.hub_resolve_central_ticket_session(text) from public, anon, authenticated;
grant execute on function public.hub_issue_mentoria_requester_entry(uuid,uuid,timestamptz,text,text),
  public.hub_exchange_mentoria_requester_entry(text,text,text),
  public.hub_resolve_mentoria_requester_session(text),
  public.hub_revoke_mentoria_requester_session(text),
  public.hub_resolve_central_ticket_session(text) to service_role;

create or replace function hub_private.mentoria_support_for_actor(actor uuid, p_action text, p_input jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  previous_claims text := current_setting('request.jwt.claims', true);
  previous_subject text := current_setting('request.jwt.claim.sub', true);
  selected public.financeiro_cobrancas%rowtype;
  adjustment uuid;
  due date;
  paid date;
  payment text;
  status text;
  reason text;
  result jsonb;
begin
  if p_action = 'logs' then
    return jsonb_build_object('logs', coalesce((
      select jsonb_agg(to_jsonb(item) order by item.created_at desc nulls last, item.id)
      from (
        select id, suporte_nome, suporte_email, acao, entidade, entidade_id, descricao, created_at
        from public.suporte_logs order by created_at desc nulls last, id limit 200
      ) item
    ), '[]'::jsonb));
  end if;

  -- Reuse native functions and the original adjustment trigger under the verified
  -- Mentoria identity. Scope the claims to this controlled operation only.
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', actor, 'role', 'authenticated')::text, true);
  if p_action = 'finance' then
    select jsonb_build_object(
      'canAdjust', public.pode_ajustar_financeiro(),
      'charges', coalesce((
        select jsonb_agg(to_jsonb(charge) || jsonb_build_object('mentorado_nome', p.nome, 'mentorado_email', p.email,
          'codigo_inscricao', p.codigo_inscricao) order by charge.data_vencimento, charge.parcela_atual, charge.id)
        from public.financeiro_listar_cobrancas_suporte() charge
        left join public.profiles p on p.id = charge.mentorado_id and p.excluido_em is null and p.role = 'mentorado'
      ), '[]'::jsonb),
      'history', coalesce((
        select jsonb_agg(to_jsonb(entry) order by entry.created_at desc, entry.id)
        from public.financeiro_listar_historico_suporte(30) entry
      ), '[]'::jsonb)
    ) into result;
  elsif p_action = 'finance-adjust' then
    if not public.pode_ajustar_financeiro() then
      raise exception using errcode = 'PT403', message = 'Seu perfil da Mentoria não tem permissão individual para ajustar cobranças.';
    end if;
    status := p_input->>'status';
    payment := nullif(p_input->>'paymentMethod', '');
    reason := trim(p_input->>'reason');
    if status is null or status not in ('Pago', 'Pendente', 'Atrasado', 'Cancelado')
      or (payment is not null and payment not in ('Crédito', 'Débito', 'Pix', 'Boleto', 'Dinheiro'))
      or reason is null or char_length(reason) not between 10 and 500
      or coalesce(p_input->>'dueDate', '') !~ '^\d{4}-\d{2}-\d{2}$'
      or (status = 'Pago' and coalesce(p_input->>'paidDate', '') !~ '^\d{4}-\d{2}-\d{2}$') then
      raise exception using errcode = 'PT400', message = 'Confira os dados e informe um motivo de 10 a 500 caracteres.';
    end if;
    begin
      due := (p_input->>'dueDate')::date;
      paid := case when status = 'Pago' then (p_input->>'paidDate')::date else null end;
      select * into selected from public.financeiro_cobrancas
      where id = (p_input->>'id')::uuid for update;
      if not found then
        raise exception using errcode = 'PT404', message = 'Cobrança não encontrada.';
      end if;
      if selected.updated_at is distinct from (p_input->>'version')::timestamptz then
        raise exception using errcode = 'PT409', message = 'A cobrança mudou desde a abertura. Atualize a lista antes de ajustar.';
      end if;
      if selected.data_vencimento is not distinct from due and selected.data_pagamento is not distinct from paid
        and selected.forma_pagamento is not distinct from payment and selected.status is not distinct from status then
        raise exception using errcode = 'PT400', message = 'Nenhuma alteração foi informada.';
      end if;
      insert into public.financeiro_ajustes_administrativos
        (cobranca_id, data_vencimento, data_pagamento, forma_pagamento, status, motivo, solicitado_por)
      values (selected.id, due, paid, payment, status, reason, actor) returning id into adjustment;
    exception
      when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
        raise exception using errcode = 'PT400', message = 'Confira o identificador e as datas da cobrança.';
      when insufficient_privilege then
        raise exception using errcode = 'PT403', message = 'Seu perfil da Mentoria não tem permissão individual para ajustar cobranças.';
    end;
    result := jsonb_build_object('id', adjustment);
  else
    raise exception using errcode = 'PT400', message = 'Operação da Mentoria inválida.';
  end if;
  perform set_config('request.jwt.claims', coalesce(previous_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(previous_subject, ''), true);
  return result;
end;
$function$;

create or replace function public.hub_mentoria_support(p_session_hash text, p_action text, p_input jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  account uuid := hub_private.current_account(p_session_hash);
  actor uuid;
begin
  select g.subject into actor from hub_private.grants g
  where g.account_id = account and g.app = 'central' and g.role = 'support' and 'mentoria' = any(g.units);
  if actor is null or (hub_private.profile(account)->>'isSupport')::boolean is distinct from true then
    raise exception using errcode = 'PT403', message = 'Seu perfil não tem acesso à operação de suporte da Mentoria.';
  end if;

  return hub_private.mentoria_support_for_actor(actor, p_action, p_input);
end;
$function$;

create or replace function public.hub_mentoria_legacy_support(p_token_hash text, p_action text, p_input jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare actor uuid;
begin
  select a.subject into actor from hub_private.mentoria_actor_for_token(p_token_hash) a where a.can_operate;
  if actor is null then
    raise exception using errcode = 'PT403', message = 'Seu perfil não tem acesso à operação de suporte da Mentoria.';
  end if;
  return hub_private.mentoria_support_for_actor(actor, p_action, p_input);
end;
$function$;

revoke all on function hub_private.mentoria_support_for_actor(uuid,text,jsonb) from public, anon, authenticated, service_role;
revoke all on function public.hub_mentoria_legacy_support(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.hub_mentoria_legacy_support(text,text,jsonb) to service_role;

create table if not exists hub_private.mentoria_biblioteca_requests (
  token_hash text primary key check (token_hash ~ '^[a-f0-9]{64}$'),
  session_hash text not null references hub_private.mentoria_native_sessions(token_hash) on delete cascade,
  resource text not null check (resource in ('files', 'folders')),
  verb text not null check (verb in ('GET', 'POST', 'PATCH', 'PUT', 'DELETE')),
  expires_at timestamptz not null
);
create index if not exists mentoria_biblioteca_requests_session on hub_private.mentoria_biblioteca_requests(session_hash);
create index if not exists mentoria_biblioteca_requests_expiry on hub_private.mentoria_biblioteca_requests(expires_at);
alter table hub_private.mentoria_biblioteca_requests enable row level security;
revoke all on hub_private.mentoria_biblioteca_requests from public, anon, authenticated, service_role;

create or replace function public.hub_issue_mentoria_biblioteca_request(
  p_session_hash text, p_token_hash text, p_resource text, p_verb text
) returns boolean language plpgsql security definer set search_path = ''
as $function$
begin
  if not exists (select 1 from hub_private.mentoria_actor_for_token(p_session_hash) a where a.can_operate) then
    raise exception using errcode = 'PT403', message = 'Seu perfil não tem acesso à Biblioteca da Mentoria.';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
     or p_resource is null or p_resource not in ('files', 'folders')
     or p_verb is null or p_verb not in ('GET', 'POST', 'PATCH', 'PUT', 'DELETE')
     or (p_resource = 'folders' and p_verb in ('GET', 'PUT')) then
    raise exception using errcode = 'PT400', message = 'Operação da Biblioteca inválida.';
  end if;
  delete from hub_private.mentoria_biblioteca_requests where expires_at <= statement_timestamp();
  insert into hub_private.mentoria_biblioteca_requests(token_hash, session_hash, resource, verb, expires_at)
  values (p_token_hash, p_session_hash, p_resource, p_verb, statement_timestamp() + interval '60 seconds');
  return true;
end;
$function$;

create or replace function public.hub_consume_biblioteca_request(
  p_token_hash text, p_resource text, p_verb text
) returns uuid language plpgsql security definer set search_path = ''
as $function$
declare
  session text;
  actor uuid;
begin
  delete from hub_private.biblioteca_requests
    where token_hash = p_token_hash and resource = p_resource and verb = p_verb and expires_at > statement_timestamp()
    returning session_hash into session;
  if found then
    return hub_private.biblioteca_actor(session);
  end if;
  delete from hub_private.mentoria_biblioteca_requests
    where token_hash = p_token_hash and resource = p_resource and verb = p_verb and expires_at > statement_timestamp()
    returning session_hash into session;
  if not found then
    raise exception using errcode = 'PT401', message = 'Solicitação da Biblioteca expirada ou inválida.';
  end if;
  select a.subject into actor from hub_private.mentoria_actor_for_token(session) a where a.can_operate;
  if actor is null then
    raise exception using errcode = 'PT403', message = 'Seu perfil não tem acesso à Biblioteca da Mentoria.';
  end if;
  return actor;
end;
$function$;

revoke all on function public.hub_issue_mentoria_biblioteca_request(text,text,text,text) from public, anon, authenticated;
grant execute on function public.hub_issue_mentoria_biblioteca_request(text,text,text,text) to service_role;
notify pgrst, 'reload schema';
