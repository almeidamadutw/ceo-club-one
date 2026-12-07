set local lock_timeout = '4s';

create or replace function hub_private.company_app_grants_cover(
  company uuid, selection jsonb, whole_scope boolean, allow_global_central boolean
) returns boolean language sql stable security invoker set search_path = '' as $$
  select not exists (
    select from jsonb_array_elements(coalesce(selection,'[]'::jsonb)) grant_row(g)
    where case
      when g->>'app'='central' and g->>'role'='requester' then false
      when g->>'app'='central' then not (allow_global_central and whole_scope)
      when g->>'app'='mentoria' then not ((coalesce(g->>'role' in ('mentor','mentorado','financeiro'),false) or whole_scope)
        and company='f66543ea-8f46-4a91-a2dc-f85df7b24f94'
        and exists(select from hub_private.company_branches b where b.company_id=company and b.legacy_unit is not null)
        and g->'units' is not distinct from '["mentoria"]'::jsonb)
      when jsonb_typeof(g->'units') is distinct from 'array' then true
      else jsonb_array_length(g->'units')=0 or
        (g->>'app'='sterya' and g->'provision'->>'kind'='new'
          and g->'provision'->>'tenantId' is distinct from '7720cc57-97b3-4a02-b2c6-7f4eb00af305')
        or exists (
          select from jsonb_array_elements_text(g->'units') as grant_unit(label)
          where not exists (
            select from hub_private.company_branches b where b.company_id=company
              and (case when g->>'app' in ('avera','nezva','lyvra','re-human')
                then b.legacy_unit=hub_private.ticket_unit(g->>'app',grant_unit.label) else false end
                or exists(select from hub_private.company_branch_app_units map
                  where map.branch_id=b.id and map.app=g->>'app' and map.unit_alias=lower(grant_unit.label)))
          )
        )
    end
  );
$$;
revoke all on function hub_private.company_app_grants_cover(uuid,jsonb,boolean,boolean) from public,anon,authenticated,service_role;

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
  existing hub_private.accounts%rowtype;
  chosen_company uuid;
  chosen_branches uuid[];
  approved_branches uuid[];
  existing_grants jsonb;
  whole_scope boolean;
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
  select * into existing from hub_private.accounts where username=p_username;
  chosen_company := coalesce(nullif(p_requested->>'companyId','')::uuid,existing.company_id);
  chosen_branches := coalesce(
    case when jsonb_typeof(p_requested->'branchIds')='array' then
      array(select value::uuid from jsonb_array_elements_text(p_requested->'branchIds') unit(value)) end,
    existing.branch_ids, '{}'::uuid[]
  );
  if ticket.hub_company_id is not null or chosen_company is not null then
    whole_scope := case when ticket.hub_company_id is not null then ticket.hub_branch_id is null
      else ticket.unidade='mentoria' end;
    -- Old approval receipts may be used only in the original Casal Odonto scope.
    if ticket.hub_company_id is null then
      if chosen_company is distinct from 'f66543ea-8f46-4a91-a2dc-f85df7b24f94'::uuid
        or ticket.unidade is null or ticket.unidade not in ('salto','sorocaba','mentoria')
      then raise exception using errcode='PT403',message='Use um chamado aprovado para a empresa deste acesso.'; end if;
    elsif chosen_company is distinct from ticket.hub_company_id then
      -- An initial reset for an existing pilot identity does not assign it to a new company.
      if p_action='issue-code' and existing.id is not null and existing.company_id is null
        and ticket.hub_company_id='f66543ea-8f46-4a91-a2dc-f85df7b24f94'::uuid
      then chosen_company := ticket.hub_company_id;
      else raise exception using errcode='PT403',message='Use um chamado aprovado para a empresa deste acesso.'; end if;
    end if;

    select coalesce(array_agg(b.id), '{}'::uuid[]) into approved_branches
    from hub_private.company_branches b where b.company_id=chosen_company and (
      whole_scope or (ticket.hub_company_id is not null and b.id=ticket.hub_branch_id) or
      (ticket.hub_company_id is null and b.legacy_unit=ticket.unidade)
    );
    if cardinality(approved_branches)=0 or not (chosen_branches <@ approved_branches)
      or not (coalesce(existing.branch_ids,'{}'::uuid[]) <@ approved_branches)
    then raise exception using errcode='PT403',message='O chamado deve abranger todas as unidades deste acesso.'; end if;

    select coalesce(jsonb_agg(jsonb_build_object('app',g.app,'role',g.role,'units',g.units,'provision',g.provision)), '[]'::jsonb)
    into existing_grants from hub_private.grants g where g.account_id=existing.id;
    -- The ticket covers the account's lotação. App permissions are checked separately
    -- against the registered connections of the same company.
    if not hub_private.company_app_grants_cover(chosen_company,p_requested->'grants',whole_scope,coalesce(existing.is_support,false))
      or not hub_private.company_app_grants_cover(chosen_company,existing_grants,whole_scope,existing.is_support)
    then raise exception using errcode='PT403',message='Os aplicativos precisam estar habilitados para as unidades conectadas à empresa deste acesso.'; end if;
  else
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

notify pgrst, 'reload schema';
