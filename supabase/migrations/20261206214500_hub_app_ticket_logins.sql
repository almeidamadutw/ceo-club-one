-- Validate native logins before attaching an access request to an account.
set local lock_timeout = '4s';

CREATE OR REPLACE FUNCTION public.central_suporte_create(p_actor_id uuid, p_sistema text, p_unidade text, p_categoria text, p_assunto text, p_mensagem text, p_nome text DEFAULT NULL::text, p_email text DEFAULT NULL::text, p_rate_bucket text DEFAULT NULL::text, p_idempotencia uuid DEFAULT NULL::uuid, p_login_alvo text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_nome text := btrim(coalesce(p_nome, ''));
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_perfil_role text;
  v_central_role text := public.central_suporte_role(p_actor_id);
  v_login text := nullif(lower(btrim(coalesce(p_login_alvo, ''))), '');
  v_requires_login boolean := p_sistema = 'mentoria'
    and p_categoria in ('codigo', 'alteracao_senha', 'ativacao_acesso');
  v_can_bind_login boolean := p_sistema in ('mentoria', 'lyrva', 'sterya')
    and p_categoria in ('acesso', 'ativacao_acesso', 'desativacao_acesso', 'alteracao_senha', 'codigo', 'troca_perfil');
  v_ticket public.suporte_tickets%rowtype;
  v_assunto text := btrim(coalesce(p_assunto, ''));
  v_mensagem text := btrim(coalesce(p_mensagem, ''));
begin
  if p_actor_id is not null then
    if v_central_role is null then
      raise exception using errcode = 'PT403', message = 'Sua conta não pode abrir tickets.';
    end if;
    select nome, email, role into v_nome, v_email, v_perfil_role
    from public.profiles where id = p_actor_id;
  elsif p_rate_bucket is null or p_rate_bucket !~ '^[a-f0-9]{64}$'
      or char_length(v_nome) not between 2 and 120
      or char_length(v_email) > 254
      or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  then
    raise exception using errcode = 'PT400', message = 'Informe nome e e-mail válidos para abrir o ticket.';
  end if;

  if char_length(v_assunto) not between 3 and 160
    or char_length(v_mensagem) not between 5 and 5000
    or p_sistema is null or p_sistema not in ('mentoria', 'avera', 'nezva', 'lyrva', 'sterya', 're-human', 'cc-one')
    or p_unidade is null or p_unidade not in ('sorocaba', 'salto', 'mentoria', 'outra')
    or p_categoria is null or p_categoria not in (
      'problema_tecnico', 'alteracao_senha', 'duvida_aula', 'duvida_financeira',
      'duvida_atividade', 'outro', 'codigo', 'acesso', 'mudanca', 'bug',
      'ativacao_acesso', 'desativacao_acesso', 'troca_perfil'
    )
  then
    raise exception using errcode = 'PT400', message = 'Confira os dados do ticket.';
  end if;

  if v_login ~ '^[a-z0-9._+%-]{1,64}@ceoclubmentoria$' then
    v_login := v_login || '.com.br';
  end if;
  if (p_actor_id is null and v_requires_login and v_login is null)
    or (v_login is not null and (not coalesce(v_can_bind_login, false) or
      (p_sistema = 'mentoria' and v_login !~ '^[a-z0-9._+%-]{1,64}@ceoclubmentoria[.]com[.]br$')))
  then
    raise exception using errcode = 'PT400', message = 'Informe um login válido para o pedido de acesso.';
  end if;

  if v_can_bind_login and p_sistema in ('lyrva', 'sterya') then
    if p_sistema = 'sterya' then
      v_login := regexp_replace(v_login, '@ceoclubcpe$', '@cpe.ceoclub');
    end if;
    if v_login is null
      or (p_sistema = 'lyrva' and (v_login !~ '^[a-z0-9][a-z0-9._-]{2,39}@lyvrafinanceiro$'
        or p_unidade not in ('sorocaba', 'salto', 'outra')))
      or (p_sistema = 'sterya' and (v_login !~ '^[a-z0-9][a-z0-9._-]{2,39}@cpe[.]ceoclub$'
        or p_unidade not in ('sorocaba', 'salto')))
    then
      raise exception using errcode = 'PT400', message = 'Confira o usuário e a unidade do pedido de acesso.';
    end if;
  end if;

  if p_sistema = 'mentoria' and p_actor_id is not null and v_central_role <> 'support' and v_login is not null
    and v_login is distinct from lower(btrim(v_email))
  then
    raise exception using errcode = 'PT403', message = 'Use o login vinculado à sua conta.';
  end if;

  if p_idempotencia is not null then
    perform pg_advisory_xact_lock(hashtextextended('central-suporte:' || p_idempotencia::text, 0));
    select * into v_ticket
    from public.suporte_tickets where central_idempotencia = p_idempotencia;
    if found then
      if v_ticket.usuario_id is not distinct from p_actor_id
        and (p_actor_id is not null or v_ticket.email_usuario = v_email)
        and v_ticket.sistema = p_sistema and v_ticket.unidade = p_unidade
        and v_ticket.categoria = p_categoria and v_ticket.assunto = v_assunto
        and v_ticket.mensagem = v_mensagem
        and v_ticket.login_alvo is not distinct from v_login
      then
        return v_ticket.id;
      end if;
      raise exception using errcode = 'PT409', message = 'Este envio já foi utilizado. Atualize a página para tentar de novo.';
    end if;
  end if;

  delete from private.central_suporte_rate where expires_at < now() - interval '1 day';
  if p_actor_id is null then
    perform private.central_suporte_bump_rate('ip:' || p_rate_bucket, 6);
    perform private.central_suporte_bump_rate('email:' || encode(sha256(convert_to(v_email, 'UTF8')), 'hex'), 3);
    if v_login is not null then
      perform private.central_suporte_bump_rate('login:' || encode(sha256(convert_to(v_login, 'UTF8')), 'hex'), 3);
    end if;
    perform private.central_suporte_bump_rate('guest-total', 60);
  else
    perform private.central_suporte_bump_rate('user:' || p_actor_id::text, 30);
  end if;

  insert into public.suporte_tickets (
    usuario_id, nome_usuario, email_usuario, tipo_usuario, role_usuario, sistema, unidade,
    categoria, prioridade, status, assunto, mensagem, origem, identidade_verificada,
    central_idempotencia, login_alvo
  )
  values (
    p_actor_id, coalesce(nullif(v_nome, ''), 'Usuário sem nome'),
    nullif(v_email, ''), v_perfil_role, v_perfil_role, p_sistema, p_unidade,
    p_categoria, 'media', 'aberto', v_assunto, v_mensagem, 'central',
    p_actor_id is not null and not (p_sistema in ('lyrva', 'sterya') and v_login is not null),
    p_idempotencia, v_login
  )
  returning * into v_ticket;

  return v_ticket.id;
end;
$function$;

-- The ticket, not browser input, is authoritative for the legacy account and units.
create or replace function public.hub_claim_lyvra_legacy_account(
  p_id uuid, p_ticket_id uuid, p_actor_id uuid, p_action text, p_username text, p_units text[]
) returns text[]
language plpgsql security definer set search_path = ''
as $function$
declare
  ticket public.suporte_tickets%rowtype;
  permitted_units text[];
begin
  if public.central_suporte_role(p_actor_id) is distinct from 'support' then
    raise exception using errcode = 'PT403', message = 'Somente o suporte pode operar o LYVRA.';
  end if;

  if p_action is null or p_action not in ('account.create', 'account.code') or
     p_username is null or p_username !~ '^[a-z0-9][a-z0-9._-]{2,39}@lyvrafinanceiro$' or
     p_username = 'suporte@lyvrafinanceiro' or
     p_units is null or cardinality(p_units) not between 1 and 2 or
     (p_action = 'account.code' and cardinality(p_units) <> 1) or
     array_position(p_units, null) is not null then
    raise exception using errcode = 'PT400', message = 'Confira a operação, o usuário e as unidades do LYVRA.';
  end if;

  select * into ticket from public.suporte_tickets where id = p_ticket_id and sistema = 'lyrva' for update;
  if not found or lower(btrim(ticket.login_alvo)) is distinct from p_username then
    raise exception using errcode = 'PT403', message = 'Use um chamado do LYVRA para o mesmo usuário.';
  end if;

  permitted_units := case ticket.unidade
    when 'sorocaba' then array['sorocaba']
    when 'salto' then array['salto']
    when 'outra' then array['salto', 'sorocaba']
  end;
  if permitted_units is null or not (p_units <@ permitted_units) then
    raise exception using errcode = 'PT403', message = 'Selecione as unidades autorizadas pelo chamado.';
  end if;

  perform public.central_support_admin_claim(p_id, p_ticket_id, p_actor_id, 'lyrva', ticket.unidade, p_action, p_username);
  return permitted_units;
end;
$function$;
revoke all on function public.hub_claim_lyvra_legacy_account(uuid,uuid,uuid,text,text,text[]) from public, anon, authenticated, service_role;
grant execute on function public.hub_claim_lyvra_legacy_account(uuid,uuid,uuid,text,text,text[]) to service_role;
notify pgrst, 'reload schema';
