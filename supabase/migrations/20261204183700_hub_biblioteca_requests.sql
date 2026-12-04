create table if not exists hub_private.biblioteca_requests (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  session_hash text not null references hub_private.sessions(token_hash) on delete cascade,
  resource text not null check (resource in ('files', 'folders')),
  verb text not null check (verb in ('GET', 'POST', 'PATCH', 'PUT', 'DELETE')),
  expires_at timestamptz not null
);
create index if not exists hub_biblioteca_requests_expire on hub_private.biblioteca_requests(expires_at);
create index if not exists hub_biblioteca_requests_session on hub_private.biblioteca_requests(session_hash);
alter table hub_private.biblioteca_requests enable row level security;
revoke all on hub_private.biblioteca_requests from public, anon, authenticated, service_role;

create or replace function hub_private.biblioteca_actor(p_session_hash text)
returns uuid language plpgsql stable security invoker set search_path = ''
as $function$
declare
  account uuid := hub_private.current_account(p_session_hash);
  actor uuid;
begin
  if (hub_private.profile(account)->>'isSupport')::boolean is distinct from true then
    raise exception using errcode = 'PT403', message = 'Somente o suporte pode administrar a Biblioteca da Mentoria.';
  end if;
  select subject into actor from hub_private.grants
    where account_id = account and app = 'central' and role = 'support' and 'mentoria' = any(units);
  if actor is null then
    raise exception using errcode = 'PT403', message = 'A Biblioteca da Mentoria está fora do seu acesso.';
  end if;
  return actor;
end;
$function$;
revoke all on function hub_private.biblioteca_actor(text) from public, anon, authenticated, service_role;

create or replace function public.hub_issue_biblioteca_request(
  p_session_hash text, p_token_hash text, p_resource text, p_verb text
) returns boolean language plpgsql security definer set search_path = ''
as $function$
begin
  perform hub_private.biblioteca_actor(p_session_hash);
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
     or p_resource is null or p_resource not in ('files', 'folders')
     or p_verb is null or p_verb not in ('GET', 'POST', 'PATCH', 'PUT', 'DELETE')
     or (p_resource = 'folders' and p_verb in ('GET', 'PUT')) then
    raise exception using errcode = 'PT400', message = 'Operação da Biblioteca inválida.';
  end if;
  delete from hub_private.biblioteca_requests where expires_at <= statement_timestamp();
  insert into hub_private.biblioteca_requests(token_hash, session_hash, resource, verb, expires_at)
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
begin
  delete from hub_private.biblioteca_requests
    where token_hash = p_token_hash and resource = p_resource and verb = p_verb and expires_at > statement_timestamp()
    returning session_hash into session;
  if session is null then
    raise exception using errcode = 'PT401', message = 'Solicitação da Biblioteca expirada ou inválida.';
  end if;
  return hub_private.biblioteca_actor(session);
end;
$function$;

revoke all on function public.hub_issue_biblioteca_request(text,text,text,text),
  public.hub_consume_biblioteca_request(text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.hub_issue_biblioteca_request(text,text,text,text),
  public.hub_consume_biblioteca_request(text,text,text) to service_role;
