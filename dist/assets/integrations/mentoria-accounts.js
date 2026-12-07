import {element, link, notice, uuid} from "../hub-common.js";
import {requestIntegration} from "../hub-integrations.js";
import {button, section} from "./controls.js";

const roles = {mentor: "Mentor", mentorado: "Mentorado", financeiro: "Financeiro", suporte: "Suporte"};
const statuses = ["Ativo", "Pendente", "Inativo", "Bloqueado", "Cancelado", "Suspenso"];
const basicFields = [["nome", "Nome"], ["email", "Login da Mentoria"], ["telefone", "Telefone"],
  ["codigo_inscricao", "Código de inscrição"]];
const profileDetails = [["nascimento", "Nascimento"], ["genero", "Gênero"], ["nacionalidade", "Nacionalidade"],
  ["profissao", "Profissão"], ["cidade", "Cidade"]];

function field(form, name, title, value, options) {
  const label = element("label", "", title);
  const input = element(options ? "select" : "input");
  input.name = name;
  if (options) {
    for (const [id, text] of Object.entries(options)) {
      const option = element("option", "", text);
      option.value = id;
      input.append(option);
    }
  } else {
    input.type = name === "nascimento" ? "date" : name === "telefone" ? "tel" : "text";
    input.maxLength = 320;
    if (name === "email" || name === "nome") input.required = true;
  }
  input.value = value ?? "";
  label.append(input);
  form.append(label);
  return input;
}

function check(form, text) {
  const input = element("input");
  input.type = "checkbox";
  const label = element("label", "check");
  label.append(input, element("span", "", text));
  form.append(label);
  return input;
}

export async function showMentoriaAccounts(container, ticketId, embedded = false) {
  const heading = element("div", embedded ? "tool-links" : "heading");
  if (!embedded) {
    heading.append(element("h1", "", "Acessos da Mentoria"),
      link("/suporte/?aba=gerenciar-acessos", "Acessos do Hub", "secondary"));
    container.append(heading);
  }
  if (!uuid.test(ticketId || "")) {
    const card = section("Conta da Mentoria", "Abra um pedido de acesso aprovado e em execução para gerenciar a conta vinculada.");
    card.append(link("/suporte/?aba=pedidos-de-acesso", "Abrir pedidos de acesso", "primary"));
    container.append(card);
    return;
  }
  heading.append(link("/suporte/?" + new URLSearchParams({ticket: ticketId}), "Voltar ao chamado", "secondary"));
  if (embedded) container.append(heading);
  const card = section("Chamado CC-" + ticketId.slice(0, 8).toUpperCase());
  const body = element("div", "integration-content");
  const feedback = element("p", "notice");
  feedback.hidden = true;
  feedback.setAttribute("role", "status");
  const receipt = element("p", "notice success");
  receipt.hidden = true;
  receipt.setAttribute("role", "status");
  const reload = button("Atualizar conta", load);
  card.append(body, reload, feedback, receipt);
  container.append(card);

  async function load() {
    reload.disabled = true;
    body.replaceChildren(element("p", "hint", "Consultando a conta vinculada…"));
    try {
      render(await requestIntegration("mentoria", "account-overview", {ticketId}));
    } catch (error) {
      body.replaceChildren();
      notice(feedback, error.message);
    } finally {
      reload.disabled = false;
    }
  }

  function render({profile, login, actions}) {
    const allowed = new Set(actions);
    const create = allowed.has("account-create");
    const edit = allowed.has("account-update");
    const form = element("form", "access-account-fields");
    form.append(element("h3", "", create ? "Nova conta da Mentoria" : profile?.nome || "Conta da Mentoria"));
    if (create || edit) {
      const fields = element("div", "fields");
      for (const [name, label] of (create ? basicFields : [...basicFields, ...profileDetails])) {
        const input = field(fields, name, label, name === "email" ? login : profile?.[name]);
        if (create && name === "email") input.readOnly = true;
      }
      field(fields, "role", "Perfil", profile?.role || "mentorado", roles);
      field(fields, "status", "Situação", statuses.find(value => value.toLowerCase() === profile?.status?.toLowerCase()) || "Ativo",
        Object.fromEntries(statuses.map(value => [value, value])));
      field(fields, "acesso_suporte", "Permissão auxiliar de suporte", String(Boolean(profile?.acesso_suporte)),
        {false: "Desativada", true: "Ativa"});
      form.append(fields);
    } else if (login) form.append(element("p", "", login));
    if (!actions.length) {
      form.append(element("p", "hint", "A situação da conta e o tipo do chamado não permitem alterações."));
      body.replaceChildren(form);
      return;
    }
    const identity = check(form, "Confirmei a identidade por um canal de contato conhecido.");
    const confirmArchive = allowed.has("account-archive")
      ? check(form, "Confirmo a exclusão e a anonimização da conta cancelada.") : null;
    const buttons = element("div", "tool-links");
    form.append(buttons);

    async function submit(action, extra = {}) {
      const missing = !identity.checked ? identity : action === "account-archive" && !confirmArchive?.checked ? confirmArchive : null;
      if (missing) {
        notice(feedback, missing === identity ? "Confirme a identidade da pessoa." : "Confirme a exclusão da conta cancelada.");
        missing.focus();
        return;
      }
      const controls = Array.from(form.elements);
      for (const control of controls) control.disabled = true;
      reload.disabled = true;
      receipt.hidden = true;
      notice(feedback, "");
      try {
        const response = await requestIntegration("mentoria", action, {
          ticketId, profileId: profile?.id, identityConfirmed: true, ...extra,
        });
        notice(feedback, response.message, true);
        if (response.code) {
          receipt.replaceChildren(element("strong", "", "Código de uso único"), element("br"), element("code", "", response.code),
            element("br"), element("span", "", "Entregue diretamente à pessoa pelo canal confirmado."));
          receipt.hidden = false;
        }
        if (action !== "account-code") await load();
        else buttons.querySelector("[data-code-button]")?.remove();
      } catch (error) {
        notice(feedback, error.message);
      } finally {
        for (const control of controls) control.disabled = false;
        reload.disabled = false;
      }
    }
    if (create || edit) {
      const save = element("button", "primary", create ? "Criar conta" : "Salvar alterações");
      save.type = "submit";
      buttons.append(save);
      const initial = new FormData(form);
      form.addEventListener("submit", event => {
        event.preventDefault();
        const fields = Object.fromEntries(new FormData(form));
        if (!create) {
          for (const key of Object.keys(fields)) if (fields[key] === initial.get(key)) delete fields[key];
        }
        if (Object.hasOwn(fields, "acesso_suporte")) fields.acesso_suporte = fields.acesso_suporte === "true";
        if (!Object.keys(fields).length) {
          notice(feedback, "Altere pelo menos um campo.");
          return;
        }
        void submit(create ? "account-create" : "account-update", {fields});
      });
    }
    if (allowed.has("account-code")) {
      const code = button("Emitir código", () => void submit("account-code"));
      code.dataset.codeButton = "";
      buttons.append(code);
    }
    if (confirmArchive) buttons.append(button("Excluir conta cancelada", () => void submit("account-archive", {confirmed: true})));
    body.replaceChildren(form);
  }
  await load();
}
