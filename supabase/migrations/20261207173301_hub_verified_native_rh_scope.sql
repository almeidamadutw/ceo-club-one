set local lock_timeout = '4s';

-- The Hub server attaches a fresh native directory result after verifying the canonical login.
-- Client grants by themselves are not evidence that a profile already has these permissions.
create or replace function hub_private.matches_verified_native_rh(
  p_action text, p_username text, p_grant jsonb, p_verification jsonb
) returns boolean language plpgsql immutable security invoker set search_path = '' as $$
begin
  if coalesce(p_action in ('create','update-access'),false) is not true
    or p_grant->>'app' is distinct from 're-human' or p_grant->>'role' is distinct from 'rh'
    or coalesce(p_grant->'provision','null'::jsonb) <> 'null'::jsonb
    or p_verification->>'username' is distinct from p_username
    or coalesce(p_verification->>'subject','') !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
    or p_verification->>'subject' is distinct from p_grant->>'subject'
    or jsonb_typeof(p_verification->'units') is distinct from 'array'
    or jsonb_typeof(p_grant->'units') is distinct from 'array'
  then return false; end if;

  if jsonb_array_length(p_verification->'units') = 0 or exists (
    select from jsonb_array_elements((p_verification->'units') || (p_grant->'units')) as unit(value)
    where jsonb_typeof(unit.value) is distinct from 'string' or btrim(unit.value #>> '{}') = ''
  ) then return false; end if;

  return array(
    select distinct lower(btrim(unit)) from jsonb_array_elements_text(p_verification->'units') as units(unit) order by 1
  ) = array(
    select distinct lower(btrim(unit)) from jsonb_array_elements_text(p_grant->'units') as units(unit) order by 1
  );
end;
$$;
revoke all on function hub_private.matches_verified_native_rh(text,text,jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function hub_private.company_ticket_grants_cover(
  p_company uuid, p_branches uuid[], p_selection jsonb, p_whole_scope boolean,
  p_allow_global_central boolean, p_action text, p_username text, p_verification jsonb
) returns boolean language sql stable security invoker set search_path = '' as $$
  select not exists (
    select from jsonb_array_elements(coalesce(p_selection,'[]'::jsonb)) as grant_row(g)
    where not hub_private.company_grants_cover(p_company,p_branches,jsonb_build_array(g),
      p_whole_scope or hub_private.matches_verified_native_rh(p_action,p_username,g,p_verification),
      p_allow_global_central)
  );
$$;
revoke all on function hub_private.company_ticket_grants_cover(uuid,uuid[],jsonb,boolean,boolean,text,text,jsonb)
  from public,anon,authenticated,service_role;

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
  verified_native_rh jsonb;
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

    select coalesce(jsonb_agg(jsonb_build_object('app',g.app,'role',g.role,'subject',g.subject,'units',g.units,'provision',g.provision)), '[]'::jsonb)
    into existing_grants from hub_private.grants g where g.account_id=existing.id;
    -- A native link does not imply permission to change the status of a Hub account.
    if p_action='create' or (p_action='update-access' and existing.enabled and p_requested->'enabled' = 'true'::jsonb) then
      verified_native_rh := p_requested->'verifiedNativeRh';
    end if;
    if not hub_private.company_ticket_grants_cover(chosen_company,
        case when cardinality(chosen_branches)>0 then chosen_branches else approved_branches end,
        p_requested->'grants',whole_scope,coalesce(existing.is_support,false),p_action,p_username,verified_native_rh)
      or not hub_private.company_ticket_grants_cover(chosen_company,
        case when cardinality(existing.branch_ids)>0 then existing.branch_ids else approved_branches end,
        existing_grants,whole_scope,existing.is_support,p_action,p_username,verified_native_rh)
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
