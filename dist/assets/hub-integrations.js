import {applications, element, link, loginPath} from "./hub-common.js";
import {button, section} from "./integrations/controls.js";

const systems = {
  avera: {load: () => import("./integrations/avera.js")},
  nezva: {load: () => import("./integrations/avera.js")},
  lyvra: {load: () => import("./integrations/lyvra.js")},
  sterya: {message: "A consulta ao Clinicorp faz parte do cadastro de peças do STERYA."},
  "re-human": {message: "O RE-HUMAN não tem controles de integração."},
  mentoria: {load: () => import("./integrations/central.js")},
  central: {load: () => import("./integrations/central.js")}
};

function integrationHref(system, operations = false) {
  const query = new URLSearchParams({aba: operations ? "operacoes" : "integracoes"});
  if (system) query.set("sistema", system);
  return "/suporte/?" + query;
}

export async function requestIntegration(system, action, input = {}) {
  let response;
  try {
    response = await fetch("/api/integrations", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      body: JSON.stringify({system, action, input})
    });
  } catch {
    throw new Error("Não foi possível conectar ao Hub. Confira a conexão e tente de novo.");
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const error = new Error(result?.error || "Não foi possível concluir a ação da integração.");
    error.status = response.status;
    throw error;
  }
  return result;
}

export async function showIntegrations(panel, params, operations = false) {
  const heading = element("div", "heading");
  const select = element("select");
  const field = element("label", "integration-filter", "Sistema");
  const requested = params.get("sistema") ?? params.get("ferramenta");
  const catalog = operations ? ["avera", "mentoria"] : Object.keys(systems);
  const active = catalog.includes(requested) ? requested : "avera";

  for (const system of catalog) {
    const option = element("option", "", applications[system].name);
    option.value = system;
    select.append(option);
  }
  select.value = active;
  select.addEventListener("change", () => location.assign(integrationHref(select.value, operations)));
  field.append(select);
  heading.append(element("h1", "", operations ? "Operações de suporte" : "Integrações"), field);
  panel.append(heading);

  const content = element("div", "integration-content");
  panel.append(content);
  if (operations && active === "mentoria") {
    const {mountMentoriaSupport} = await import("./integrations/mentoria-support.js");
    return mountMentoriaSupport(content, params);
  }
  const system = operations ? {load: () => import("./integrations/avera-support.js")} : systems[active];
  const bridge = operations ? "avera-support" : active;
  const name = applications[active].name;
  if (!system.load) {
    content.append(section(name, system.message));
    return;
  }
  async function load() {
    const pending = element("p", "hint", "Consultando a integração…");
    pending.setAttribute("role", "status");
    const controls = element("div", "integration-content");
    content.replaceChildren(pending, controls);
    try {
      const {mountIntegration} = await system.load();
      const cleanup = await mountIntegration(controls, {system: bridge, request: (action, input) => requestIntegration(bridge, action, input)});
      if (typeof cleanup === "function") window.addEventListener("pagehide", cleanup, {once: true});
      pending.remove();
    } catch (error) {
      const card = section(name);
      const feedback = element("p", "notice", error instanceof TypeError
        ? "Não foi possível abrir os controles desta integração."
        : error.message);
      feedback.setAttribute("role", "alert");
      card.append(feedback, error.status === 401
        ? link(loginPath(integrationHref(active, operations)), "Entrar no Hub", "primary")
        : button("Tentar novamente", load, true));
      content.replaceChildren(card);
    }
  }
  await load();
}
