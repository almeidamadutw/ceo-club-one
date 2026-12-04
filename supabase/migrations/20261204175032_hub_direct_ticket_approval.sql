set local lock_timeout = '4s';

create or replace function hub_private.consume_ticket(
  p_ticket_id text, p_actor_id uuid, p_action text, p_username text, p_requested jsonb
) returns void language plpgsql security definer set search_path = '' as $$
declare
  ticket public.suporte_tickets%rowtype;
  resolved_id uuid;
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
  resolved_id := hub_private.resolve_ticket_reference(p_ticket_id);
  select * into ticket from public.suporte_tickets where id=resolved_id for update;
  if not found then
    raise exception using errcode='PT400',message='Não encontrei esse protocolo na Central de Suporte.';
  end if;
  if ticket.sistema is distinct from 'cc-one' then
    raise exception using errcode='PT403',message='Este chamado é de outro aplicativo. Use um chamado do CEO Club Hub.';
  end if;
  if ticket.hub_login_alvo is null then
    raise exception using errcode='PT403',message='Este chamado ainda precisa ser vinculado ao usuário do Hub.';
  end if;
  if ticket.hub_login_alvo is distinct from p_username then
    raise exception using errcode='PT403',message='Este chamado está vinculado a outro usuário do Hub.';
  end if;
  -- An unforwarded decision must match the approval recorded by the Central transition.
  if ticket.etapa is distinct from 'em_execucao' or ticket.aprovador_id is null or ticket.decidido_em is null
    or not (
      (ticket.encaminhado_por_id is not null and ticket.encaminhado_para_id is not null
        and ticket.aprovador_id = ticket.encaminhado_para_id and ticket.aprovador_id <> ticket.encaminhado_por_id)
      or (ticket.encaminhado_por_id is null and ticket.encaminhado_para_id is null and ticket.encaminhado_em is null
        and exists (
          select from public.central_suporte_events event
          where event.ticket_id = ticket.id and event.action = 'approve'
            and event.actor_id = ticket.aprovador_id and event.created_at = ticket.decidido_em
            and event.from_stage in ('novo', 'triagem') and event.to_stage = 'aprovado'
        ))
    ) then
    raise exception using errcode='PT403',message='O chamado precisa ser aprovado e colocado em execução na Central.';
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
  if ticket.unidade is distinct from 'mentoria' and
    (ticket.unidade is null or ticket.unidade not in ('sorocaba','salto') or exists (
      select from jsonb_array_elements(p_requested->'grants') g
      where jsonb_array_length(g->'units')=0 or exists (
        select from jsonb_array_elements_text(g->'units') as u(label) where hub_private.ticket_unit(g->>'app',u.label) is distinct from ticket.unidade)
    ) or exists (
      select from hub_private.grants g join hub_private.accounts a on a.id=g.account_id
      where a.username=p_username and (cardinality(g.units)=0 or exists (
        select from unnest(g.units) as u(label) where hub_private.ticket_unit(g.app,u.label) is distinct from ticket.unidade))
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
