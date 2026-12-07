set local lock_timeout = '4s';

alter table hub_private.central_ticket_entries drop constraint if exists central_ticket_entries_role_check;
alter table hub_private.central_ticket_entries add constraint central_ticket_entries_role_check
  check (role in ('support', 'approver', 'requester'));
alter table hub_private.central_ticket_sessions drop constraint if exists central_ticket_sessions_role_check;
alter table hub_private.central_ticket_sessions add constraint central_ticket_sessions_role_check
  check (role in ('support', 'approver', 'requester'));

create or replace function hub_private.central_ticket_actor(p_session_hash text)
returns table(subject uuid, role text, expires_at timestamptz)
language sql stable security invoker set search_path = '' as $function$
  select g.subject, native.role, s.expires_at
  from hub_private.sessions s
    join hub_private.accounts a on a.id = s.account_id
    join hub_private.grants g on g.account_id = a.id and g.app in ('central', 'mentoria')
    cross join lateral (select public.central_suporte_role(g.subject) as role) native
  where s.token_hash = p_session_hash and s.expires_at > statement_timestamp()
    and a.enabled and a.password_hash is not null
    and (
      (g.app = 'central' and g.role = native.role and
        (g.role = 'requester' or
          (g.role in ('support', 'approver') and g.units @> array['salto','sorocaba','mentoria','outra']
            and (g.role <> 'support' or (hub_private.profile(a.id)->>'isSupport')::boolean is true))))
      or (g.app = 'mentoria' and 'mentoria' = any(g.units) and native.role = 'requester')
    )
  order by (g.app = 'central') desc
  limit 1
$function$;
