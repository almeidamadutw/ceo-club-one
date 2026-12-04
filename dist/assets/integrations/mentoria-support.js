import {element, notice} from "../hub-common.js";
import {button, section} from "./controls.js";

const states = ["Pago", "Pendente", "Atrasado", "Cancelado"];
const paymentMethods = ["Crédito", "Débito", "Pix", "Boleto", "Dinheiro"];
const timezone = "America/Sao_Paulo";
const amount = new Intl.NumberFormat("pt-BR", {style: "currency", currency: "BRL"});
const time = new Intl.DateTimeFormat("pt-BR", {dateStyle: "short", timeStyle: "short", timeZone: timezone});
const localDate = new Intl.DateTimeFormat("sv-SE", {dateStyle: "short", timeZone: timezone});
const day = value => value?.split("-").reverse().join("/") || "—";
const moment = value => value ? time.format(new Date(value)) : "—";
const terms = value => String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const humanize = value => value?.replaceAll("_", " ") || "—";
const actionName = value => ({
  criacao_usuario: "Criação de usuário",
  exclusao_usuario: "Exclusão de usuário",
  atualizacao_usuario: "Atualização de usuário",
  reset_senha: "Redefinição de senha",
  reset_senha_liberado: "Recuperação liberada",
  recuperacao_senha_encaminhada: "Recuperação encaminhada",
  recuperacao_senha_concluida: "Recuperação concluída",
  reset_senha_envio_falhou: "Falha no envio de senha",
  ticket_respondido: "Chamado respondido",
  ticket_resolvido: "Chamado resolvido",
  alteracao_status: "Alteração de status",
}[value] || humanize(value));

async function request(action, input = {}) {
  const response = await fetch("/api/mentoria-support", {
    method: "POST", credentials: "same-origin", headers: {"Content-Type": "application/json"},
    body: JSON.stringify({action, input}), cache: "no-store", redirect: "error",
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || "Não foi possível consultar a Mentoria.");
  return result;
}

function field(label, control) {
  const wrapper = element("label", "", label);
  wrapper.append(control);
  return wrapper;
}

function select(values, title) {
  const control = element("select");
  if (title) control.add(new Option(title, ""));
  for (const item of values) control.add(new Option(item.label ?? item, item.value ?? item));
  return control;
}

function table(columns) {
  const wrap = element("div", "integration-table");
  const grid = element("table");
  const head = grid.createTHead().insertRow();
  for (const column of columns) {
    const label = element("th", "", column);
    label.scope = "col";
    head.append(label);
  }
  const body = grid.createTBody();
  wrap.append(grid);
  return {
    wrap,
    render(rows, empty) {
      body.replaceChildren();
      if (!rows.length) {
        const cell = body.insertRow().insertCell();
        cell.colSpan = columns.length;
        cell.textContent = empty;
      }
      for (const row of rows) {
        const record = body.insertRow();
        for (const value of row) {
          const cell = record.insertCell();
          if (value instanceof Node) cell.append(value); else cell.textContent = value || "—";
        }
      }
    },
  };
}

async function supportLogs(root) {
  const box = section("Histórico técnico", "Últimos 200 registros da Mentoria.");
  const status = element("p", "notice");
  status.setAttribute("role", "status");
  const filters = element("div", "fields");
  const search = element("input");
  search.type = "search";
  search.placeholder = "Ação, responsável ou referência";
  const action = select([], "Todas as ações");
  filters.append(field("Buscar registro", search), field("Ação", action));
  const list = table(["Data", "Ação", "Descrição", "Responsável", "Referência"]);
  let logs = [];
  function render() {
    const query = terms(search.value.trim());
    const visible = logs.filter(log => (!action.value || log.acao === action.value) && terms([
      actionName(log.acao), log.descricao, log.suporte_nome, log.suporte_email, log.entidade, log.entidade_id,
    ].join(" ")).includes(query));
    list.render(visible.map(log => [
      moment(log.created_at), actionName(log.acao), log.descricao,
      [log.suporte_nome, log.suporte_email].filter(Boolean).join(" · "),
      [humanize(log.entidade), log.entidade_id].filter(Boolean).join(" · "),
    ]), "Nenhum registro encontrado.");
  }
  const refresh = button("Atualizar histórico", refreshLogs);
  async function refreshLogs() {
    refresh.disabled = true;
    notice(status, "Carregando histórico…", true);
    try {
      ({logs} = await request("logs"));
      const active = action.value;
      action.replaceChildren(new Option("Todas as ações", ""), ...[...new Set(logs.map(log => log.acao))]
        .sort((a, b) => actionName(a).localeCompare(actionName(b), "pt-BR"))
        .map(value => new Option(actionName(value), value)));
      if ([...action.options].some(option => option.value === active)) action.value = active;
      render();
      notice(status, "");
    } catch (error) { notice(status, error.message); }
    finally { refresh.disabled = false; }
  }
  search.oninput = action.onchange = render;
  box.append(filters, refresh, status, list.wrap);
  root.append(box);
  await refreshLogs();
}

function openAdjustment(charge, root, onSaved) {
  const modal = element("dialog");
  const title = element("h2", "", "Ajustar cobrança");
  title.id = "mentoria-adjustment-title";
  modal.setAttribute("aria-labelledby", title.id);
  const info = element("p", "hint", [charge.mentorado_nome, charge.titulo].filter(Boolean).join(" · "));
  const form = element("form", "form-stack");
  const due = Object.assign(element("input"), {type: "date", value: charge.data_vencimento, required: true});
  const paid = Object.assign(element("input"), {type: "date", value: charge.data_pagamento || ""});
  const state = select(states);
  state.value = charge.status;
  const methods = select(paymentMethods, "Sem forma registrada");
  methods.value = charge.forma_pagamento || "";
  const reason = Object.assign(element("textarea"), {rows: 4, minLength: 10, maxLength: 500, required: true});
  const status = element("p", "notice");
  status.setAttribute("role", "alert");
  status.hidden = true;
  function updatePayment() {
    paid.disabled = state.value !== "Pago";
    paid.required = !paid.disabled;
    if (paid.required && !paid.value) paid.value = localDate.format(new Date());
  }
  state.onchange = updatePayment;
  updatePayment();
  const save = Object.assign(element("button", "primary", "Salvar ajuste"), {type: "submit"});
  const close = button("Cancelar", () => modal.close());
  const fields = element("div", "fields");
  fields.append(field("Vencimento", due), field("Status", state),
    field("Forma de pagamento", methods), field("Data do pagamento", paid));
  const controls = element("div", "integration-actions");
  controls.append(save, close);
  form.append(fields, field("Motivo do ajuste", reason), status, controls);
  modal.append(title, info, form);
  modal.addEventListener("close", () => modal.remove());
  modal.addEventListener("cancel", event => { if (close.disabled) event.preventDefault(); });
  form.onsubmit = async event => {
    event.preventDefault();
    save.disabled = close.disabled = true;
    notice(status, "");
    try {
      await request("finance-adjust", {
        id: charge.id, version: charge.updated_at, status: state.value,
        dueDate: due.value, paidDate: paid.disabled ? null : paid.value,
        paymentMethod: methods.value, reason: reason.value,
      });
      modal.close();
      await onSaved();
    } catch (error) { notice(status, error.message); }
    finally { save.disabled = close.disabled = false; }
  };
  root.append(modal);
  modal.showModal();
}

function contractKey(charge) {
  return charge.grupo_id || [charge.mentorado_id, charge.valor_total].join(":");
}

function financesByContract(charges) {
  const totals = new Map();
  for (const charge of charges) {
    const key = contractKey(charge);
    const last = totals.get(key);
    totals.set(key, {
      total: Math.round(Number(charge.valor_total || 0) * 100),
      sum: (last?.sum || 0) + Math.round(Number(charge.valor_parcela || 0) * 100),
    });
  }
  return totals;
}

async function supportFinance(root) {
  const box = section("Diagnóstico financeiro");
  const status = element("p", "notice");
  status.setAttribute("role", "status");
  const totals = element("p", "hint");
  const search = Object.assign(element("input"), {type: "search", placeholder: "Mentorado, e-mail, código ou cobrança"});
  const state = select(states, "Todos");
  const inconsistencies = Object.assign(element("input"), {type: "checkbox"});
  const filter = element("div", "fields");
  filter.append(field("Buscar cobrança", search), field("Status da parcela", state));
  const inconsistentLabel = element("label", "check");
  inconsistentLabel.append(inconsistencies, document.createTextNode("Somente inconsistências"));
  const chargesTable = table(["Mentorado", "Cobrança", "Parcela", "Vencimento", "Pagamento", "Status", "Ajuste"]);
  const audit = section("Histórico de cobranças");
  const auditTable = table(["Data", "Ação", "Status", "Motivo", "Responsável"]);
  audit.append(auditTable.wrap);
  let charges = [];
  let canAdjust = false;
  function render() {
    const query = terms(search.value.trim());
    const rows = charges.filter(charge => (!state.value || charge.status === state.value) &&
      (!inconsistencies.checked || charge.inconsistent) && terms([
        charge.titulo, charge.forma_pagamento, charge.status, charge.mentorado_nome, charge.mentorado_email, charge.codigo_inscricao,
      ].join(" ")).includes(query));
    chargesTable.render(rows.map(charge => [
      [charge.mentorado_nome, charge.codigo_inscricao].filter(Boolean).join(" · "),
      charge.titulo, [charge.parcela_atual + "/" + charge.quantidade_parcelas, amount.format(charge.valor_parcela)].join(" · "),
      day(charge.data_vencimento), [day(charge.data_pagamento), charge.forma_pagamento].filter(Boolean).join(" · "),
      charge.status + (charge.inconsistent ? " · Inconsistência" : ""),
      canAdjust ? button("Ajustar", () => openAdjustment(charge, root, () => refreshFinance("Ajuste salvo e auditado."))) : "—",
    ]), "Nenhuma cobrança encontrada.");
  }
  const refresh = button("Atualizar cobranças", () => refreshFinance());
  async function refreshFinance(success = "") {
    refresh.disabled = true;
    notice(status, success || "Carregando cobranças…", true);
    try {
      const result = await request("finance");
      canAdjust = result.canAdjust === true;
      const contracts = financesByContract(result.charges);
      const today = localDate.format(new Date());
      charges = result.charges.map(charge => {
        const group = contracts.get(contractKey(charge));
        const status = charge.status === "Pendente" && charge.data_vencimento < today ? "Atrasado" : charge.status;
        return {...charge, status, inconsistent: group.sum !== group.total || ((status === "Pago") !== Boolean(charge.data_pagamento))};
      });
      const active = charges.filter(charge => charge.status !== "Cancelado");
      const open = active.filter(charge => charge.status !== "Pago");
      totals.textContent = [
        contracts.size + " contrato(s)", active.length + " parcela(s)",
        amount.format(open.reduce((sum, charge) => sum + Number(charge.valor_parcela), 0)) + " em aberto",
        charges.filter(charge => charge.status === "Atrasado").length + " em atraso",
        charges.filter(charge => charge.inconsistent).length + " parcela(s) com alertas",
      ].join(" · ");
      auditTable.render(result.history.map(entry => [
        moment(entry.created_at), humanize(entry.acao) + " · " + humanize(entry.origem),
        [entry.status_anterior, entry.status_novo].filter(Boolean).join(" → "),
        entry.motivo, entry.alterado_por_nome || entry.alterado_por_email,
      ]), "Nenhum ajuste registrado.");
      render();
      notice(status, success, Boolean(success));
    } catch (error) { notice(status, success ? success + " Atualize a lista para conferir o resultado." : error.message, Boolean(success)); }
    finally { refresh.disabled = false; }
  }
  search.oninput = state.onchange = inconsistencies.onchange = render;
  box.append(totals, filter, inconsistentLabel, refresh, status, chargesTable.wrap);
  root.append(box, audit);
  await refreshFinance();
}

export async function mountMentoriaSupport(root, params) {
  const view = ["historico", "biblioteca"].includes(params.get("visao")) ? params.get("visao") : "financeiro";
  const nav = element("nav", "integration-actions");
  nav.setAttribute("aria-label", "Operação da Mentoria");
  for (const [key, name] of [["financeiro", "Financeiro"], ["historico", "Histórico técnico"], ["biblioteca", "Biblioteca"]]) {
    const tab = element("a", key === view ? "primary" : "secondary", name);
    const url = new URL(location.href);
    url.searchParams.set("visao", key);
    tab.href = url.pathname + url.search;
    if (key === view) tab.setAttribute("aria-current", "page");
    nav.append(tab);
  }
  root.classList.add("integration-content");
  root.append(nav);
  if (view === "biblioteca") {
    const {mountBiblioteca} = await import("./mentoria-biblioteca.js");
    return mountBiblioteca(root);
  }
  await (view === "historico" ? supportLogs(root) : supportFinance(root));
}
