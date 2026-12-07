import { createRoot } from "react-dom/client";
import CentralSupport from "./CentralSupport";
import { isAccessCategory, isTicketId, parseCategory, parseSystem, parseUnit, ticketReference } from "./definitions";

type Options = {
  isSignedIn: boolean;
  loginHref: string;
  newTicket?: boolean;
  view?: "chamados" | "acessos" | "aprovacoes";
};

export function mountCentralSupport(container: Element, params: URLSearchParams, options: Options) {
  const ticket = params.get("ticket");
  const system = parseSystem(params.get("sistema"));
  const category = parseCategory(params.get("categoria"));
  const unit = params.get("unidade");
  const companyId = params.get("empresa");
  const branchId = params.get("unidadeId");
  const hubAccess = options.newTicket && isAccessCategory(category);
  const username = hubAccess ? params.get("usuario") ?? "" : "";
  const reference = hubAccess ? params.get("referencia") ?? "" : "";
  createRoot(container).render(<CentralSupport
    initialSystem={system}
    initialUnit={parseUnit(unit)}
    initialCompanyId={isTicketId(companyId) ? companyId : undefined}
    initialBranchId={isTicketId(branchId) ? branchId : undefined}
    initialAccessAllUnits={!isTicketId(branchId) && (params.get("abrangencia") === "todas" || (unit === "mentoria" && system === "cc-one"))}
    initialCategory={category}
    initialTicket={isTicketId(ticket) ? ticket : undefined}
    initialOpen={options.newTicket === true}
    initialTab={options.view ?? "chamados"}
    initialHubLogin={/^[a-z0-9][a-z0-9._-]{0,47}@ceoclubhub$/.test(username) ? username : undefined}
    previousAccessTicket={isTicketId(reference) ? ticketReference(reference) : /^CC-[0-9A-F]{8}$/.test(reference) ? reference : undefined}
    initialSearch={(params.get("busca") ?? params.get("usuario") ?? "").slice(0, 100)}
    isSignedIn={options.isSignedIn}
    loginHref={options.loginHref}
  />);
}
