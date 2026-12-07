import { normalizeTicket, uuid } from "./hub-common.js";

export function accessTicketScope(grants) {
  const units = new Set(grants.flatMap(({app, units}) => units.length ? units.map(unit => {
    const name = unit.toLowerCase();
    return app === "avera" || app === "nezva" ? name.replace(/^casal-odonto-/, "") : name;
  }) : ["mentoria"]));
  if (!units.size) return "";
  if (units.size === 1 && units.has("salto")) return "salto";
  if (units.size === 1 && units.has("sorocaba")) return "sorocaba";
  return "mentoria";
}

export function accessTicketHref({mode, activated, enabled, scope, username, previous, companyId, branchIds = [], companyWide}) {
  const category = mode === "create" ? "acesso" : mode === "code"
    ? (activated ? "alteracao_senha" : "ativacao_acesso")
    : (enabled ? "troca_perfil" : "desativacao_acesso");
  const query = new URLSearchParams({novo: "1", sistema: "cc-one", categoria: category});
  if (uuid.test(companyId || "")) {
    query.set("empresa", companyId);
    if (companyWide || branchIds.length > 1) query.set("abrangencia", "todas");
    else if (branchIds.length === 1 && uuid.test(branchIds[0])) query.set("unidadeId", branchIds[0]);
  } else if (scope) query.set("unidade", scope);
  if (/^[a-z0-9][a-z0-9._-]{0,47}@ceoclubhub$/.test(username)) query.set("usuario", username);
  const reference = normalizeTicket(previous);
  if (reference) query.set("referencia", reference);
  return "/suporte/?" + query;
}
