import {api, element, link, notice} from "./hub-common.js";

const states = "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" ");
const contactFields = [
  {key:"email", label:"E-mail", type:"email", max:254},
  {key:"phone", label:"Telefone", type:"tel", max:32}
];
const registrationFields = [
  {key:"stateRegistration", label:"Inscrição estadual", max:40},
  {key:"municipalRegistration", label:"Inscrição municipal", max:40},
  {key:"website", label:"Site", type:"url", max:254, placeholder:"https://"}
];
const companyFields = [
  {key:"legalName", label:"Razão social", required:true, min:2},
  {key:"tradingName", label:"Nome fantasia"},
  {key:"taxId", label:"CNPJ", max:18},
  ...contactFields,
  ...registrationFields
];
const personFields = [
  {key:"name", label:"Nome completo", required:true, min:2, max:120},
  {key:"taxId", label:"CPF", max:14, inputMode:"numeric"},
  ...contactFields
];
const ownerFields = [
  {key:"name", label:"Nome ou razão social", required:true, min:2, max:120},
  {key:"taxId", label:"CPF ou CNPJ", max:18},
  {key:"role", label:"Função na empresa", max:80},
  ...contactFields
];
const unitFields = [
  {key:"name", label:"Nome da unidade", required:true, min:2},
  {key:"taxId", label:"CNPJ da unidade", max:18},
  ...contactFields,
  ...registrationFields
];
const addressFields = [
  {key:"postalCode", label:"CEP", max:10, inputMode:"numeric"},
  {key:"street", label:"Logradouro"},
  {key:"number", label:"Número", max:25},
  {key:"complement", label:"Complemento", max:100},
  {key:"district", label:"Bairro", max:100},
  {key:"city", label:"Cidade", min:2, max:120},
  {key:"state", label:"UF", options:states}
];

function button(label, className = "secondary") {
  const control = element("button", className, label);
  control.type = "button";
  return control;
}

function fieldGroup(definitions, values = {}) {
  const grid = element("div", "fields company-fields");
  const controls = new Map();
  for (const {key, label, type, min, max, inputMode, required, options, placeholder} of definitions) {
    const container = element("label", "", label);
    let control;
    if (options) {
      control = element("select", "");
      control.add(new Option("Selecione", ""));
      for (const value of options) control.add(new Option(value, value));
    } else {
      control = element("input", "");
      control.type = type || "text";
      if (min) control.minLength = min;
      control.maxLength = max || 160;
      if (inputMode) control.inputMode = inputMode;
      if (placeholder) control.placeholder = placeholder;
    }
    control.name = key;
    control.required = Boolean(required);
    control.value = values?.[key] ?? "";
    container.append(control);
    grid.append(container);
    controls.set(key, control);
  }
  return {
    node:grid,
    field:key => controls.get(key),
    value:() => Object.fromEntries([...controls].map(([key, control]) => [key, control.value.trim()]))
  };
}

function companyName(company) {
  return company.tradingName || company.legalName;
}

function addressForm(values, required = []) {
  const fields = addressFields.map(field => ({...field, required:required.includes(field.key)}));
  return fieldGroup(fields, values);
}

function companyForm(company, saveCompany, back) {
  const form = element("form", "admin-box company-form");
  const title = element("h2", "", company?.id ? "Editar empresa" : "Cadastrar empresa");
  title.tabIndex = -1;
  const status = element("p", "notice");
  status.setAttribute("role", "status");
  status.hidden = true;
  const fields = element("fieldset", "company-form-fields");
  const details = fieldGroup(companyFields, company);
  const address = addressForm(company?.address);
  const ownerList = element("div", "company-records company-owners");
  const unitList = element("div", "company-records");
  const owners = new Map();
  const units = new Map();

  function focusRecord(record, keyField) {
    record.open = true;
    keyField.focus();
  }

  function addOwner(owner, focus = false) {
    const record = element("details", "company-record");
    const summary = element("summary", "", owner?.name || "Novo proprietário");
    const contact = fieldGroup(ownerFields, owner);
    const name = contact.field("name");
    name.addEventListener("input", () => { summary.textContent = name.value.trim() || "Novo proprietário"; });
    record.append(summary, contact.node);
    if (!owner?.id) {
      const remove = button("Remover proprietário", "text-btn");
      remove.addEventListener("click", () => {
        if (owners.size <= 1) return;
        owners.delete(record);
        record.remove();
        addOwnerButton.focus();
      });
      record.append(remove);
    }
    owners.set(record, () => ({...(owner?.id ? {id:owner.id} : {}), ...contact.value()}));
    ownerList.append(record);
    if (!owner?.id) record.open = true;
    if (focus) focusRecord(record, name);
  }

  function addUnit(unit, focus = false) {
    const record = element("details", "company-record");
    const summary = element("summary", "", unit?.name || "Nova unidade");
    const info = fieldGroup(unitFields, unit);
    const name = info.field("name");
    const requiredLocation = ["city", "state"].filter(key => !unit?.id || unit.address?.[key]);
    const location = addressForm(unit?.address, requiredLocation);
    const requiresManager = !unit?.id || Boolean(unit.manager?.name);
    const managerFields = personFields.map(field => ({...field, required:field.required && requiresManager}));
    const manager = fieldGroup(managerFields, unit?.manager);
    manager.node.addEventListener("input", () => {
      const {email, phone, taxId} = manager.value();
      manager.field("name").required = Boolean(requiresManager || email || phone || taxId);
    });
    name.addEventListener("input", () => { summary.textContent = name.value.trim() || "Nova unidade"; });
    record.append(summary, info.node, element("h3", "company-subheading", "Endereço da unidade"), location.node,
      element("h3", "company-subheading", "Gerente responsável"), manager.node);
    if (!unit?.id) {
      const remove = button("Remover unidade", "text-btn");
      remove.addEventListener("click", () => {
        units.delete(record);
        record.remove();
        addUnitButton.focus();
      });
      record.append(remove);
    }
    units.set(record, () => ({...(unit?.id ? {id:unit.id} : {}), ...info.value(), address:location.value(), manager:manager.value()}));
    unitList.append(record);
    if (!unit?.id) record.open = true;
    if (focus) focusRecord(record, name);
  }

  const addOwnerButton = button("Adicionar proprietário");
  const addUnitButton = button("Adicionar unidade");
  addOwnerButton.addEventListener("click", () => addOwner(undefined, true));
  addUnitButton.addEventListener("click", () => addUnit(undefined, true));
  if (company?.owners?.length) company.owners.forEach(owner => addOwner(owner));
  else if (!company?.id) addOwner();
  company?.units?.forEach(unit => addUnit(unit));

  const ownersHeading = element("div", "company-section-heading");
  ownersHeading.append(element("h3", "", "Proprietários"), addOwnerButton);
  const unitsHeading = element("div", "company-section-heading");
  unitsHeading.append(element("h3", "", "Unidades"), addUnitButton);
  fields.append(details.node, element("h3", "company-subheading", "Endereço da empresa"), address.node,
    ownersHeading, ownerList, unitsHeading, unitList);
  fields.addEventListener("invalid", event => {
    const record = event.target.closest("details");
    if (record) record.open = true;
  }, true);

  const footer = element("div", "company-actions");
  const submit = button("Salvar empresa", "primary");
  submit.type = "submit";
  const cancel = button("Voltar para empresas");
  cancel.addEventListener("click", back);
  footer.append(submit, cancel);
  form.append(title, status, fields, footer);

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const payload = {
      ...(company?.id ? {id:company.id} : {}),
      ...details.value(),
      address:address.value(),
      owners:[...owners.values()].map(read => read()),
      units:[...units.values()].map(read => read())
    };
    fields.disabled = submit.disabled = cancel.disabled = true;
    submit.textContent = "Salvando…";
    notice(status, "");
    try {
      await saveCompany(payload);
    } catch (error) {
      notice(status, error.message || "Não foi possível salvar a empresa.");
      status.tabIndex = -1;
      status.focus();
    } finally {
      fields.disabled = submit.disabled = cancel.disabled = false;
      submit.textContent = "Salvar empresa";
    }
  });
  return {form, title};
}

export async function showCompanies(parent) {
  const heading = element("div", "heading company-heading");
  const title = element("h1", "", "Empresas");
  title.tabIndex = -1;
  const create = button("Cadastrar empresa", "primary");
  const status = element("p", "notice company-status");
  status.setAttribute("role", "status");
  status.hidden = true;
  const body = element("div", "company-body");
  heading.append(title, create);
  parent.append(heading, status, body);
  let companies = [];

  function showList(focus = false) {
    create.hidden = false;
    body.replaceChildren();
    if (!companies.length) {
      body.append(element("p", "admin-box empty", "Nenhuma empresa cadastrada."));
    }
    const list = element("ul", "company-list");
    const sorted = [...companies].sort((a, b) => companyName(a).localeCompare(companyName(b), "pt-BR"));
    for (const company of sorted) {
      const card = element("li", "admin-box company-card");
      const about = element("div", "company-about");
      const name = companyName(company);
      about.append(element("h2", "", name));
      if (company.tradingName && company.legalName !== company.tradingName) {
        about.append(element("p", "hint", company.legalName));
      }
      const units = company.units || [];
      about.append(element("p", "hint", units.length ? units.map(unit => unit.name).join(" · ") : "Nenhuma unidade cadastrada."));

      const actions = element("div", "company-actions");
      const edit = button("Editar");
      edit.setAttribute("aria-label", "Editar " + name);
      edit.addEventListener("click", () => editCompany(company));
      actions.append(edit);
      if (units.length) {
        const href = "/suporte/?" + new URLSearchParams({novo:"1", sistema:"cc-one", categoria:"acesso", empresa:company.id});
        const intake = link(href, "Abrir pedido de acesso", "secondary");
        const copy = button("Copiar link de acesso", "text-btn");
        copy.setAttribute("aria-label", "Copiar link de acesso de " + name);
        copy.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(intake.href);
            notice(status, "Link de acesso copiado.", true);
          } catch {
            notice(status, "Use a opção de copiar endereço no link Abrir pedido de acesso.");
            intake.focus();
          }
        });
        actions.append(intake, copy);
      }
      card.append(about, actions);
      list.append(card);
    }
    if (companies.length) body.append(list);
    if (focus) title.focus();
  }

  function editCompany(company) {
    create.hidden = true;
    notice(status, "");
    const {form, title:editorTitle} = companyForm(company, async value => {
      const result = await api("save-company", {company:value});
      if (!result.company?.id) throw new Error("O Hub não confirmou o cadastro da empresa.");
      companies = companies.filter(current => current.id !== result.company.id);
      companies.push(result.company);
      showList(true);
      notice(status, "Empresa salva.", true);
    }, () => showList(true));
    body.replaceChildren(form);
    editorTitle.focus();
  }

  create.addEventListener("click", () => editCompany());
  async function load() {
    create.disabled = true;
    body.replaceChildren(element("p", "empty", "Carregando empresas…"));
    notice(status, "");
    try {
      const result = await api("companies");
      if (!Array.isArray(result.companies)) throw new Error("O Hub não retornou a lista de empresas.");
      companies = result.companies;
      showList();
      create.disabled = false;
    } catch (error) {
      const retry = button("Tentar novamente");
      retry.addEventListener("click", load);
      body.replaceChildren(retry);
      notice(status, error.message || "Não foi possível carregar as empresas.");
    }
  }
  await load();
}
