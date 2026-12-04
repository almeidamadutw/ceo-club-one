set local lock_timeout = '4s';

create table if not exists hub_private.central_ticket_entries (
  code_hash text primary key check (code_hash ~ '^[a-f0-9]{64}$'),
  session_hash text not null references hub_private.sessions(token_hash) on delete cascade,
  subject uuid not null,
  role text not null check (role in ('support','approver')),
  expires_at timestamptz not null
);
create index if not exists central_ticket_entries_session on hub_private.central_ticket_entries(session_hash);
create index if not exists central_ticket_entries_expiry on hub_private.central_ticket_entries(expires_at);
create table if not exists hub_private.central_ticket_sessions (
  local_hash text primary key check (local_hash ~ '^[a-f0-9]{64}$'),
  session_hash text not null references hub_private.sessions(token_hash) on delete cascade,
  subject uuid not null,
  role text not null check (role in ('support','approver')),
  expires_at timestamptz not null
);
create index if not exists central_ticket_sessions_parent on hub_private.central_ticket_sessions(session_hash);
create index if not exists central_ticket_sessions_expiry on hub_private.central_ticket_sessions(expires_at);

alter table hub_private.central_ticket_entries enable row level security;
alter table hub_private.central_ticket_sessions enable row level security;
revoke all on hub_private.central_ticket_entries, hub_private.central_ticket_sessions from public,anon,authenticated,service_role;
grant select,insert,delete on hub_private.central_ticket_entries, hub_private.central_ticket_sessions to service_role;

-- Always re-resolve the native subject and current native role. The calling browser cannot select an actor.
create or replace function hub_private.central_ticket_actor(p_session_hash text)
returns table(subject uuid, role text, expires_at timestamptz)
language sql stable security invoker set search_path='' as $$
  select g.subject,g.role,s.expires_at
  from hub_private.sessions s join hub_private.accounts a on a.id=s.account_id
    join hub_private.grants g on g.account_id=a.id and g.app='central'
  where s.token_hash=p_session_hash and s.expires_at>statement_timestamp()
    and a.enabled and a.password_hash is not null
    and g.role in ('support','approver') and g.role=public.central_suporte_role(g.subject)
    and g.units @> array['salto','sorocaba','mentoria','outra']
    and (g.role<>'support' or (hub_private.profile(a.id)->>'isSupport')::boolean is true)
$$;
create or replace function public.hub_central_ticket_role(p_session_hash text)
returns text language sql stable security invoker set search_path='' as $$
  select a.role from hub_private.central_ticket_actor(p_session_hash) a
$$;
create or replace function public.hub_issue_central_ticket_entry(p_session_hash text,p_code_hash text)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
  actor record;
  deadline timestamptz;
begin
  if p_code_hash is null or p_code_hash !~ '^[a-f0-9]{64}$' or p_code_hash=p_session_hash then
    raise exception using errcode='PT400',message='Código de entrada inválido.';
  end if;
  select * into actor from hub_private.central_ticket_actor(p_session_hash);
  if not found then raise exception using errcode='PT403',message='Sem acesso à fila da Central.'; end if;
  deadline := least(actor.expires_at,clock_timestamp()+interval '60 seconds');
  delete from hub_private.central_ticket_entries where expires_at<=statement_timestamp();
  delete from hub_private.central_ticket_sessions where expires_at<=statement_timestamp();
  insert into hub_private.central_ticket_entries(code_hash,session_hash,subject,role,expires_at)
    values(p_code_hash,p_session_hash,actor.subject,actor.role,deadline);
  return jsonb_build_object('expiresAt',deadline);
exception
  when unique_violation then raise exception using errcode='PT409',message='Inicie uma nova entrada na Central.';
  when foreign_key_violation then raise exception using errcode='PT401',message='A sessão do Hub foi encerrada.';
end
$$;
create or replace function public.hub_exchange_central_ticket_entry(p_code_hash text,p_local_hash text)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
  entry hub_private.central_ticket_entries%rowtype;
  actor record;
  deadline timestamptz;
begin
  if p_local_hash is null or p_local_hash !~ '^[a-f0-9]{64}$' or p_local_hash=p_code_hash then
    raise exception using errcode='PT400',message='Sessão da Central inválida.';
  end if;
  delete from hub_private.central_ticket_entries where code_hash=p_code_hash and expires_at>clock_timestamp()
    returning * into entry;
  if not found then raise exception using errcode='PT401',message='Entrada inválida ou expirada. Abra a Central pelo Hub.'; end if;
  select * into actor from hub_private.central_ticket_actor(entry.session_hash)
    where subject=entry.subject and role=entry.role;
  if not found then raise exception using errcode='PT401',message='A permissão de entrada na Central foi encerrada.'; end if;
  if p_local_hash=entry.session_hash then raise exception using errcode='PT400',message='Sessão da Central inválida.'; end if;
  deadline := least(actor.expires_at,clock_timestamp()+interval '30 minutes');
  insert into hub_private.central_ticket_sessions(local_hash,session_hash,subject,role,expires_at)
    values(p_local_hash,entry.session_hash,actor.subject,actor.role,deadline);
  return jsonb_build_object('userId',actor.subject,'role',actor.role,'expiresAt',deadline);
exception
  when unique_violation then raise exception using errcode='PT409',message='Inicie uma nova entrada na Central.';
  when foreign_key_violation then raise exception using errcode='PT401',message='A sessão do Hub foi encerrada.';
end
$$;
create or replace function public.hub_resolve_central_ticket_session(p_local_hash text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare identity jsonb;
begin
  select jsonb_build_object('userId',actor.subject,'role',actor.role) into identity
    from hub_private.central_ticket_sessions s cross join lateral hub_private.central_ticket_actor(s.session_hash) actor
    where s.local_hash=p_local_hash and s.expires_at>statement_timestamp() and s.subject=actor.subject and s.role=actor.role;
  if identity is null then raise exception using errcode='PT401',message='A sessão da Central foi encerrada. Entre novamente pelo Hub.'; end if;
  return identity;
end
$$;

revoke all on function hub_private.central_ticket_actor(text),public.hub_central_ticket_role(text),
  public.hub_issue_central_ticket_entry(text,text),public.hub_exchange_central_ticket_entry(text,text),
  public.hub_resolve_central_ticket_session(text) from public,anon,authenticated;
grant execute on function hub_private.central_ticket_actor(text),public.hub_central_ticket_role(text),
  public.hub_issue_central_ticket_entry(text,text),public.hub_exchange_central_ticket_entry(text,text),
  public.hub_resolve_central_ticket_session(text) to service_role;
