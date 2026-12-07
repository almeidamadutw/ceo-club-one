set local lock_timeout = '4s';

create or replace function hub_private.company_grants_cover(
  company uuid, branches uuid[], selection jsonb, whole_scope boolean, allow_global_central boolean default false
) returns boolean language sql stable security invoker set search_path = '' as $$
  select not exists (
    select from jsonb_array_elements(coalesce(selection,'[]'::jsonb)) grant_row(g)
    where case
      when g->>'app'='central' and g->>'role'='requester' then false
      when g->>'app'='central' then not (allow_global_central and whole_scope)
      when g->>'app'='mentoria' then not (whole_scope and company='f66543ea-8f46-4a91-a2dc-f85df7b24f94'
        and exists(select from hub_private.company_branches b where b.company_id=company and b.id=any(branches) and b.legacy_unit is not null)
        and g->'units'='["mentoria"]'::jsonb)
      else jsonb_array_length(g->'units')=0 or
        (g->>'app'='sterya' and g->'provision'->>'kind'='new'
          and g->'provision'->>'tenantId' is distinct from '7720cc57-97b3-4a02-b2c6-7f4eb00af305')
        or exists (
          select from jsonb_array_elements_text(g->'units') as grant_unit(label)
          where not exists (
            select from hub_private.company_branches b where b.company_id=company
              -- Lotação belongs to the account. A company-wide approval may cover other branches for RH.
              and (b.id=any(branches) or (whole_scope and g->>'app'='re-human' and g->>'role'='rh'))
              and (case when g->>'app' in ('avera','nezva','lyvra','re-human')
                then b.legacy_unit=hub_private.ticket_unit(g->>'app',grant_unit.label) else false end
                or exists(select from hub_private.company_branch_app_units map
                  where map.branch_id=b.id and map.app=g->>'app' and map.unit_alias=lower(grant_unit.label)))
          )
        )
    end
  );
$$;
revoke all on function hub_private.company_grants_cover(uuid,uuid[],jsonb,boolean,boolean) from public,anon,authenticated,service_role;
