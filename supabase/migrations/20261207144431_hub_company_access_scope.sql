set local lock_timeout = '4s';

create or replace function hub_private.profile(account uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('id', a.id, 'username', a.username, 'displayName', a.display_name,
    'sector', a.sector, 'sectors', a.sectors, 'companyId', a.company_id, 'branchIds', a.branch_ids, 'isSupport', a.is_support and 'Suporte' = any(a.sectors) and exists (
      select 1 from hub_private.grants cg where cg.account_id = a.id and cg.app = 'central' and cg.role = 'support'
      and cg.units @> array['salto','sorocaba','mentoria','outra'] and public.central_suporte_role(cg.subject) = 'support'
    ), 'enabled', a.enabled, 'activated', a.password_hash is not null,
    'grants', coalesce((select jsonb_agg(jsonb_build_object('app', g.app, 'subject', g.subject, 'role', g.role,
      'units', g.units, 'provision', g.provision) order by g.app)
      from hub_private.grants g where g.account_id = a.id and hub_private.sector_allows(a.sectors,g.app)), '[]'::jsonb))
  from hub_private.accounts a where a.id = account
$$;

create or replace function hub_private.app_identity(app_id text, app_token text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare result jsonb;
begin
  select jsonb_build_object('user', hub_private.profile(a.id) - array['grants','enabled','activated','sectors','companyId','branchIds'],
    'grant', jsonb_build_object('app',g.app,'subject',g.subject,'role',g.role,'units',g.units,'provision',
      case when g.app='central' and g.provision is not null and g.role='requester' and m.role is not null
        then g.provision || jsonb_build_object('mentoriaRole',m.role) else g.provision end),
    'expiresAt',s.expires_at)
    into result from hub_private.app_sessions aps
      join hub_private.sessions s on s.token_hash = aps.session_hash
      join hub_private.accounts a on a.id = s.account_id
      join hub_private.grants g on g.account_id = a.id and g.app = aps.app and g.subject = aps.subject and hub_private.sector_allows(a.sectors,g.app)
      left join hub_private.grants m on g.app='central' and m.account_id=a.id and m.app='mentoria' and m.subject=g.subject
        and m.role in ('mentor','mentorado','financeiro') and 'mentoria'=any(m.units) and hub_private.sector_allows(a.sectors,m.app)
    where aps.app = app_id and aps.token_hash = app_token and a.enabled and s.expires_at > now();
  if result is null then raise exception using errcode = 'PT401', message = 'A sessão do aplicativo foi encerrada.'; end if;
  return result;
end
$$;

-- Reuse the existing credential and account mutation routine. Only the wrapper is callable.
do $company_access$
begin
  if to_regprocedure('hub_private.manage_access_before_company(text,jsonb)') is null then
    alter function hub_private.manage_access(text,jsonb) rename to manage_access_before_company;
  end if;
end;
$company_access$;
revoke execute on function hub_private.manage_access_before_company(text,jsonb) from public,anon,authenticated,service_role;

create or replace function hub_private.manage_access(operation text,input jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid;
  target hub_private.accounts%rowtype;
  chosen_company uuid;
  chosen_branches uuid[];
  clean_input jsonb := input - array['companyId','branchIds'];
  result jsonb;
  created_or_updated uuid;
begin
  if operation not in ('create','update-access') then
    return hub_private.manage_access_before_company(operation,clean_input);
  end if;

  actor := hub_private.current_account(input->>'sessionHash');
  if (hub_private.profile(actor)->>'isSupport')::boolean is distinct from true then
    raise exception using errcode='PT403',message='Somente o suporte pode administrar os acessos.';
  end if;
  if operation='update-access' then
    select * into target from hub_private.accounts where username=input->>'username' for update;
    if not found then raise exception using errcode='PT404',message='Usuário não encontrado.'; end if;
  end if;

  chosen_company := target.company_id;
  chosen_branches := coalesce(target.branch_ids,'{}'::uuid[]);
  if input ? 'companyId' or input ? 'branchIds' then
    if input->>'companyId' is null then
      if target.company_id is not null or input->'branchIds' is distinct from '[]'::jsonb then
        raise exception using errcode='PT400',message='Selecione a empresa e as unidades deste acesso.';
      end if;
    else
      begin
        chosen_company := (input->>'companyId')::uuid;
      exception when invalid_text_representation then
        raise exception using errcode='PT400',message='Selecione uma empresa cadastrada.';
      end;
      if target.company_id is not null and target.company_id is distinct from chosen_company then
        raise exception using errcode='PT403',message='O acesso já está vinculado a outra empresa.';
      end if;
      chosen_branches := hub_private.account_company_branches(chosen_company,input->'branchIds');
    end if;
  end if;
  if chosen_company is null then
    return hub_private.manage_access_before_company(operation,clean_input);
  end if;

  if target.is_support and not exists (
    select from hub_private.grants g, jsonb_array_elements(input->'grants') as new_grant
    where g.account_id=target.id and g.app='central' and new_grant->>'app'='central'
      and new_grant->>'subject'=g.subject::text and new_grant->>'role'=g.role
      and array(select jsonb_array_elements_text(new_grant->'units')) @> g.units
      and array(select jsonb_array_elements_text(new_grant->'units')) <@ g.units
      and new_grant->'provision' is null
  ) then
    raise exception using errcode='PT403',message='O vínculo da conta de suporte precisa ser preservado.';
  end if;

  -- Existing management consumes the approved ticket before writing identities, grants and codes.
  clean_input := clean_input || jsonb_build_object('companyId',chosen_company,'branchIds',chosen_branches);
  result := hub_private.manage_access_before_company(operation,clean_input);
  created_or_updated := case when operation='create' then (result->'user'->>'id')::uuid else target.id end;
  update hub_private.accounts a set company_id=chosen_company,branch_ids=chosen_branches
  where a.id=created_or_updated and (a.company_id is distinct from chosen_company or a.branch_ids is distinct from chosen_branches);
  if operation='create' then
    return result || jsonb_build_object('user',hub_private.profile(created_or_updated));
  end if;
  return hub_private.profile(created_or_updated);
end;
$$;
revoke all on function hub_private.manage_access(text,jsonb) from public,anon,authenticated;
grant execute on function hub_private.manage_access(text,jsonb) to service_role;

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
    if not hub_private.company_grants_cover(chosen_company,
        case when cardinality(chosen_branches)>0 then chosen_branches else approved_branches end,
        p_requested->'grants',whole_scope,coalesce(existing.is_support,false))
      or not hub_private.company_grants_cover(chosen_company,
        case when cardinality(existing.branch_ids)>0 then existing.branch_ids else approved_branches end,
        existing_grants,whole_scope,existing.is_support)
    then raise exception using errcode='PT403',message='Os aplicativos precisam estar habilitados para as unidades aprovadas neste chamado.'; end if;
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
