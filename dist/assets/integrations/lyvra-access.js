import {element, link, notice, uuid} from "../hub-common.js";
import {requestIntegration} from "../hub-integrations.js";
import {button, section} from "./controls.js";

const profiles = {membro: "Equipe", gestora: "Gestora", ceo: "CEO"};
const areas = {invoices: "Notas fiscais", collections: "Cobrança", reminders: "Lembretes"};

function field(title, input) {
  const label = element("label", "", title);
  label.append(input);
  return label;
}

function select(entries) {
  const control = element("select");
  for (const [value, title] of entries) {
    const option = element("option", "", title);
    option.value = value;
    control.append(option);
  }
  return control;
}

function checkbox(label, value) {
  const control = element("input");
  control.type = "checkbox";
  if (value) control.value = value;
  const row = element("label", "check");
  row.append(control, element("span", "", label));
  return {control, row};
}

export async function showLyvraAccounts(container, params) {
  const ticketId = params.get("ticket");
  const embedded = params.get("embutido") === "1";
  const branch = params.get("unidade");
  const heading = element("div", embedded ? "tool-links" : "heading");
  if (!embedded) heading.append(
    element("h1", "", "Acessos do LYVRA"),
    link("/suporte/?aba=gerenciar-acessos", "Acessos do Hub", "secondary")
  );
  heading.append(link("/suporte/?aba=pedidos-de-acesso&sistema=lyrva", "Consultar pedidos do LYVRA", "secondary"));
  container.append(heading);

  const feedback = element("p", "notice");
  feedback.hidden = true;
  feedback.setAttribute("role", "status");
  feedback.setAttribute("aria-live", "polite");
  const content = element("div", "integration-content");
  container.append(feedback, content);

  let watch;
  let submitBusy = false;
  const reload = button("Atualizar contas", load);
  heading.append(reload);

  async function load() {
    reload.disabled = true;
    content.replaceChildren(element("p", "hint", "Consultando os acessos…"));
    try {
      const data = await requestIntegration("lyvra", "account-list");
      if (!Array.isArray(data.units) || !Array.isArray(data.profiles)) throw new Error("O LYVRA retornou a lista incompleta.");
      const scoped = embedded && Boolean(branch);
      const units = scoped ? data.units.filter(unit => unit.code === branch) : data.units;
      if (scoped && units.length !== 1) throw new Error("A unidade selecionada não está disponível no LYVRA.");
      const accounts = scoped ? data.profiles.filter(account => account.units?.includes(branch)) : data.profiles;
      render(units, accounts, scoped);
    } catch (error) {
      content.replaceChildren();
      notice(feedback, error.message);
    } finally {
      reload.disabled = submitBusy;
    }
  }

  function render(units, accounts, scoped) {
    const byCode = new Map(units.map(({code, name}) => [code, name]));
    const update = section("Gerenciar acesso");
    watch = null;
    if (uuid.test(ticketId || "")) {
      update.append(element("p", "hint", "Chamado CC-" + ticketId.slice(0, 8).toUpperCase()));
      const form = element("form", "form-stack");
      const action = select([["account-invite","Convidar integrante"],["account-recover","Recuperar acesso"]]);
      const username = element("input");
      username.required = true;
      username.maxLength = 57;
      username.placeholder = "seunome@lyvrafinanceiro";
      username.autocomplete = "off";
      username.autocapitalize = "none";
      const fullName = element("input");
      fullName.minLength = 2;
      fullName.maxLength = 120;
      const role = select(Object.entries(profiles));
      const area = select(Object.entries(areas));
      const recovery = select([...byCode]);
      recovery.required = true;
      const inviteFields = element("div", "fields");
      const areaField = field("Rotina financeira", area);
      inviteFields.append(field("Nome", fullName), field("Perfil", role), areaField);
      const unitFields = element("fieldset", "grant-units");
      unitFields.append(element("legend", "", "Unidades liberadas"));
      const choices = units.map(unit => checkbox(unit.name, unit.code));
      for (const {control, row} of choices) {
        control.checked = scoped;
        unitFields.append(row);
      }
      const identity = checkbox("Confirmei a identidade da pessoa titular da conta.");
      identity.control.required = true;
      const send = element("button", "primary");
      send.type = "submit";
      form.append(field("Ação", action), field("Usuário", username), inviteFields, unitFields,
        field("Unidade que recebe o código", recovery), identity.row, send);
      update.append(form);

      function syncFields() {
        const invite = action.value === "account-invite";
        inviteFields.hidden = unitFields.hidden = !invite;
        fullName.required = invite;
        areaField.hidden = role.value !== "membro";
        send.textContent = invite ? "Enviar convite" : "Enviar código de recuperação";
      }
      action.addEventListener("change", syncFields);
      role.addEventListener("change", syncFields);
      syncFields();

      watch = account => {
        action.value = "account-recover";
        username.value = account.username + "@lyvrafinanceiro";
        recovery.value = account.recoveryUnit || "";
        identity.control.checked = false;
        syncFields();
        username.focus();
      };
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (submitBusy) return;
        const invite = action.value === "account-invite";
        const selected = choices.filter(({control}) => control.checked).map(({control}) => control.value);
        if (invite && !selected.includes(recovery.value)) {
          notice(feedback, "Inclua a unidade que vai receber o código nas unidades liberadas.");
          return;
        }
        const input = {
          ticketId, username: username.value.trim(), recoveryUnit: recovery.value,
          identityConfirmed: identity.control.checked,
          ...(invite ? {fullName: fullName.value.trim(), role: role.value, area: area.value, units: selected} : {}),
        };
        submitBusy = true;
        send.disabled = reload.disabled = true;
        notice(feedback, "");
        try {
          const result = await requestIntegration("lyvra", action.value, input);
          notice(feedback, result.message, true);
          identity.control.checked = false;
        } catch (error) {
          notice(feedback, error.message);
        } finally {
          submitBusy = false;
          send.disabled = reload.disabled = false;
        }
      });
    } else {
      update.append(element("p", "hint", "Abra um pedido aprovado e em execução para convidar ou recuperar uma conta."));
    }

    const roster = section("Contas do LYVRA");
    const search = element("input");
    search.type = "search";
    roster.append(field("Buscar pessoa ou usuário", search));
    const list = element("ul", "access-account-list");
    roster.append(list);

    function showAccounts() {
      const term = search.value.trim().toLocaleLowerCase("pt-BR");
      const matching = accounts.filter(account => (
        account.name + " " + account.username
      ).toLocaleLowerCase("pt-BR").includes(term));
      list.replaceChildren();
      if (!matching.length) {
        list.append(element("li", "hint", "Nenhuma conta encontrada."));
        return;
      }
      for (const account of matching) {
        const line = element("li", "access-account-row");
        line.append(element("strong", "", account.name), element("p", "hint", account.username + "@lyvrafinanceiro"));
        const accountUnits = (account.units || []).filter(unit => !scoped || byCode.has(unit))
          .map(unit => byCode.get(unit) || unit).join(", ");
        line.append(element("p", "hint", [profiles[account.role], accountUnits, account.active ? "Ativa" : "Inativa"].filter(Boolean).join(" · ")));
        if (watch && account.active && byCode.has(account.recoveryUnit)) {
          line.append(button("Selecionar para recuperação", () => { if (!submitBusy) watch(account); }));
        }
        list.append(line);
      }
    }

    search.addEventListener("input", showAccounts);
    showAccounts();
    content.replaceChildren(update, roster);
  }

  await load();
}
