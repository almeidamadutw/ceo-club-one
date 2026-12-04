import {element, link} from "../hub-common.js";
import {button, section, status} from "./controls.js";

const sections = {
  transfers: {
    title: "Trocas protegidas",
    action: "list-transfers",
    filters: {all: "Todas", pending: "Pendentes", history: "Histórico"},
    empty: "Nenhuma solicitação encontrada.",
  },
  tickets: {
    title: "Chamados do AVERA e do NEZVA",
    action: "list-tickets",
    filters: {all: "Todos", professional: "Cadastro de dentista"},
    empty: "Nenhum chamado encontrado.",
  },
  audit: {
    title: "Auditoria",
    action: "list-audit",
    filters: {all: "Todas", access: "Acessos", lead: "Leads", follow: "Follow", transfer: "Trocas",
      ticket: "Chamados", integration: "Integrações"},
    empty: "Nenhum evento registrado.",
  },
  access: {
    title: "Acessos do AVERA",
    action: "list-access",
    empty: "Nenhum acesso encontrado.",
  },
};

const labels = {
  pending: "Aguardando análise", approved: "Aprovada", rejected: "Rejeitada",
  open: "Aberto", in_progress: "Em atendimento", resolved: "Resolvido",
  access: "Acesso", data: "Dados", integration: "Integração", system: "Sistema",
  low: "Baixa", normal: "Normal", high: "Alta", urgent: "Urgente",
  member: "Membro", leader: "Liderança", support: "Suporte",
  lead_created: "Lead cadastrado", lead_owner_changed: "Responsável alterado",
  budget_registered: "Orçamento registrado", lead_stage_changed: "Etapa do lead alterada",
  follow_step_completed: "Etapa de follow concluída", transfer_requested: "Troca solicitada",
  automatic_transfer: "Transferência automática", transfer_resolved: "Solicitação decidida",
  ticket_created: "Chamado aberto", ticket_status_changed: "Situação do chamado alterada",
  access_blocked: "Acesso bloqueado", access_unblocked: "Acesso desbloqueado",
  activation_code_regenerated: "Código de ativação renovado", access_created: "Novo acesso criado",
  nezva_access_granted: "Acesso ao NEZVA liberado", hub_support_operation: "Ação registrada no CEO Club Hub",
};

const specialties = {
  ortodontia: "Ortodontia", estetica: "Estética", clinica: "Clínica geral e periodontia",
  cirurgia: "Cirurgia", implantodontia: "Implantodontia", protese: "Prótese",
  ppfAnterior: "PPF anterior", dtm: "DTM", endodontia: "Endodontia",
};

const dateFormat = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo",
});

const label = key => labels[key] ?? key?.replaceAll("_", " ") ?? "";
const moment = value => value && Number.isFinite(Date.parse(value)) ? dateFormat.format(new Date(value)) : "";
const details = values => values.filter(Boolean).join(" · ");
const newTicket = "/suporte/?novo=1&sistema=avera";

function select(options, title) {
  const field = element("label", "integration-filter", title);
  const control = element("select");
  for (const [value, text] of options) {
    const option = element("option", "", text);
    option.value = value;
    control.append(option);
  }
  field.append(control);
  return {field, control};
}

function row(title, description) {
  const card = element("article", "avera-support-record");
  card.append(element("h3", "", title));
  if (description) card.append(element("p", "hint", description));
  return card;
}

function transfer(item, manage) {
  const automatic = item.reason?.startsWith("Transferência automática para CRC de integração");
  const card = row(item.patient_name, details([
    automatic ? "Automática" : label(item.status),
    [item.current_owner, item.requested_owner].filter(Boolean).join(" → "),
    item.requester && "Solicitado por " + item.requester,
    item.reviewer && "Decidido por " + item.reviewer,
    moment(item.resolved_at || item.created_at),
  ]));
  if (item.reason) card.append(element("p", "", item.reason));
  if (item.review_note) card.append(element("p", "", item.review_note));
  if (item.status !== "pending" || !manage) return card;

  const review = element("form", "avera-support-review");
  const note = element("textarea");
  note.rows = 2;
  note.maxLength = 1500;
  const noteField = element("label", "", "Observação da decisão");
  noteField.append(note);
  const reject = button("Rejeitar", () => manage(review, "resolve-transfer",
    {id: item.id, decision: "rejected", note: note.value}));
  const approve = button("Aprovar troca", () => manage(review, "resolve-transfer",
    {id: item.id, decision: "approved", note: note.value}), true);
  review.addEventListener("submit", event => event.preventDefault());
  review.append(noteField, reject, approve);
  card.append(review);
  return card;
}

function ticket(item, manage) {
  const card = row(item.title, details([label(item.priority), label(item.category), label(item.status), moment(item.updated_at)]));
  card.append(element("p", "", item.description));
  if (item.planning_professional) {
    const professional = item.planning_professional;
    card.append(element("p", "", details([
      professional.name,
      specialties[professional.specialty] ?? "Especialidade a definir",
      professional.evaluator && "Dentista avaliador",
    ])));
  }
  if (item.resolution_notes) card.append(element("p", "", item.resolution_notes));
  if (!manage) return card;

  const actions = element("div", "integration-actions");
  const next = {
    open: ["Iniciar atendimento", "in_progress"],
    in_progress: ["Marcar resolvido", "resolved"],
    resolved: ["Reabrir", "open"],
  }[item.status];
  if (next) actions.append(button(next[0], () => manage(actions, "update-ticket", {id: item.id, status: next[1]})));
  if (item.planning_professional && item.status !== "resolved") {
    actions.append(button("Cadastrar dentista", () => manage(actions, "approve-professional", {id: item.id}), true));
  }
  card.append(actions);
  return card;
}

function audit(item) {
  return row(label(item.action), details([
    item.target_label || label(item.target_type), item.actor_name || "Sistema",
    item.details?.decision && label(item.details.decision),
    item.details?.toStatus && label(item.details.toStatus), moment(item.created_at),
  ]));
}

function access(item, manage) {
  const situation = !item.active ? "Bloqueado" : item.is_activated ? "Ativo" : "Aguardando ativação";
  const card = row(item.full_name, details([item.login_identifier, label(item.role), ...item.units, situation]));
  const expiry = moment(item.activation_expires_at);
  if (!item.is_activated && expiry) card.append(element("p", "hint", "Código válido até " + expiry));
  if (!manage || !item.can_manage) return card;
  const actions = element("div", "integration-actions");
  const command = item.active ? "Bloquear" : "Desbloquear";
  actions.append(button(command, () => {
    if (window.confirm(command + " o acesso de " + item.full_name + "?")) {
      return manage(actions, "set-access-active", {email: item.email, active: !item.active});
    }
  }));
  if (item.active && !item.is_activated) {
    actions.append(button("Novo código", () => manage(actions, "regenerate-access-code", {email: item.email})));
  }
  card.append(actions);
  return card;
}

const renderers = {transfers: transfer, tickets: ticket, audit, access};

export async function mountIntegration(container, {request}) {
  const {clinics} = await request("status");
  if (!clinics?.length) {
    container.append(section("Operação do AVERA e do NEZVA", "Nenhuma unidade está disponível para seu perfil da Central."));
    return;
  }

  const controls = section("Filas por unidade");
  const unit = select(clinics.map(clinic => [clinic.id, clinic.name]), "Unidade");
  const page = select(Object.entries(sections).map(([key, value]) => [key, value.title]), "Fila");
  const toolbar = element("div", "avera-support-toolbar");
  toolbar.append(unit.field, page.field);
  const content = element("div", "integration-content");
  controls.append(toolbar);
  container.append(controls, content);

  let generation = 0;

  async function openQueue() {
    const position = ++generation;
    const name = page.control.value;
    const config = sections[name];
    const clinic = clinics.find(item => item.id === unit.control.value);
    const queue = section(config.title);
    const feedback = element("p", "notice");
    feedback.setAttribute("role", "status");
    feedback.hidden = true;
    const code = element("div", "avera-support-record");
    code.hidden = true;
    code.setAttribute("aria-live", "polite");
    const results = element("div", "avera-support-list");
    const actions = element("div", "integration-actions");
    let filters;
    let search;
    let offset = 0;

    if (config.filters) {
      filters = select(Object.entries(config.filters), "Filtro");
      actions.append(filters.field);
      filters.control.addEventListener("change", () => load());
    }
    if (name === "access") {
      const form = element("form", "avera-support-search");
      const field = element("label", "", "Buscar por nome ou usuário");
      search = element("input");
      search.type = "search";
      search.maxLength = 150;
      field.append(search);
      const submit = element("button", "secondary", "Buscar");
      submit.type = "submit";
      form.append(field, submit);
      form.addEventListener("submit", event => { event.preventDefault(); void load(); });
      queue.append(form);
      actions.append(link("/suporte/?aba=gerenciar-acessos", "Gerenciar contas do Hub", "secondary"));
    }
    if (name === "tickets") actions.append(link(newTicket, "Abrir chamado", "primary"));
    if (!clinic.canManage && name !== "audit") {
      queue.append(element("p", "hint", "Seu perfil central permite consultar esta unidade. Para decidir ou alterar registros históricos, vincule seu perfil ativo de suporte do AVERA em Acessos."));
    }

    const refresh = button("Atualizar", () => load());
    const more = button("Carregar mais", () => load(true));
    more.hidden = true;
    actions.append(refresh);
    queue.append(actions, code, feedback, results, more);
    content.replaceChildren(queue);

    let loadNumber = 0;
    let updating = false;

    async function load(append = false) {
      const currentLoad = ++loadNumber;
      refresh.disabled = more.disabled = true;
      if (!append) offset = 0;
      if (!updating) status(feedback, "Consultando a fila…");
      try {
        const response = await request(config.action, {
          clinicId: clinic.id, filter: filters?.control.value ?? "all", search: search?.value ?? "", offset,
        });
        if (generation !== position || currentLoad !== loadNumber) return;
        if (!append) results.replaceChildren();
        for (const item of response.items) {
          results.append(renderers[name](item, clinic.canManage ? manage : null));
        }
        if (!results.children.length) results.append(element("p", "hint", config.empty));
        offset += response.items.length;
        more.hidden = !response.hasMore;
        if (!updating) status(feedback, "");
      } catch (error) {
        if (generation !== position || currentLoad !== loadNumber) return;
        status(feedback, error.message);
      } finally {
        if (generation === position && currentLoad === loadNumber) refresh.disabled = more.disabled = false;
      }
    }

    async function manage(group, action, input) {
      if (updating) return;
      updating = true;
      group.querySelectorAll("button").forEach(node => { node.disabled = true; });
      status(feedback, "Salvando…");
      code.hidden = true;
      code.replaceChildren();
      try {
        const result = await request(action, {clinicId: clinic.id, ...input});
        if (generation !== position) return;
        status(feedback, "Ação registrada.", true);
        if (result.activationCode) {
          code.append(element("strong", "", "Código de ativação"), element("p", "", result.activationCode),
            element("p", "hint", "Válido até " + moment(result.expiresAt)));
          code.hidden = false;
        }
        await load();
      } catch (error) {
        if (generation === position) status(feedback, error.message);
      } finally {
        updating = false;
        group.querySelectorAll("button").forEach(node => { node.disabled = false; });
      }
    }

    await load();
  }

  unit.control.addEventListener("change", () => openQueue());
  page.control.addEventListener("change", () => openQueue());
  await openQueue();
}
