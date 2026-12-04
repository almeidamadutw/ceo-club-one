import { createRoot } from "react-dom/client";
import CentralSupport from "./CentralSupport";
import { isTicketId, parseCategory, parseSystem, parseUnit } from "./definitions";

type Options = {
  isSignedIn: boolean;
  loginHref: string;
  newTicket?: boolean;
  view?: "chamados" | "acessos" | "aprovacoes";
};

export function mountCentralSupport(container: Element, params: URLSearchParams, options: Options) {
  const ticket = params.get("ticket");
  createRoot(container).render(<CentralSupport
    initialSystem={parseSystem(params.get("sistema"))}
    initialUnit={parseUnit(params.get("unidade"))}
    initialCategory={parseCategory(params.get("categoria"))}
    initialTicket={isTicketId(ticket) ? ticket : undefined}
    initialOpen={options.newTicket === true}
    initialTab={options.view ?? "chamados"}
    initialSearch={(params.get("busca") ?? params.get("usuario") ?? "").slice(0, 100)}
    isSignedIn={options.isSignedIn}
    loginHref={options.loginHref}
  />);
}
