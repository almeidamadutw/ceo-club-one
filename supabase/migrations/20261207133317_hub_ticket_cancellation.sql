set local lock_timeout = '4s';

alter table public.suporte_tickets
  drop constraint central_suporte_etapa_check,
  drop constraint central_suporte_decisao_check,
  drop constraint central_suporte_fechamento_check,
  add constraint central_suporte_etapa_check check (
    etapa in ('novo', 'triagem', 'aguardando_dra', 'aprovado', 'negado', 'em_execucao', 'concluido', 'cancelado')
  ),
  add constraint central_suporte_decisao_check check (
    etapa in ('novo', 'triagem', 'aguardando_dra', 'cancelado')
    or (legado and etapa = 'concluido')
    or (aprovador_id is not null and decidido_em is not null)
  ),
  add constraint central_suporte_fechamento_check check (
    (status = 'resolvido') = (etapa in ('concluido', 'negado', 'cancelado'))
    and (etapa <> 'concluido' or (legado and decidido_em is null)
      or nullif(btrim(comprovante_texto), '') is not null or comprovante_path is not null)
  );

create or replace function private.central_suporte_cancel_blocked(p_ticket_id uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from private.central_support_admin_operations o
    where o.ticket_id = p_ticket_id and o.status in ('pending', 'succeeded', 'uncertain')
      and o.action <> 'integration.check'
  ) or exists (
    select 1 from hub_private.ticket_executions e where e.ticket_id = p_ticket_id
  ) or exists (
    select 1 from private.recuperacao_senha_solicitacoes r
    where r.central_ticket_id = p_ticket_id
      and (r.estado in ('reservado', 'enviado', 'concluido') or r.enviado_em is not null)
  );
$$;

create or replace function public.central_suporte_can_cancel(p_actor_id uuid, p_ticket_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.suporte_tickets t
    cross join public.central_suporte_role(p_actor_id) as actor(role)
    where t.id = p_ticket_id
      and actor.role is not null
      and t.etapa in ('novo', 'triagem', 'aguardando_dra', 'aprovado', 'em_execucao')
      and (actor.role = 'support' or (t.usuario_id = p_actor_id and t.etapa in ('novo', 'triagem')))
      and not private.central_suporte_cancel_blocked(t.id)
  );
$$;

revoke all on function private.central_suporte_cancel_blocked(uuid) from public, anon, authenticated, service_role;
revoke all on function public.central_suporte_can_cancel(uuid,uuid) from public, anon, authenticated;
grant execute on function public.central_suporte_can_cancel(uuid,uuid) to service_role;

CREATE OR REPLACE FUNCTION public.central_suporte_transition(p_actor_id uuid, p_ticket_id uuid, p_action text, p_text text DEFAULT NULL::text, p_proof_path text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_role text := public.central_suporte_role(p_actor_id);
  v_actor public.profiles%rowtype;
  v_ticket public.suporte_tickets%rowtype;
  v_new_stage text;
  v_approver_id uuid;
  v_text text := nullif(btrim(coalesce(p_text, '')), '');
  v_now timestamptz;
begin
  if v_role is null then
    raise exception using errcode = 'PT403', message = 'Acesso ao ticket indisponível.';
  end if;
  select * into v_actor from public.profiles where id = p_actor_id;

  select * into v_ticket from public.suporte_tickets where id = p_ticket_id for update;
  if not found or (
    v_role <> 'support'
    and not coalesce(v_ticket.usuario_id = p_actor_id, false)
    and not (v_role = 'approver' and coalesce(v_ticket.encaminhado_para_id = p_actor_id, false))
  ) then
    raise exception using errcode = 'PT404', message = 'Ticket não encontrado.';
  end if;
  v_now := clock_timestamp();

  if coalesce(char_length(v_text), 0) > 5000 or (
    p_action is distinct from 'complete' and p_proof_path is not null
  ) then
    raise exception using errcode = 'PT400', message = 'Dados da ação inválidos.';
  end if;

  if p_action = 'reply' then
    if v_ticket.etapa in ('concluido', 'negado', 'cancelado') then
      raise exception using errcode = 'PT409', message = 'Este ticket já foi encerrado.';
    end if;
    if v_text is null then
      raise exception using errcode = 'PT400', message = 'Escreva uma resposta.';
    end if;
    insert into public.suporte_ticket_mensagens (
      ticket_id, autor_id, autor_nome, autor_email, autor_role, mensagem, tipo, created_at
    )
    values (
      p_ticket_id, p_actor_id, v_actor.nome, v_actor.email,
      v_actor.role, v_text, 'mensagem', v_now
    );
    update public.suporte_tickets
    set resposta = case when v_role = 'support' then v_text else resposta end,
        primeira_resposta_em = case when v_role = 'support' then coalesce(primeira_resposta_em, v_now)
          else primeira_resposta_em end,
        updated_at = v_now, atualizado_em = v_now
    where id = p_ticket_id;
    insert into public.central_suporte_events (
      ticket_id, action, actor_id, actor_name, from_stage, to_stage, created_at
    )
    values (p_ticket_id, 'reply', p_actor_id, v_actor.nome, v_ticket.etapa, v_ticket.etapa, v_now);
    return p_ticket_id;
  end if;

  if p_action = 'cancel' then
    if v_ticket.etapa not in ('novo', 'triagem', 'aguardando_dra', 'aprovado', 'em_execucao') then
      raise exception using errcode = 'PT409', message = 'Este chamado já foi encerrado.';
    end if;
    if v_role <> 'support' and not (
      coalesce(v_ticket.usuario_id = p_actor_id, false) and v_ticket.etapa in ('novo', 'triagem')
    ) then
      raise exception using errcode = 'PT403', message = 'Você não tem permissão para cancelar este chamado.';
    end if;
    -- Claims and code reservations lock this same ticket before recording any work.
    if private.central_suporte_cancel_blocked(p_ticket_id) then
      raise exception using errcode = 'PT409', message = 'Este chamado tem uma alteração executada ou em andamento.';
    end if;
    v_new_stage := 'cancelado';
    v_text := 'Abertura errada';
  else
    if v_role not in ('support', 'approver') then
      raise exception using errcode = 'PT403', message = 'Você não tem permissão para esta ação.';
    end if;

    case p_action
      when 'triage' then
        if v_role = 'support' and v_ticket.etapa = 'novo' then
          v_new_stage := 'triagem';
        end if;
      when 'forward' then
        if v_role = 'support' and v_ticket.etapa in ('novo', 'triagem') then
          select profile_id into v_approver_id from public.central_suporte_approvers for share;
          if v_approver_id is null or public.central_suporte_role(v_approver_id) is distinct from 'approver' then
            raise exception using errcode = 'PT409', message = 'A conta de aprovação da Dra. Luciana ainda não está configurada.';
          end if;
          v_new_stage := 'aguardando_dra';
        end if;
      when 'approve', 'deny' then
        if (v_role = 'support' and v_ticket.etapa in ('novo', 'triagem'))
          or (v_role = 'approver' and v_ticket.etapa = 'aguardando_dra'
            and v_ticket.encaminhado_para_id = p_actor_id)
        then
          if p_action = 'deny' and v_text is null then
            raise exception using errcode = 'PT400', message = 'Informe o motivo da negativa.';
          end if;
          v_new_stage := case when p_action = 'approve' then 'aprovado' else 'negado' end;
        end if;
      when 'start' then
        if v_role = 'support' and v_ticket.etapa = 'aprovado' then
          v_new_stage := 'em_execucao';
        end if;
      when 'complete' then
        if v_role = 'support' and v_ticket.etapa = 'em_execucao' then
          if v_text is null and p_proof_path is null then
            raise exception using errcode = 'PT400', message = 'Registre uma descrição ou envie um print para concluir.';
          end if;
          if p_proof_path is not null and (
            split_part(p_proof_path, '/', 1) <> p_ticket_id::text
            or p_proof_path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(png|jpe?g|webp)$'
            or not exists (
              select 1 from storage.objects
              where bucket_id = 'central-suporte-comprovantes' and name = p_proof_path
            )
          ) then
            raise exception using errcode = 'PT400', message = 'O print de comprovação não foi localizado.';
          end if;
          v_new_stage := 'concluido';
        end if;
      else
        raise exception using errcode = 'PT400', message = 'Ação de ticket inválida.';
    end case;
  end if;

  if v_new_stage is null then
    raise exception using errcode = 'PT409', message = 'Esta ação não está disponível na etapa atual para seu perfil.';
  end if;

  update public.suporte_tickets
  set etapa = v_new_stage,
      status = case when v_new_stage in ('concluido', 'negado', 'cancelado') then 'resolvido' else 'em_analise' end,
      updated_at = v_now,
      atualizado_em = v_now,
      responsavel_id = case when v_role = 'support' and p_action in ('triage', 'forward', 'approve', 'start', 'complete')
        then coalesce(responsavel_id, p_actor_id) else responsavel_id end,
      responsavel_nome = case when v_role = 'support' and p_action in ('triage', 'forward', 'approve', 'start', 'complete')
        then coalesce(responsavel_nome, v_actor.nome) else responsavel_nome end,
      assumido_em = case when v_role = 'support' and p_action in ('triage', 'forward', 'approve', 'start', 'complete')
        then coalesce(assumido_em, v_now) else assumido_em end,
      encaminhado_em = case when p_action = 'forward' then v_now else encaminhado_em end,
      encaminhado_por_id = case when p_action = 'forward' then p_actor_id else encaminhado_por_id end,
      encaminhado_para_id = case when p_action = 'forward' then v_approver_id else encaminhado_para_id end,
      aprovador_id = case when p_action in ('approve', 'deny') then p_actor_id else aprovador_id end,
      aprovador_nome = case when p_action in ('approve', 'deny') then v_actor.nome else aprovador_nome end,
      decidido_em = case when p_action in ('approve', 'deny') then v_now else decidido_em end,
      motivo_decisao = case when p_action in ('approve', 'deny') then v_text else motivo_decisao end,
      comprovante_texto = case when p_action = 'complete' then v_text else comprovante_texto end,
      comprovante_path = case when p_action = 'complete' then p_proof_path else comprovante_path end,
      resolvido_em = case when v_new_stage in ('concluido', 'negado', 'cancelado') then v_now else resolvido_em end,
      resolvido_por_id = case when v_new_stage in ('concluido', 'negado', 'cancelado') then p_actor_id else resolvido_por_id end,
      resolvido_por_nome = case when v_new_stage in ('concluido', 'negado', 'cancelado') then v_actor.nome else resolvido_por_nome end
  where id = p_ticket_id;

  insert into public.central_suporte_events (
    ticket_id, action, actor_id, actor_name, from_stage, to_stage, note, created_at
  )
  values (p_ticket_id, p_action, p_actor_id, v_actor.nome, v_ticket.etapa, v_new_stage, v_text, v_now);

  if p_action = 'forward' then
    perform private.central_suporte_notify(p_ticket_id, 'approval_requested', v_approver_id);
  elsif v_ticket.etapa = 'aguardando_dra' and p_action in ('approve', 'deny') then
    perform private.central_suporte_notify(
      p_ticket_id, 'approval_decided',
      case when public.central_suporte_role(v_ticket.encaminhado_por_id) = 'support' then v_ticket.encaminhado_por_id end
    );
  end if;

  return p_ticket_id;
end;
$function$;

notify pgrst, 'reload schema';
