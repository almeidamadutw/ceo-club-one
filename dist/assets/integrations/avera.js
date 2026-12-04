import {element, notice} from "../hub-common.js";
import {button, section} from "./controls.js";

const statuses = {
  pending_access: "Aguardando acesso à API",
  ready: "Pronta para sincronizar",
  syncing: "Sincronizando",
  connected: "Operando",
  error: "Atenção necessária",
  paused: "Sincronização pausada"
};
const errors = {
  BUSINESS_ALREADY_MAPPED: "Essa unidade do Clinicorp já está vinculada a outra unidade.",
  BUSINESS_NOT_FOUND: "O Clinicorp não retornou a unidade autorizada para esta conexão.",
  BUSINESS_REQUIRED: "Escolha uma unidade retornada pelo Clinicorp.",
  CLINIC_ALREADY_MAPPED: "A unidade já está vinculada. Atualize o painel para ver a conexão.",
  CLINIC_IDS_NOT_CONFIGURED: "Vincule a unidade antes de sincronizar.",
  CLINIC_REQUIRED: "Selecione uma unidade autorizada.",
  CLINICORP_CONNECTION_NOT_CONFIGURED: "As credenciais da unidade no Clinicorp precisam ser configuradas.",
  CLINICORP_HTTP_401: "O Clinicorp recusou as credenciais da unidade.",
  CLINICORP_HTTP_403: "O Clinicorp recusou as credenciais da unidade.",
  CLINICORP_OPERATION_FAILED: "O Clinicorp não concluiu a operação. Consulte o histórico da integração.",
  FORBIDDEN: "Seu perfil de suporte não tem acesso a esta unidade.",
  NEZVA_SYNC_UNAVAILABLE: "A janela de sincronização do NEZVA está indisponível.",
  RATE_LIMIT_EXCEEDED: "O Clinicorp atingiu o limite de requisições. Aguarde para tentar novamente.",
  INTEGRATION_UNAVAILABLE: "A integração está temporariamente indisponível."
};

const dateTime = new Intl.DateTimeFormat("pt-BR", {dateStyle:"short", timeStyle:"short", timeZone:"America/Sao_Paulo"});
const number = new Intl.NumberFormat("pt-BR");
const count = (value) => number.format(Number.isFinite(value) ? value : 0);
const messageFor = (code) => errors[code] || code || "Não foi possível completar a operação.";
const day = (value) => value ? dateTime.format(new Date(value)) : "—";
const dateOnly = (value) => value ? value.split("-").reverse().join("/") : "—";

function facts(entries) {
  const list = element("dl", "fields");
  for (const [label, value] of entries) {
    const item = element("div", "integration-provider");
    item.append(element("dt", "", label), element("dd", "", value));
    list.append(item);
  }
  return list;
}

function table(events) {
  const frame = element("div", "integration-table");
  const grid = element("table");
  const header = element("thead");
  const row = element("tr");
  for (const title of ["Provedor", "Evento", "Situação", "Recebido", "Diagnóstico"]) {
    const cell = element("th", "", title);
    cell.scope = "col";
    row.append(cell);
  }
  header.append(row);
  const body = element("tbody");
  for (const event of events) {
    const record = element("tr");
    const values = [event.provider === "meta" ? "Meta" : "Clinicorp", event.event_type, event.status, day(event.received_at), event.error_message ? messageFor(event.error_message) : "—"];
    for (const value of values) record.append(element("td", "", value || "—"));
    body.append(record);
  }
  grid.append(header, body);
  frame.append(grid);
  return frame;
}

export async function mountIntegration(container, {system, request}) {
  const nezva = system === "nezva";
  const picker = element("label", "integration-filter", "Unidade");
  const unitSelect = element("select");
  picker.append(unitSelect);
  picker.hidden = true;

  const controls = element("div", "integration-actions");
  const feedback = element("p", "notice");
  feedback.hidden = true;
  feedback.setAttribute("role", "status");
  const entries = element("div", "integration-content");
  const refresh = button("Atualizar dados", () => operate(() => load(unitSelect.value)));
  controls.append(refresh);
  const toolbar = element("div", "admin-box");
  toolbar.append(picker, controls, feedback);
  container.append(toolbar, entries);

  let snapshot;
  let businesses = [];
  let working = false;
  let buttons = [];

  function render() {
    entries.replaceChildren();
    buttons = [];
    unitSelect.disabled = refresh.disabled = working;
    if (!snapshot) {
      entries.append(section("Clinicorp", working ? "Consultando a conexão…" : "Atualize os dados para consultar a integração."));
      return;
    }
    const state = snapshot.connection;
    const ready = snapshot.readiness;
    const unit = snapshot.units.find((item) => item.unit === snapshot.unit);
    const connection = section("Clinicorp", nezva ? "Conexão compartilhada com o AVERA." : "Conexão do Clinicorp nesta unidade.");
    connection.append(facts([
      ["Unidade", unit?.name || "—"],
      ["Situação", statuses[state?.status] || (ready.mapped ? "Vinculada" : "Aguardando vínculo")],
      ["Credenciais", ready.configured ? "Configuradas" : "Configuração pendente"],
      ["BusinessId", ready.businessId || "Aguardando vínculo"],
      ["Última tentativa", day(nezva ? snapshot.nezva?.last_attempt_at : state?.last_attempt_at)],
      ["Última sincronização", day(nezva ? snapshot.nezva?.last_success_at : state?.last_success_at)],
      ["Intervalo planejado", (state?.sync_interval_minutes || 15) + " minutos"]
    ]));
    const currentError = nezva ? snapshot.nezva?.last_error || state?.last_error : state?.last_error;
    if (currentError) connection.append(element("p", "hint", messageFor(currentError)));
    if (!ready.mapped) {
      const checklist = element("details");
      checklist.open = true;
      checklist.append(element("summary", "", "Requisitos da conexão"), facts([
        ["URL oficial da API", ready.hasBaseUrl ? "Configurada" : "Pendente"],
        ["Usuário API", ready.hasUsername ? "Configurado" : "Pendente"],
        ["Token API", ready.hasApiKey ? "Configurado" : "Pendente"],
        ["Assinante Clinicorp", ready.hasSubscriberId ? "Configurado" : "Pendente"]
      ]));
      connection.append(checklist);
    }

    const actions = element("div", "integration-actions");
    const action = ready.mapped
      ? button("Sincronizar agora", () => operate(sync), true)
      : button("Testar conexão e buscar unidades", () => operate(discover), true);
    actions.append(action);
    buttons.push(action);
    connection.append(actions);

    if (!ready.mapped && businesses.length) {
      const businessField = element("label", "", "Unidade retornada pelo Clinicorp");
      const select = element("select");
      for (const business of businesses) {
        const option = element("option", "", business.address ? business.name + " · " + business.address : business.name);
        option.value = business.id;
        select.append(option);
      }
      select.value = businesses[0].id;
      businessField.append(select);
      const map = button("Vincular esta unidade", () => operate(() => linkBusiness(select.value)), true);
      buttons.push(select, map);
      connection.append(businessField, map);
    }
    entries.append(connection);

    if (nezva && snapshot.nezva) {
      const window = snapshot.nezva;
      const progress = section("Janela do NEZVA");
      progress.append(facts([
        ["Último período", dateOnly(window.last_window_from) + " a " + dateOnly(window.last_window_to)],
        ["Próximo período", dateOnly(window.scan_cursor)],
        ["Agendamentos no último ciclo", count(window.synced_count)]
      ]));
      entries.append(progress);
    }

    if (!nezva) {
      const metaEvents = snapshot.events.filter((event) => event.provider === "meta");
      const latest = metaEvents[0];
      const meta = section("Aplicativos Meta");
      meta.append(facts([
        ["Situação", !latest ? "Aguardando eventos" : latest.status === "processado" ? "Operando" : latest.status === "falhou" ? "Atenção necessária" : "Processando"],
        ["Último evento", day(latest?.received_at)],
        ["Falhas entre os eventos exibidos", count(metaEvents.filter((item) => item.status === "falhou").length)]
      ]));
      entries.append(meta);
    }

    const run = snapshot.backfill;
    if (run) {
      const states = {queued:"Na fila", running:"Em andamento", retrying:"Aguardando nova tentativa", completed:"Concluída"};
      const history = section("Carga histórica do Clinicorp");
      history.append(facts([
        ["Situação", states[run.status] || run.status],
        ["Período da carga", dateOnly(run.history_started_on) + " a " + dateOnly(run.through_date)],
        ["Período em processamento", dateOnly(run.in_flight_from || run.next_from)],
        ["Meses processados", count(run.months_processed)],
        ["Pacientes", count(run.patients_created)],
        ["Agendamentos", count(run.appointments_processed)],
        ["Orçamentos", count(run.budgets_processed)],
        ["Fechamentos", count(run.closed_processed)],
        ["Primeiras avaliações", count(run.first_evaluations_selected)]
      ]));
      if (run.last_error) history.append(element("p", "hint", messageFor(run.last_error)));
      entries.append(history);
    }

    const history = section("Eventos recentes");
    history.append(snapshot.events.length ? table(snapshot.events) : element("p", "hint", "Nenhum evento registrado nesta unidade."));
    entries.append(history);
    for (const control of buttons) control.disabled = working;
  }

  async function load(unit) {
    const result = await request("status", unit ? {unit} : {});
    snapshot = result;
    unitSelect.replaceChildren();
    for (const item of snapshot.units) {
      const option = element("option", "", item.name);
      option.value = item.unit;
      unitSelect.append(option);
    }
    unitSelect.value = snapshot.unit;
    picker.hidden = false;
  }

  async function discover() {
    const result = await request("discover", {unit:snapshot.unit});
    businesses = result.businesses;
    const message = businesses.length ? "Conexão testada. Confira a unidade retornada antes de vincular." :
      "A conexão respondeu, mas o Clinicorp não retornou a unidade configurada.";
    notice(feedback, message, Boolean(businesses.length));
  }

  async function linkBusiness(businessId) {
    const unit = snapshot.unit;
    const result = await request("map-business", {unit, businessId});
    businesses = [];
    notice(feedback, (result.business?.name || "Unidade") + " vinculada ao Clinicorp.", true);
    try { await load(unit); } catch {
      snapshot = null;
      notice(feedback, "Unidade vinculada. Atualize os dados para consultar a conexão.", true);
    }
  }

  async function sync() {
    const unit = snapshot.unit;
    const result = await request("sync", {unit});
    const resultMessage = result.idle ? "Nenhuma janela do NEZVA está disponível para processar neste momento." : nezva
      ? "Sincronização concluída. Agendamentos processados: " + count(result.appointments) + "."
      : "Sincronização concluída. " + count(result.patients) + " pacientes novos, " + count(result.appointments) + " agendamentos e " + count(result.estimates) + " orçamentos.";
    notice(feedback, resultMessage, true);
    try { await load(unit); } catch {
      notice(feedback, resultMessage + " Atualize os dados para conferir o status da conexão.", true);
    }
  }

  async function operate(task) {
    if (working) return;
    working = true;
    notice(feedback, "");
    refresh.disabled = unitSelect.disabled = true;
    for (const control of buttons) control.disabled = true;
    toolbar.setAttribute("aria-busy", "true");
    try { await task(); } catch (error) {
      notice(feedback, messageFor(error.message));
    } finally {
      working = false;
      toolbar.removeAttribute("aria-busy");
      render();
    }
  }

  unitSelect.addEventListener("change", () => {
    const next = unitSelect.value;
    snapshot = null;
    businesses = [];
    render();
    void operate(() => load(next));
  });
  await load();
  render();
}
