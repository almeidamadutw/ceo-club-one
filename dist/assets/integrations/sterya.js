import {element, link, notice, uuid} from "../hub-common.js";
import {button, section} from "./controls.js";

const units = [["sorocaba", "Sorocaba"], ["salto", "Salto"]];

function areaHref(accounts, unit) {
  return "/suporte/?" + new URLSearchParams({
    aba: accounts ? "gerenciar-acessos" : "integracoes", sistema: "sterya", unidade: unit
  });
}

function select(options, placeholder = "") {
  const node = element("select");
  if (placeholder) node.append(new Option(placeholder, ""));
  for (const [value, label] of options) node.append(new Option(label, value));
  return node;
}

function field(label, input) {
  const node = element("label", "", label);
  node.append(input);
  return node;
}

function input(type, attrs = {}) {
  return Object.assign(element("input"), {type}, attrs);
}

function prepare(panel, params, accounts) {
  const unit = params.get("unidade") === "salto" ? "salto" : "sorocaba";
  const ticket = input("text", {
    required: true, maxLength: 36, placeholder: "Identificador completo do chamado",
    value: uuid.test(params.get("ticket") || "") ? params.get("ticket") : ""
  });
  const reference = field("Chamado aprovado em execução", ticket);
  const feedback = element("p", "notice");
  feedback.hidden = true;
  feedback.setAttribute("role", "status");
  const box = section(accounts ? "Acessos do STERYA" : "Clinicorp do STERYA");
  if (!accounts || params.get("embutido") !== "1") {
    const changeUnit = select(units);
    changeUnit.value = unit;
    changeUnit.onchange = () => location.assign(areaHref(accounts, changeUnit.value));
    box.append(field("Unidade do chamado", changeUnit));
  }
  box.append(reference, feedback);
  panel.append(box);
  return {unit, ticket, feedback, box};
}

async function request(unit, action, ticketId = "", data = {}) {
  if (ticketId && !uuid.test(ticketId)) throw new Error("Abra o chamado aprovado em execução para preencher o identificador completo.");
  const response = await fetch("/api/sterya-support", {
    method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({unit, action, ticketId, data})
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const error = new Error(result?.error || "O Hub não conseguiu concluir a operação do STERYA.");
    error.status = response.status;
    throw error;
  }
  return result;
}

function showCode(panel, value) {
  if (!value) return panel.replaceChildren();
  const code = input("text", {value, readOnly: true});
  code.onfocus = () => code.select();
  panel.replaceChildren(field("Código de uso único", code), element("p", "hint", "Entregue o código em um canal individual."));
  code.focus();
}

export async function showSteryaAccounts(panel, params) {
  const embedded = params.get("embutido") === "1";
  if (embedded && !units.some(([code]) => code === params.get("unidade"))) {
    panel.append(element("p", "hint", "Selecione uma unidade para gerenciar os acessos do STERYA."));
    return;
  }
  if (!embedded) {
    const heading = element("div", "heading");
    heading.append(element("h1", "", "Gerenciar acessos"),
      link("/suporte/?aba=gerenciar-acessos", "Voltar aos acessos", "secondary"));
    panel.append(heading);
  }
  const {unit, ticket, feedback, box} = prepare(panel, params, true);
  notice(feedback, "Carregando acessos…", true);
  try {
    const {accounts, roles, laboratories} = await request(unit, "accounts.list");
    notice(feedback, "");
    const target = select(accounts.map(({id, name, email}) => [id, name + " · " + email]), "Emitir código de primeiro acesso");
    const name = input("text", {required: true, minLength: 2, maxLength: 100, autocomplete: "off"});
    const username = input("text", {required: true, maxLength: 51, placeholder: "nome@cpe.ceoclub", autocomplete: "off"});
    const role = select(roles.map(({value, label}) => [value, label]), "Escolha o perfil");
    role.required = true;
    const state = select([["active", "Ativo"], ["inactive", "Inativo"]]);
    const laboratory = select(laboratories.map(({value, label}) => [value, label]), "Selecione um laboratório");
    const labField = field("Laboratório", laboratory);
    const confirmation = input("checkbox");
    const confirmationField = element("label", "check");
    confirmationField.append(confirmation, document.createTextNode(" Confirmei a identidade da pessoa."));
    const code = element("div");
    const form = element("form", "integration-content");
    const submit = element("button", "primary");
    submit.type = "submit";
    const restore = button("Emitir código de recuperação", () => {
      if (!ticket.reportValidity() || !confirmation.checked) {
        notice(feedback, "Informe o chamado e confirme a identidade para emitir o código de recuperação.");
        return;
      }
      void execute("account.code", {id: target.value, identityConfirmed: true});
    });

    function populate() {
      const current = accounts.find(({id}) => id === target.value);
      name.value = current?.name || "";
      username.value = current?.email || "";
      username.readOnly = !!current;
      role.value = current?.role || "";
      state.value = current?.status || "active";
      state.disabled = !current;
      laboratory.value = current?.laboratory || "";
      confirmation.checked = false;
      confirmationField.hidden = !current || current.status !== "active";
      restore.hidden = confirmationField.hidden;
      submit.textContent = current ? "Salvar acesso" : "Emitir código de ativação";
      roleChanged();
      showCode(code, "");
    }

    function roleChanged() {
      labField.hidden = role.value !== "laboratorio";
      laboratory.required = !labField.hidden;
    }

    async function execute(action, data) {
      submit.disabled = restore.disabled = target.disabled = true;
      showCode(code, "");
      notice(feedback, "Processando solicitação…", true);
      try {
        const result = await request(unit, action, ticket.value.trim(), data);
        notice(feedback, result.message, true);
        if (action === "account.update") {
          const saved = accounts.find(account => account.id === data.id);
          Object.assign(saved, {name: data.name, role: data.role, status: data.status, laboratory: data.fields.laboratory_id});
          target.selectedOptions[0].textContent = saved.name + " · " + saved.email;
          populate();
        }
        showCode(code, result.code);
      } catch (error) { notice(feedback, error.message); }
      finally { submit.disabled = restore.disabled = target.disabled = false; }
    }

    role.onchange = roleChanged;
    target.onchange = populate;
    form.onsubmit = event => {
      event.preventDefault();
      if (!ticket.reportValidity()) return;
      const data = {id: target.value, name: name.value, email: username.value, role: role.value, status: state.value,
        fields: {laboratory_id: laboratory.value}};
      void execute(target.value ? "account.update" : "account.create", data);
    };
    const fields = element("div", "fields");
    fields.append(field("Nome completo", name), field("Usuário", username), field("Perfil", role), field("Situação", state), labField);
    const actions = element("div", "integration-actions");
    actions.append(submit, restore);
    form.append(field("Acesso existente", target), fields, confirmationField, actions, code);
    box.append(form);
    populate();
  } catch (error) {
    notice(feedback, error.message || "Não foi possível carregar os acessos do STERYA.");
  }
}

export async function mountIntegration(panel, {params}) {
  const {unit, ticket, feedback, box} = prepare(panel, params, false);
  const current = await request(unit, "integrations.list");
  box.prepend(element("p", "hint", current.configured ? "Clinicorp configurado para esta unidade." : "Configuração do Clinicorp pendente para esta unidade."));
  const credentials = [
    ["username", "Usuário da API", 250], ["token", "Token da API", 3000], ["subscriberId", "Identificador do assinante", 250]
  ];
  const controls = new Map();
  const fields = element("div", "fields");
  for (const [key, label, maxLength] of credentials) {
    const control = input("password", {
      maxLength, autocomplete: "new-password", placeholder: current.credentials[key] ? "Já cadastrado" : ""
    });
    fields.append(field(label, control));
    controls.set(key, control);
  }
  const businessId = input("text", {maxLength: 32, inputMode: "numeric", pattern: "[1-9][0-9]{0,31}", value: current.businessId});
  fields.append(field("Identificador da unidade", businessId));
  controls.set("businessId", businessId);
  const form = element("form");
  form.className = "integration-content";
  const submit = element("button", "primary", "Validar e salvar");
  submit.type = "submit";
  const check = button("Testar configuração atual", () => {
    if (ticket.reportValidity()) void execute("integration.check", {});
  });
  async function execute(action, data) {
    submit.disabled = check.disabled = true;
    notice(feedback, "Validando a conexão…", true);
    try {
      const result = await request(unit, action, ticket.value.trim(), data);
      notice(feedback, result.message, true);
      if (action === "integration.update") {
        for (const [key] of credentials) {
          const control = controls.get(key);
          control.value = "";
          control.placeholder = "Já cadastrado";
        }
      }
    } catch (error) { notice(feedback, error.message); }
    finally { submit.disabled = check.disabled = false; }
  }
  form.onsubmit = event => {
    event.preventDefault();
    if (!ticket.reportValidity()) return;
    const values = Object.fromEntries([...controls].map(([key, control]) => [key, control.value]));
    void execute("integration.update", {values});
  };
  const actions = element("div", "integration-actions");
  actions.append(submit, check);
  form.append(element("p", "hint", "Preencha as credenciais que deseja atualizar."), fields, actions);
  box.append(form);
}
