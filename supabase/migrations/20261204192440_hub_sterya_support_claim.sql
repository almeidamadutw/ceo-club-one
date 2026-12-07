set local lock_timeout = '4s';

CREATE OR REPLACE FUNCTION public.hub_sterya_support_claim(p_id uuid, p_ticket_id uuid, p_actor_id uuid, p_unit text, p_action text, p_resource text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  target_login text;
begin
  if public.central_suporte_role(p_actor_id) is distinct from 'support' then
    raise exception using errcode = 'PT403', message = 'Somente o suporte pode operar o STERYA.';
  end if;
  if p_action in ('account.create', 'account.update', 'account.code') then
    if p_resource is null or p_resource !~ '^[a-z0-9][a-z0-9._-]{2,39}@cpe[.]ceoclub$' then
      raise exception using errcode = 'PT400', message = 'Confira o usuário do STERYA.';
    end if;
    select regexp_replace(lower(btrim(login_alvo)), '@ceoclubcpe$', '@cpe.ceoclub') into target_login
      from public.suporte_tickets where id = p_ticket_id and sistema = 'sterya' for update;
    if target_login is distinct from p_resource then
      raise exception using errcode = 'PT403', message = 'O usuário do STERYA deve corresponder ao login indicado no chamado.';
    end if;
  elsif p_action not in ('integration.update', 'integration.check') or p_resource is distinct from 'clinicorp' then
    raise exception using errcode = 'PT400', message = 'Operação inválida para o STERYA.';
  end if;
  perform public.central_support_admin_claim(p_id, p_ticket_id, p_actor_id, 'sterya', p_unit, p_action, p_resource);
end;
$function$;

revoke all on function public.hub_sterya_support_claim(uuid,uuid,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.hub_sterya_support_claim(uuid,uuid,uuid,text,text,text) to service_role;
notify pgrst, 'reload schema';
