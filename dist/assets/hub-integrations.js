import {element, link} from "./hub-common.js";

const systems = {
  avera: {
    name: "AVERA",
    providers: [
      ["Clinicorp", "Conexão por unidade, sincronização e histórico."],
      ["Meta", "Monitoramento de eventos da integração."]
    ],
    screen: {app:"avera", role:"support"}
  },
  nezva: {
    name: "NEZVA",
    providers: [["Clinicorp", "Dados de pacientes, planejamentos e envio de documentos."]],
    availability: "O NEZVA usa a conexão Clinicorp do AVERA. A conexão é administrada pelo AVERA."
  },
  lyvra: {
    name: "LYVRA",
    providers: [
      ["Clinicorp", "Validação e sincronização de pagamentos e notas por unidade."],
      ["WhatsApp Business", "Conexão da Meta e configuração de lembretes."]
    ],
    screen: {app:"lyvra", role:"suporte"}
  },
  sterya: {
    name: "STERYA",
    providers: [["Clinicorp", "Consulta de pacientes e procedimentos por unidade."]],
    availability: "A conexão do Clinicorp é configurada no ambiente do STERYA."
  },
  mentoria: {
    name: "CEO Club Mentoria",
    providers: [["Supabase", "Autenticação e banco de dados da Mentoria."]],
    availability: "A infraestrutura é administrada no projeto Supabase da Mentoria."
  },
  central: {
    name: "Central de Suporte",
    providers: [["WhatsApp Business", "Avisos de chamados e aprovações."]],
    availability: "O status do WhatsApp da Central ainda não está disponível no Hub."
  }
};

function integrationHref(system, open = false) {
  const query = new URLSearchParams({aba:"integracoes"});
  if (system) query.set("sistema", system);
  if (open) query.set("ferramenta", system);
  return "/suporte/?" + query;
}

function canOpen(system, grants) {
  if (!system.screen) return false;
  const grant = grants.get(system.screen.app);
  return grant?.ready === true && grant.role === system.screen.role;
}

function availability(system, grants) {
  if (!system.screen) return system.availability;
  const grant = grants.get(system.screen.app);
  if (!grant) return "Seu usuário precisa de um vínculo de suporte com este sistema para abrir o painel.";
  if (!grant.ready) return "O painel deste sistema ainda não está conectado ao Hub.";
  return "Seu perfil neste sistema precisa de permissão de suporte para abrir o painel.";
}

function integrationCard(id, system, grants) {
  const card = element("section", "admin-box");
  card.append(element("h2", "", system.name));
  const providers = element("dl");
  for (const [provider, description] of system.providers) {
    const entry = element("div", "integration-provider");
    entry.append(element("dt", "", provider), element("dd", "", description));
    providers.append(entry);
  }
  card.append(providers);
  if (canOpen(system, grants)) {
    card.append(link(integrationHref(id, true), "Abrir integrações do " + system.name, "secondary"));
  } else {
    card.append(element("p", "hint", availability(system, grants)));
    if (id === "nezva") card.append(link(integrationHref("avera"), "Ver Clinicorp no AVERA", "subtle-link"));
  }
  return card;
}

export function showIntegrations(panel, params, grants, openScreen) {
  const heading = element("div", "heading");
  heading.append(element("h1", "", "Integrações"));

  const active = params.get("ferramenta");
  const selected = params.get("sistema") ?? active;
  const systemId = Object.hasOwn(systems, selected) ? selected : "";
  const label = element("label", "integration-filter", "Sistema");
  const filter = element("select");
  const all = element("option", "", "Todos os sistemas");
  all.value = "";
  filter.append(all);
  for (const [id, system] of Object.entries(systems)) {
    const option = element("option", "", system.name);
    option.value = id;
    filter.append(option);
  }
  filter.value = systemId;
  filter.addEventListener("change", () => location.assign(integrationHref(filter.value)));
  label.append(filter);
  heading.append(label);
  panel.append(heading);

  const system = systems[systemId];
  if (system && active === systemId && canOpen(system, grants)) {
    return openScreen(system.screen.app, "Integrações · " + system.name);
  }
  const list = element("div", "integration-grid");
  for (const [id, definition] of Object.entries(systems)) {
    if (!systemId || id === systemId) list.append(integrationCard(id, definition, grants));
  }
  panel.append(list);
}
