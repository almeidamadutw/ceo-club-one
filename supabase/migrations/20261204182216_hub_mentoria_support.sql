create or replace function public.hub_mentoria_support(p_session_hash text, p_action text, p_input jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  account uuid := hub_private.current_account(p_session_hash);
  actor uuid;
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
  select g.subject into actor from hub_private.grants g
  where g.account_id = account and g.app = 'central' and g.role = 'support' and 'mentoria' = any(g.units);
  if actor is null or (hub_private.profile(account)->>'isSupport')::boolean is distinct from true then
    raise exception using errcode = 'PT403', message = 'Seu perfil não tem acesso à operação de suporte da Mentoria.';
  end if;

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

revoke all on function public.hub_mentoria_support(text, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.hub_mentoria_support(text, text, jsonb) to service_role;
