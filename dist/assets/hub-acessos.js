import {accountSectors, api, applications, canonicalUsername, element, link, normalizeTicket, notice, uuid} from "./hub-common.js";
import {accessTicketHref, accessTicketScope} from "./hub-access-ticket.js";
import {sectorDefaults} from "./hub-sector-defaults.mjs";

const sectorApps = {
  "Administrativo / Clínico":["nezva"], "CRC / Comercial":["avera"], "Direção":null,
  "Esterilização / Protético":["sterya"], "Financeiro":["lyvra"], "Mentoria":["mentoria"],
  "RH":["re-human"], "Suporte":null
};
const roleNames = {member:"Equipe", membro:"Financeiro", leader:"Liderança", support:"Suporte", requester:"Solicitante", approver:"Aprovador", operator:"Operação", admin:"Administração", rh:"RH", ceo:"CEO", laboratorio:"Laboratório"};
const alphabetical = (a,b) => a.localeCompare(b,"pt-BR",{sensitivity:"base"});
const sectorsInOrder = Object.keys(sectorApps).sort(alphabetical);
const sharedProfiles = {avera:"nezva",nezva:"avera"};
function sectorsAllow(sectors, app) {
  return sectors.some(sector => Object.hasOwn(sectorApps,sector) && (app === "central" || !sectorApps[sector] || sectorApps[sector].includes(app)));
}
function label(text, control) {
  const field = element("label","",text);
  field.append(control);
  return field;
}
function input(name, properties = {}) {
  return Object.assign(document.createElement("input"), {name,autocomplete:"off"}, properties);
}
function option(text, value) { return new Option(text,value); }
function select(name, options, value) {
  const control = document.createElement("select");
  control.name = name;
  for (const [id,text] of options) control.add(option(text,id));
  if (value !== undefined) control.value = value;
  return control;
}
function check(text, checked = false) {
  const field = element("label","check");
  const control = input("",{type:"checkbox",checked});
  field.append(control,document.createTextNode(text));
  return [field,control];
}
function button(text, className = "secondary") {
  return Object.assign(element("button",className,text),{type:"button"});
}

const uuidFieldPattern = uuid.source.slice(1,-1).replaceAll("a-f","a-fA-F");
const splitUnits = value => [...new Set(value.split(",").map(unit=>unit.trim()).filter(Boolean))];
const commonUnits = {sorocaba:"Sorocaba",salto:"Salto",mentoria:"Mentoria",outra:"Outra unidade"};
const fixedUnits = {central:["salto","sorocaba","mentoria","outra"],mentoria:["mentoria"]};
const directoryApps = new Set(["avera","nezva","lyvra","sterya","re-human"]);
const nativeManagers = new Set(["lyvra","mentoria","sterya"]);
const supportedUnit = value => value === "salto" || value === "sorocaba";
const legacyBranches = Object.entries(commonUnits).filter(([legacyUnit]) => supportedUnit(legacyUnit))
  .map(([legacyUnit,name]) => ({id:legacyUnit,name,legacyUnit}));
const personName = value => value.normalize("NFD").replace(/\p{M}/gu,"").trim().replace(/\s+/gu," ").toLocaleLowerCase("pt-BR");
const firstName = value => value.trim().split(/\s+/u,1)[0];
const nativeUnit = (app,value) => app === "avera" || app === "nezva" ? "casal-odonto-" + value : value;
const branchUnits = (app,branch) => [...new Set([
  ...(app !== "sterya" && supportedUnit(branch.legacyUnit) ? [nativeUnit(app,branch.legacyUnit)] : []),
  ...(branch.appUnits?.[app] || [])
].map(unit => unit.toLowerCase()))];
const mappedUnits = (app,branches) => branches.flatMap(branch => branchUnits(app,branch));
const searchBranches = (app,scope) => scope.companyBranches.filter(branch => supportedUnit(branch.legacyUnit) && branchUnits(app,branch).length);
function unitLabel(unit) {
  return commonUnits[unit.replace(/^casal-odonto-/,"")] || unit;
}

function validDirectoryProfile(profile, app) {
  return uuid.test(profile?.subject || "") && typeof profile.name === "string" && Boolean(profile.name.trim()) &&
    applications[app].roles.includes(profile.role) && Array.isArray(profile.units) && profile.units.length > 0 &&
    profile.units.every(unit => typeof unit === "string" && unit.trim());
}

function eligibleProfile(profile, app, scope) {
  if (fixedUnits[app]) return profile.units.every(unit => fixedUnits[app].includes(unit));
  const allowed = mappedUnits(app,scope.companyBranches);
  return profile.units.every(unit => allowed.includes(unit.toLowerCase()));
}

function matchedProfiles(profiles, app, query, fullName) {
  const term = personName(query);
  const exact = personName(fullName);
  const matches = profiles.filter(profile => validDirectoryProfile(profile,app) && personName(profile.name).startsWith(term));
  return [...new Map(matches.map(profile => [profile.subject,profile])).values()].sort((a,b) =>
    Number(personName(b.name) === exact) - Number(personName(a.name) === exact) || alphabetical(a.name,b.name));
}

function indistinguishable(profile, profiles) {
  const sameUnits = item => [...new Set(item.units)].sort().join(",");
  return profiles.some(other => other.subject !== profile.subject && personName(other.name) === personName(profile.name) &&
    other.role === profile.role && sameUnits(other) === sameUnits(profile));
}

function profileScopeLabel(profile, app, branches) {
  const names = (profile.units || []).map(unit => branches.find(branch => branchUnits(app,branch).includes(unit.toLowerCase()))?.name || unitLabel(unit));
  return [roleNames[profile.role] || profile.role,[...new Set(names)].join(", ")].filter(Boolean).join(" · ");
}

function linkingBlock(profile, app, profiles, scope) {
  if (!eligibleProfile(profile,app,scope)) return "Este perfil inclui uma unidade que não está conectada a esta empresa.";
  if (indistinguishable(profile,profiles)) return "Mais de um cadastro tem o mesmo nome, perfil e unidades.";
  return "";
}

function steryaCatalog(tenant, lab, units, render, scope) {
  const makeChoices = (placeholder, options = []) =>
    [option(placeholder, ""), ...options.map(({name, id}) => option(name, id))];
  const clinic = select("clinica-cpe", [["", "Selecione"]]);
  const laboratory = select("laboratorio-cpe", [["", "Selecione"]]);
  const clinicField = label("Clínica no STERYA", clinic);
  const labField = label("Laboratório vinculado", laboratory);
  const unitNames = element("p", "hint");
  clinic.required = laboratory.required = true;

  let clinics;
  let loading = false;
  const allowedClinics = () => (clinics || []).flatMap(item => {
    const {tenantId,unitIds} = scope();
    if (item.id !== tenantId) return [];
    const eligible = item.units.filter(unit => unitIds.includes(unit.id));
    return eligible.length ? [{...item,units:eligible}] : [];
  });
  clinic.onchange = () => {
    const selected = allowedClinics().find(item => item.id === clinic.value);
    tenant.value = selected?.id || "";
    units.value = (selected?.units || []).map(unit => unit.id).join(", ");
    lab.value = "";
    render();
  };
  laboratory.onchange = () => { lab.value = laboratory.value; };

  function update(active, needsLab) {
    if (active && clinics === undefined && !loading) {
      loading = true;
      api("sterya-access-options").then(result => {
        clinics = result.clinics || [];
      }).catch(() => { clinics = []; }).finally(render);
    }
    const allowed = allowedClinics();
    const selected = allowed.find(item => item.id === tenant.value);
    const guided = active && allowed.length > 0 && (!tenant.value || Boolean(selected)) &&
      (!needsLab || !lab.value || selected?.labs.some(item => item.id === lab.value));
    const displayLab = guided && needsLab;
    clinicField.hidden = clinic.disabled = !guided;
    labField.hidden = laboratory.disabled = !displayLab;
    unitNames.hidden = !(guided && selected);
    if (guided) {
      clinic.replaceChildren(...makeChoices("Selecione", allowed));
      clinic.value = tenant.value;
      laboratory.replaceChildren(...makeChoices("Selecione", selected?.labs));
      laboratory.value = lab.value;
      laboratory.setCustomValidity(displayLab && selected && !selected.labs.length ? "A clínica ainda não tem laboratórios ativos." : "");
      // A saved permission can cover fewer units than the catalog.
      const assigned = splitUnits(units.value);
      unitNames.textContent = selected ? "Unidades vinculadas · " +
        selected.units.filter(unit => assigned.includes(unit.id)).map(unit => unit.name).join(", ") : "";
    }
    return guided;
  }
  return {fields: [clinicField, labField, unitNames], update};
}

function makePicker(onSelected, onUnavailable, usesDirectory, lookupScope) {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label","Selecionar perfil do sistema");
  const title = element("h2","","Selecionar perfil");
  const close = button("Fechar");
  const header = element("div","picker-heading");
  header.append(title,close);
  const form = element("form","form-stack");
  const units = select("unidade",[]);
  const search = input("busca",{type:"search",maxLength:80,placeholder:"Ex. Flávia"});
  const controls = element("div","fields");
  const submit = button("Buscar");
  submit.type = "submit";
  controls.append(label("Unidade",units),label("Primeiro nome ou nome completo",search));
  const status = element("p","hint");
  status.setAttribute("role","status");
  const results = element("div","profile-results");
  form.append(controls,submit,status,results);
  dialog.append(header,form);
  let selectedApp = "";
  let sequence = 0;

  function clearResults() {
    sequence++;
    results.replaceChildren();
    status.textContent = "";
    submit.disabled = false;
  }
  units.onchange = search.oninput = clearResults;
  close.onclick = () => dialog.close();
  dialog.addEventListener("close",() => {
    selectedApp = "";
    clearResults();
  });
  form.onsubmit = async event => {
    event.preventDefault();
    if (!usesDirectory(selectedApp) || submit.disabled) return;
    clearResults();
    const query = search.value.trim();
    const scope = lookupScope();
    const branch = searchBranches(selectedApp,scope).find(item => item.id === units.value);
    if (!branch || query.length < 2) {status.textContent = "Digite pelo menos duas letras do nome e selecione a unidade."; return;}
    const request = sequence;
    const id = selectedApp;
    submit.disabled = true;
    status.textContent = "Buscando perfis…";
    try {
      const data = await api("profiles",{app:id,search:query.slice(0,80),companyId:scope.companyId,branchId:branch.id,
        unit:fixedUnits[id] ? "mentoria" : branch.legacyUnit});
      if (request !== sequence || !dialog.open) return;
      const profiles = matchedProfiles(data.profiles,id,query,query);
      status.textContent = profiles.length ? "Confira o nome completo, o perfil e as unidades antes de vincular." : "Nenhum perfil compatível com o nome e as unidades selecionadas.";
      for (const profile of profiles) {
        const item = button("Vincular perfil","profile-choice");
        item.setAttribute("aria-label","Vincular perfil de " + profile.name);
        item.append(element("strong","",profile.name),element("span","hint",profileScopeLabel(profile,id,scope.companyBranches)));
        const block = linkingBlock(profile,id,profiles,scope);
        if (block) {
          item.disabled = true;
          item.append(element("small","hint",block));
        }
        item.onclick = () => {onSelected(id,profile);dialog.close();};
        results.append(item);
      }
    } catch (error) {
      if (request === sequence && dialog.open) {
        status.textContent = error.message;
        if (error.status === 502 || error.status === 503) {
          status.textContent = "A busca por nome no " + applications[id].name + " está indisponível. Tente novamente ou vincule o aplicativo depois.";
          onUnavailable(id);
        }
      }
    } finally {
      if (request === sequence) submit.disabled = false;
    }
  };
  return {dialog,available:usesDirectory,open(id,initialName) {
    selectedApp = id;
    title.textContent = "Perfil · " + applications[id].name;
    clearResults();
    search.value = firstName(initialName);
    const branches = searchBranches(id,lookupScope());
    units.replaceChildren(...branches.map(branch => option(branch.name,branch.id)));
    dialog.showModal();
    search.focus();
    if (search.value.length >= 2) form.requestSubmit();
  }};
}

export async function showAccess(parent, params) {
  const layout = element("section","admin-layout access-workspace");
  const title = element("div","heading");
  const nav = element("nav","tool-links");
  nav.setAttribute("aria-label","Acessos do Hub");
  const openCreate = button("Cadastrar integrante","secondary");
  const openRoster = button("Acessos cadastrados","secondary");
  nav.append(openCreate,openRoster);
  title.append(element("h1","","Acessos do Hub"),nav);
  const status = element("p","notice");
  status.setAttribute("role","status");
  status.hidden = true;
  parent.append(title,status,layout);

  const form = element("form","admin-box");
  const formTitle = element("h2","","Cadastrar integrante");
  formTitle.tabIndex = -1;
  const formIntro = element("p","hint","");
  const backToRoster = button("Voltar aos acessos cadastrados","text-btn");
  backToRoster.hidden = true;
  const formHeader = element("div","access-card-header");
  formHeader.append(formTitle,formIntro,backToRoster);
  const username = input("username",{required:true,placeholder:"nome.sobrenome",maxLength:64,autocapitalize:"none",spellcheck:false});
  const usernameControl = element("span","hub-username");
  const usernameSuffix = element("span","","@ceoclubhub");
  usernameSuffix.setAttribute("aria-hidden","true");
  usernameControl.append(username,usernameSuffix);
  username.setAttribute("aria-describedby","hub-username-hint");
  username.onblur = () => {username.value = username.value.trim().replace(/@ceoclubhub$/i,"");};
  const usernameHint = element("p","hint","O usuário de entrada termina em @ceoclubhub.");
  usernameHint.id = "hub-username-hint";
  const displayName = input("displayName",{required:true,maxLength:120,placeholder:"Nome da pessoa"});
  const sector = select("sector",[["","Escolha o setor"],...sectorsInOrder.map(s=>[s,s])]);
  sector.required = true;
  const fields = element("div","access-account-fields");
  const identityFields = element("div","fields");
  const usernameField = element("div","access-account-fields");
  usernameField.append(label("Usuário de entrada",usernameControl),usernameHint);
  identityFields.append(label("Nome completo",displayName),usernameField);
  const company = select("companyId",[["","Selecione a empresa"]]);
  const branchGroup = element("fieldset","additional-sectors");
  branchGroup.append(element("legend","","Unidades de lotação"));
  const branchChoices = element("div","unit-options");
  branchGroup.append(branchChoices);
  const companyFields = element("div","fields");
  companyFields.append(label("Empresa",company),branchGroup);
  fields.append(identityFields,companyFields,label("Setor principal",sector));
  let companies = [];
  const selectedCompany = () => companies.find(item => item.id === company.value);
  const selectedBranches = () => {
    const ids = new Set([...branchChoices.querySelectorAll("input:checked")].map(control => control.value));
    return (selectedCompany()?.units || []).filter(branch => ids.has(branch.id));
  };
  const lookupScope = () => ({companyId:company.value,companyBranches:selectedCompany()?.units || []});
  const rows = new Map();
  const manualApps = new Set();
  const skippedApps = new Set();
  let defaults = new Map();
  function steryaScope() {
    const saved = rows.get("sterya")?.mode.dataset.saved;
    const suggested = !saved && defaults.get("sterya");
    return {
      tenantId:suggested?.provision?.tenantId || selectedCompany()?.appTenants?.sterya,
      unitIds:suggested?.units || mappedUnits("sterya",saved ? lookupScope().companyBranches : selectedBranches())
    };
  }
  function setBranches(ids = []) {
    const units = selectedCompany()?.units || [];
    branchChoices.replaceChildren();
    if (!units.length) {
      branchChoices.append(element("p","hint",company.value ? "Cadastre uma unidade em Empresas antes de continuar." : "Selecione uma empresa para ver suas unidades."));
    }
    for (const branch of units) {
      const [field, control] = check(branch.name,ids.includes(branch.id));
      control.name = "branchIds";
      control.value = branch.id;
      branchChoices.append(field);
    }
  }
  const additional = element("fieldset","additional-sectors");
  additional.append(element("legend","","Setores adicionais"));
  const choices = element("div","unit-options");
  const sectorChecks = new Map();
  for (const name of sectorsInOrder) {
    const [field,control] = check(name);
    control.value = name;
    choices.append(field);
    sectorChecks.set(name,{field,control});
  }
  additional.append(choices);
  function selectedSectors() {
    const extras = sectorsInOrder.filter(name => name !== sector.value && sectorChecks.get(name).control.checked);
    return sector.value ? [sector.value,...extras] : [];
  }
  let previousPrimary = "";
  const [enabledField,enabled] = check("Conta habilitada",true);
  const [tipsField,trainingTips] = check("Dicas de treinamento");
  const tipsHint = element("p","hint","Mostra orientações em Protocolos, Manutenção de protocolo e Ortodontia.");
  tipsHint.id = "nezva-training-tips-hint";
  trainingTips.name = "trainingTips";
  trainingTips.setAttribute("aria-describedby",tipsHint.id);
  const tipsOption = element("div","grant-training");
  tipsOption.append(tipsField,tipsHint);
  const grants = element("div");
  const profileSearch = input("primeiroNome",{type:"search",maxLength:80,placeholder:"Ex. Flávia"});
  const directorySearch = element("section","access-account-fields");
  directorySearch.hidden = true;
  const suggestions = element("div","access-suggestions");
  suggestions.setAttribute("aria-live","polite");
  directorySearch.append(label("Buscar perfil pelo primeiro nome",profileSearch),suggestions);
  const permissions = element("details","access-applications");
  permissions.append(element("summary","","Permissões por aplicativo · opcionais"));
  const centralOptions = element("details");
  const centralSummary = element("summary");
  centralOptions.append(centralSummary,element("p","hint","Vincule um perfil à Central se a pessoa precisar acompanhar ou atender chamados. Os aplicativos podem ser liberados separadamente."));
  const sectorHint = element("div","hint");
  sectorHint.setAttribute("aria-live","polite");
  let directories = {};
  const usesDirectory = id => searchBranches(id,lookupScope()).length > 0 && (directories[id] ?? directoryApps.has(id));
  function selectProfile(app,value) {
    const row = rows.get(app);
    if (!row) return;
    if (!displayName.value.trim()) displayName.value = value.name.trim().slice(0,120);
    permissions.open = true;
    if (app === "central") centralOptions.open = true;
    row.toggle.checked = true;
    row.mode.value = "existing";
    Object.assign(row.selection,{subject:value.subject,name:value.name,role:value.role,units:[...new Set(value.units)],
      selectedForName:personName(displayName.value),selectedForCompany:company.value});
    row.searchFailed = false;
    if (applications[app].roles.includes(value.role)) row.role.value = value.role;
    row.units.value = row.selection.units.join(", ");
    row.syncChecks();
    manualApps.add(app);
    skippedApps.delete(app);
    applySectors();
    updateTicketHelp();
  }
  const picker = makePicker(selectProfile,app => {
    const row = rows.get(app);
    row.searchFailed = true;
    row.update();
  },usesDirectory,lookupScope);
  function skipCentral() {
    const row = rows.get("central");
    row.toggle.checked = false;
    row.update();
    centralOptions.open = false;
    centralSummary.focus();
  }
  parent.append(picker.dialog);
  const grantHeading = element("div");
  const availableHelp = element("p","hint");
  grantHeading.append(element("p","hint","O integrante pode ter apenas a conta do Hub. Para liberar um aplicativo, escolha o perfil e as unidades da empresa que ele acessará naquele sistema."),availableHelp);
  for (const id of Object.keys(applications).sort((a,b)=>alphabetical(applications[a].name,applications[b].name))) {
    const app = applications[id];
    const wrapper = element("div","grant");
    const [toggleLabel,toggle] = check(id === "central" ? "Conceder acesso à Central de Suporte" : app.name);
    const details = element("div","grant-details");
    const mode = select("vinculo",[["existing","Vincular perfil existente"],["new","Novo perfil neste aplicativo"]]);
    const modeField = label("Vínculo com o aplicativo",mode);
    details.append(modeField);
    const role = select("role",[["","Selecione"],...app.roles.map(id=>[id,roleNames[id] || id.charAt(0).toUpperCase()+id.slice(1)])]);
    role.required = true;
    const selection = {subject:"", name:"", role:"", units:[]};
    const units = input("units",{required:true,maxLength:1500,placeholder:"Unidades separadas por vírgula"});
    const defaultUnits = fixedUnits[id];
    const hasUnitChoices = directoryApps.has(id) && id !== "sterya";
    const unitChecks = new Map();
    const unitOptions = element("div","unit-options");
    let renderedUnits = "";
    if (defaultUnits) {
      units.readOnly = true;
      units.value = defaultUnits.join(", ");
      unitOptions.append(element("p","hint",id === "central" ? "A Central atende todas as unidades. Solicitantes consultam apenas seus próprios chamados." : "Este perfil pertence à unidade Mentoria."));
    } else if (hasUnitChoices) units.readOnly = true;
    function syncChecks() {
      const assigned = splitUnits(units.value).map(unit=>unit.toLowerCase());
      for (const {box,aliases} of unitChecks.values()) box.checked = aliases.some(unit => assigned.includes(unit));
    }
    function renderUnitChoices(branches) {
      const choices = branches.map(branch => ({id:branch.id,name:branch.name,aliases:branchUnits(id,branch)}))
        .filter(choice => choice.aliases.length);
      const rendered = JSON.stringify(choices);
      if (rendered === renderedUnits) return;
      renderedUnits = rendered;
      unitChecks.clear();
      unitOptions.replaceChildren();
      for (const {id:branchId,name,aliases} of choices) {
        const [field,box] = check(name);
        unitChecks.set(branchId,{box,aliases});
        box.onchange = () => {
          const assigned = splitUnits(units.value);
          units.value = [...unitChecks.values()].filter(choice => choice.box.checked).map(choice =>
            assigned.find(unit => choice.aliases.includes(unit.toLowerCase())) || choice.aliases[0]).join(", ");
          validateUnits();
        };
        unitOptions.append(field);
      }
      syncChecks();
    }
    const validateUnits = () => {
      const assigned = splitUnits(units.value);
      const onlyOne = mode.value === "new" && ((id === "re-human" && role.value === "colaborador") || (id === "avera" && role.value === "member"));
      const available = mappedUnits(id,lookupScope().companyBranches);
      const outside = Boolean(company.value) && mode.value === "new" && hasUnitChoices && !assigned.every(unit => available.includes(unit.toLowerCase()));
      const cpeOutside = id === "sterya" && !mode.dataset.saved && mode.value === "new" &&
        !assigned.every(unit => steryaScope().unitIds.includes(unit));
      const message = outside || cpeOutside ? "Selecione as unidades da empresa conectadas a este aplicativo."
        : onlyOne && assigned.length !== 1 ? "Selecione uma única unidade para este perfil." : "";
      units.setCustomValidity(message);
      return message;
    };
    units.oninput = () => {syncChecks(); validateUnits();};
    const picked = element("p","hint");
    const grantFields = element("div","fields");
    grantFields.append(label("Perfil de acesso",role),label("Unidades liberadas",units));
    const existingFields = element("div","grant-details");
    const pick = button("Selecionar perfil pelo nome");
    const later = button(id === "central" ? "Continuar sem perfil da Central" : "Vincular este aplicativo depois");
    const guidance = element("p","hint");
    guidance.setAttribute("aria-live","polite");
    pick.onclick = () => picker.open(id,displayName.value);
    later.onclick = () => {
      if (id === "central") return skipCentral();
      toggle.checked = false;
      toggle.dispatchEvent(new Event("change",{bubbles:true}));
      toggle.focus();
    };
    existingFields.append(picked,pick,guidance,later);
    const extraFields = element("div","fields");
    const tenant = input("tenantId",{required:true,pattern:uuidFieldPattern,maxLength:36,placeholder:"ID da clínica no STERYA"});
    const lab = input("laboratoryId",{required:true,pattern:uuidFieldPattern,maxLength:36,placeholder:"ID do laboratório no STERYA"});
    const financeNote = element("p","hint","O perfil Financeiro inclui notas fiscais, lembretes e cobranças.");
    const tenantField = label("Clínica no STERYA",tenant);
    const labField = label("Laboratório vinculado",lab);
    if (id === "lyvra") extraFields.append(financeNote);
    const cpe = id === "sterya" ? steryaCatalog(tenant, lab, units, () => update(), steryaScope) : null;
    if (cpe) extraFields.append(...cpe.fields,tenantField,labField);
    details.append(existingFields,grantFields,unitOptions,extraFields);
    if (id === "nezva") details.append(tipsOption);
    const update = () => {
      const linked = toggle.checked && !wrapper.hidden;
      const existingOnly = defaults.get(id)?.provision === null && !mode.dataset.saved;
      if (existingOnly && mode.value !== "existing") {
        mode.value = "existing";
        role.value = selection.role;
      }
      const isNew = mode.value === "new";
      if (id === "central") {
        const roleName = roleNames[role.value] || role.value;
        centralSummary.textContent = "Central de Suporte · opcional" + (linked ? " · " + (roleName || "vínculo selecionado") : "");
      }
      details.hidden = !linked;
      details.querySelectorAll("input,select,button").forEach(control => {control.disabled = !linked;});
      mode.disabled = !linked || Boolean(mode.dataset.saved) || existingOnly;
      existingFields.hidden = isNew;
      const configured = picker.available(id) && directories[id] !== false;
      const failed = rows.get(id)?.searchFailed;
      const savedIdentity = Boolean(mode.dataset.saved && selection.subject);
      pick.hidden = !configured || savedIdentity;
      pick.disabled = !linked || isNew || pick.hidden;
      picked.textContent = selection.name ? "Perfil selecionado · " + selection.name : selection.subject ? "Perfil já vinculado a esta conta." : "";
      picked.hidden = !picked.textContent;
      guidance.textContent = !configured || failed
        ? "Busca por nome indisponível para este aplicativo. " + (selection.subject ? "O vínculo atual está preservado." : "Você pode vincular esse aplicativo depois. Use “Novo perfil neste aplicativo” somente para quem ainda não tem cadastro.")
        : selection.name ? "O Hub usará o perfil e as unidades deste cadastro." : selection.subject ? "" : "Busque pelo primeiro nome e confira o perfil antes de vincular.";
      guidance.hidden = !guidance.textContent;
      later.hidden = Boolean(selection.subject) || (id !== "central" && configured && !failed);
      later.disabled = !linked || isNew || later.hidden;
      const showScope = isNew || Boolean(selection.subject);
      grantFields.hidden = unitOptions.hidden = !showScope;
      const lockScope = !linked || !showScope || (!isNew && Boolean(selection.subject));
      role.disabled = units.disabled = lockScope;
      if (hasUnitChoices) {
        const branches = lookupScope().companyBranches;
        renderUnitChoices(!company.value && mode.dataset.saved ? legacyBranches : branches);
        if (isNew && !mode.dataset.saved) {
          const mapped = mappedUnits(id,branches);
          units.value = splitUnits(units.value).filter(unit => mapped.includes(unit.toLowerCase())).join(", ");
          syncChecks();
        }
      }
      unitChecks.forEach(({box}) => {box.disabled = lockScope;});
      for (const opt of role.options) {
        opt.disabled = isNew && ((id === "central" && opt.value !== "" && opt.value !== "requester") || (id === "mentoria" && opt.value === "suporte"));
      }
      if (role.selectedOptions[0]?.disabled) role.value = "";
      if (id === "central" && isNew) role.value = "requester";
      const showFinance = linked && showScope && id === "lyvra" && role.value === "membro";
      const showTenant = linked && isNew && id === "sterya";
      const showLab = showTenant && role.value === "laboratorio";
      const preserve = Boolean(mode.dataset.saved);
      if (showTenant && !preserve) {
        const scope = steryaScope();
        if (tenant.value !== scope.tenantId) lab.value = "";
        tenant.value = scope.tenantId || "";
        units.value = scope.unitIds.join(", ");
      }
      const guided = cpe?.update(showTenant, showLab);
      tenantField.hidden = tenant.disabled = !showTenant || guided || !preserve;
      labField.hidden = lab.disabled = !showLab || guided || !preserve;
      if (cpe) {
        units.parentElement.hidden = Boolean(guided) || (isNew && !preserve);
        units.disabled = units.disabled || guided || (isNew && !preserve);
      }
      extraFields.hidden = !showFinance && !showTenant;
      validateUnits();
    };
    mode.onchange = () => {
      if (mode.value === "existing" && selection.name) {
        role.value = selection.role;
        units.value = selection.units.join(", ");
        syncChecks();
      }
      update();
    };
    role.onchange = toggle.onchange = update;
    update();
    wrapper.append(toggleLabel,details);
    (id === "central" ? centralOptions : grants).append(wrapper);
    rows.set(id,{wrapper,toggle,update,selection,role,units,pick,later,syncChecks,validateUnits,mode,tenant,lab,searchFailed:false});
  }
  const appAllowed = (sectors,id,row) => sectorsAllow(sectors,id) &&
    (Boolean(row.mode.dataset.saved) || (id === "sterya" ? Boolean(steryaScope().tenantId && steryaScope().unitIds.length)
      : fixedUnits[id] ? searchBranches(id,lookupScope()).length > 0 : mappedUnits(id,lookupScope().companyBranches).length > 0));
  // AVERA and NEZVA share a native identity. An existing profile must be linked explicitly.
  function legacySibling(id) {
    const sibling = sharedProfiles[id];
    const row = rows.get(sibling);
    return row?.mode.value === "existing" && row.selection.subject &&
      (row.mode.dataset.saved || (row.toggle.checked && appAllowed(selectedSectors(),sibling,row))) ? sibling : null;
  }
  function suggestSectorApps(selected) {
    const previous = defaults;
    const existing = accountSectors(users.get(activeUsername));
    const added = selected.filter(name => !existing.includes(name));
    const branches = selectedBranches();
    const proposed = formMode === "code" || !added.length || !branches.length ? []
      : sectorDefaults(added,selectedCompany(),branches);
    defaults = new Map(proposed.map(grant => [grant.app,grant]));
    const hints = [];
    for (const [id,row] of rows) {
      if (row.mode.dataset.saved || manualApps.has(id)) continue;
      const grant = defaults.get(id);
      if (!grant && !previous.has(id)) continue;
      const sibling = legacySibling(id);
      const create = grant?.provision && !sibling;
      row.toggle.checked = Boolean(grant) && !skippedApps.has(id);
      row.mode.value = create ? "new" : "existing";
      row.role.value = create ? grant.role : "";
      row.units.value = (create ? grant.units : fixedUnits[id] || []).join(", ");
      row.syncChecks();
      if (!row.toggle.checked) continue;
      const name = applications[id].name;
      let message = profileScopeLabel(grant,id,branches);
      if (sibling) message = "Vincule o perfil correspondente ao cadastro do " + applications[sibling].name + ".";
      else if (!create) message = "Selecione o perfil existente.";
      else if (id === "avera" && grant.role === "member" && grant.units.length !== 1) message = "Selecione uma única unidade para o perfil de equipe.";
      hints.push(element("p","",name + " · " + message));
    }
    if (hints.length) {
      permissions.open = true;
      hints.unshift(element("strong","","Acessos sugeridos pelos setores selecionados"));
    } else if (branches.length && !defaults.size && added.some(name => sectorApps[name]?.length)) {
      hints.push(element("p","","As lotações escolhidas não têm integração disponível para os novos setores."));
    }
    sectorHint.replaceChildren(...hints);
    sectorHint.hidden = !hints.length;
  }
  for (const [id,row] of rows) {
    row.wrapper.addEventListener("change",event => {
      // A preferência de exibição não interfere nas unidades sugeridas pelo setor.
      if (event.target === trainingTips) return;
      if (event.target === row.toggle) {
        if (row.toggle.checked) skippedApps.delete(id);
        else skippedApps.add(id);
      } else manualApps.add(id);
      applySectors();
    });
  }
  const applySectors = () => {
    additional.hidden = !sector.value;
    centralOptions.hidden = !sector.value;
    for (const [name,{field,control}] of sectorChecks) {
      field.hidden = name === sector.value;
      control.disabled = !sector.value || name === sector.value;
    }
    const selected = selectedSectors();
    suggestSectorApps(selected);
    for (const [id,row] of rows) {
      const allowed = appAllowed(selected,id,row);
      row.wrapper.hidden = !allowed;
      row.update();
    }
    availableHelp.textContent = company.value && ![...rows.entries()].some(([id,row]) => appAllowed(selected,id,row))
      ? "Os setores escolhidos estão disponíveis para o Hub. As conexões com aplicativos dependem das unidades da empresa."
      : "";
  };
  choices.addEventListener("change",discardUnverifiedLinks);
  sector.addEventListener("change",() => {
    const promoted = sectorChecks.get(sector.value)?.control;
    if (promoted?.checked && previousPrimary) sectorChecks.get(previousPrimary).control.checked = true;
    if (promoted) promoted.checked = false;
    previousPrimary = sector.value;
    discardUnverifiedLinks();
  });
  permissions.append(grantHeading,grants,centralOptions);
  let matchTimer;
  let matchSequence = 0;
  function queueProfileMatches() {
    window.clearTimeout(matchTimer);
    const sequence = ++matchSequence;
    suggestions.hidden = true;
    suggestions.replaceChildren();
    const fullName = displayName.value.trim();
    const term = profileSearch.value.trim() || firstName(fullName);
    const scope = lookupScope();
    const sectors = selectedSectors();
    const apps = [...directoryApps].filter(app => !rows.get(app).mode.dataset.saved && appAllowed(sectors,app,rows.get(app)) && usesDirectory(app));
    directorySearch.hidden = formMode === "code" || !apps.length;
    if (directorySearch.hidden || term.length < 2) return;
    suggestions.hidden = false;
    suggestions.append(element("p","hint","Buscando perfis…"));
    matchTimer = window.setTimeout(async () => {
      const matches = await Promise.all(apps.map(async app => {
        const results = await Promise.allSettled(searchBranches(app,scope).map(branch => api("profiles",{
          app, search:term.slice(0,80), companyId:scope.companyId, branchId:branch.id, unit:branch.legacyUnit
        })));
        const profiles = results.flatMap(result => result.status === "fulfilled" ? result.value.profiles : []);
        return {app,profiles:matchedProfiles(profiles,app,term,fullName),failed:results.some(result => result.status === "rejected")};
      }));
      if (sequence !== matchSequence) return;
      suggestions.replaceChildren();
      const found = matches.filter(({profiles}) => profiles.length);
      if (matches.some(({failed}) => failed)) {
        suggestions.append(element("p","hint","Algumas unidades ou aplicativos não responderam à busca."));
        const retry = button("Buscar novamente");
        retry.onclick = queueProfileMatches;
        suggestions.append(retry);
      } else if (!found.length) {
        suggestions.append(element("p","hint","Nenhum perfil compatível com o nome e as unidades selecionadas."));
      }
      if (found.length) suggestions.append(element("h3","","Perfis encontrados"));
      for (const {app,profiles} of found) {
        for (const profile of profiles) {
          const item = element("div","access-profile-match");
          const description = element("div");
          description.append(element("strong","",profile.name),
            element("p","hint",applications[app].name + " · " + profileScopeLabel(profile,app,scope.companyBranches)));
          const confirm = button("Vincular");
          confirm.setAttribute("aria-label","Vincular " + profile.name + " no " + applications[app].name);
          const block = linkingBlock(profile,app,profiles,scope);
          if (block) {
            confirm.disabled = true;
            description.append(element("p","hint",block));
          } else if (rows.get(app).selection.subject === profile.subject) {
            confirm.disabled = true;
            confirm.textContent = "Vínculo selecionado";
          }
          confirm.onclick = () => {
            if (sequence !== matchSequence) return;
            selectProfile(app,profile);
            queueProfileMatches();
          };
          item.append(description,confirm);
          suggestions.append(item);
        }
      }
    },400);
  }
  function discardUnverifiedLinks() {
    const scope = lookupScope();
    const sectors = selectedSectors();
    for (const [id,row] of rows) {
      const selection = row.selection;
      if (row.mode.dataset.saved || !selection.subject || (selection.selectedForName === personName(displayName.value) &&
          selection.selectedForCompany === company.value && appAllowed(sectors,id,row) && eligibleProfile(selection,id,scope))) continue;
      Object.assign(selection,{subject:"",name:"",role:"",units:[],selectedForName:"",selectedForCompany:""});
      if (id === "central") row.toggle.checked = false;
      row.units.value = (fixedUnits[id] || []).join(", ");
      row.syncChecks();
    }
    applySectors();
    queueProfileMatches();
  }
  profileSearch.addEventListener("input",queueProfileMatches);
  profileSearch.addEventListener("keydown",event => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    queueProfileMatches();
  });
  displayName.addEventListener("input",discardUnverifiedLinks);
  company.addEventListener("change",() => {setBranches(); discardUnverifiedLinks();});
  branchChoices.addEventListener("change",discardUnverifiedLinks);
  const approvedTicket = input("ticketId",{required:true,placeholder:"CC-A1B2C3D4",spellcheck:false,autocapitalize:"characters"});
  approvedTicket.value = normalizeTicket(params.get("ticket"));
  const validateTicket = () => {
    approvedTicket.setCustomValidity(approvedTicket.value && !normalizeTicket(approvedTicket.value)
      ? "Digite o protocolo com CC e os oito caracteres, como CC-A1B2C3D4, ou cole o UUID completo do chamado." : "");
  };
  approvedTicket.oninput = validateTicket;
  approvedTicket.onchange = () => {
    const reference = normalizeTicket(approvedTicket.value);
    if (reference) approvedTicket.value = reference;
  };
  const ticketHelp = element("p","hint");
  ticketHelp.id = "formato-protocolo";
  approvedTicket.setAttribute("aria-describedby",ticketHelp.id);
  const scopeHelp = element("span", "");
  const newTicket = link("/suporte/?novo=1&sistema=cc-one&categoria=acesso", "Abrir chamado para este acesso");
  newTicket.target = "_blank";
  newTicket.rel = "noopener noreferrer";
  ticketHelp.append(document.createTextNode("Use o protocolo CC de um chamado aprovado e em execução. "),
    scopeHelp, link("/suporte/?aba=pedidos-de-acesso", "Consultar chamados"), document.createTextNode(" · "), newTicket);
  const [identityLabel,identity] = check("Confirmei a identidade da pessoa titular da conta.");
  const save = button("Criar acesso e gerar código","primary");
  save.type = "submit";
  const result = element("div","code-box");
  result.hidden = true;
  result.setAttribute("role","status");
  const settings = element("fieldset","access-account-fields access-settings");
  settings.append(fields,additional,enabledField,directorySearch,sectorHint,permissions);
  form.append(formHeader,settings,label("Chamado aprovado",approvedTicket),ticketHelp,identityLabel,save,result);
  const roster = element("section","access-roster");
  const rosterTitle = element("h2","","Acessos cadastrados");
  rosterTitle.id = "access-roster-title";
  rosterTitle.tabIndex = -1;
  roster.setAttribute("aria-labelledby",rosterTitle.id);
  const rosterHeader = element("div","access-card-header");
  rosterHeader.append(rosterTitle,element("p","hint","Gerencie os acessos e emita códigos de recuperação. As senhas ficam ocultas."));
  const filters = element("div","fields access-filters");
  const systemFilter = select("systemFilter",[["","Todos os sistemas"],["cc-one","CEO Club Hub"],
    ...Object.entries(applications).filter(([id]) => id !== "central").map(([id, app]) => [id,app.name])]);
  systemFilter.value = Array.from(systemFilter.options).some(item => item.value === params.get("sistema")) ? params.get("sistema") : "";
  const companyFilter = select("companyFilter",[["","Todas as empresas"]]);
  const branchFilter = select("branchFilter",[["","Todas as unidades"]]);
  filters.append(label("Sistema",systemFilter),label("Empresa",companyFilter),label("Unidade",branchFilter));
  const nativePanel = element("div","access-native-manager");
  nativePanel.hidden = true;
  const columns = element("div","access-roster-columns");
  columns.setAttribute("aria-hidden","true");
  columns.append(element("span","","Pessoa"),element("span","","Função e permissões"),element("span","","Conta"));
  const accountList = element("ul","access-account-list");
  const emptyList = element("p","empty access-empty","Carregando contas…");
  roster.append(rosterHeader,filters,columns,accountList,emptyList,nativePanel);
  layout.append(form,roster);
  let users = new Map();
  let activeUsername = "";
  let formMode = "create";
  const directForm = (params.get("modo") === "cadastro" || params.get("ticket") || params.get("usuario")) && !nativeManagers.has(systemFilter.value);
  let view = params.get("modo") !== "lista" && directForm ? "form" : "list";
  let busy = false;

  function ticketContext(requested, previous) {
    const account = users.get(activeUsername);
    const sectors = selectedSectors();
    const selection = requested ?? [...rows].filter(([id,row]) => appAllowed(sectors,id,row) && row.toggle.checked)
      .map(([app,row]) => ({app,role:row.role.value,units:splitUnits(row.units.value)}));
    const companyId = company.value || account?.companyId;
    const branchIds = [...new Set([
      ...(company.value ? selectedBranches().map(branch => branch.id) : []),
      ...(account?.companyId === companyId ? account?.branchIds || [] : [])
    ])];
    const allGrants = [...(account?.grants || []), ...(formMode === "code" ? [] : selection)];
    const scope = companyId ? "" : accessTicketScope(allGrants);
    const companyWide = allGrants.some(grant => (grant.app === "central" && grant.role !== "requester") ||
      (grant.app === "mentoria" && grant.role === "suporte"));
    return {mode:formMode, activated:account?.activated, enabled:enabled.checked,
      scope:scope || (!companyId && previous ? "mentoria" : ""), username:canonicalUsername(username.value), previous, companyId, branchIds, companyWide};
  }

  function ticketScopeName(context) {
    const company = companies.find(item => item.id === context.companyId);
    if (company) {
      const branch = company.units.find(item => !context.companyWide && context.branchIds.length === 1 && item.id === context.branchIds[0]);
      return branch ? company.name + " · " + branch.name
        : context.companyWide || context.branchIds.length > 1 ? company.name + " · todas as unidades" : company.name;
    }
    return context.scope === "mentoria" ? "Hub · todas as unidades" : context.scope ? unitLabel(context.scope) : "";
  }

  function updateTicketHelp() {
    const context = ticketContext();
    const description = ticketScopeName(context);
    scopeHelp.textContent = description ? "Abrangência do chamado: " + description + ". " : "";
    newTicket.href = accessTicketHref(context);
  }
  form.addEventListener("input", updateTicketHelp);
  form.addEventListener("change", updateTicketHelp);
  newTicket.onclick = updateTicketHelp;

  function openForm(target, mode) {
    if (busy) return;
    activeUsername = target;
    formMode = mode;
    loadAccount();
    showView("form");
    formTitle.focus();
  }
  function showView(next) {
    view = next;
    form.hidden = view !== "form";
    roster.hidden = view !== "list";
    const creating = view === "form" && formMode === "create";
    const listing = view === "list";
    openCreate.className = "primary";
    openRoster.hidden = listing;
    openCreate.setAttribute("aria-pressed",String(creating));
    openRoster.setAttribute("aria-pressed",String(listing));
  }
  openCreate.onclick = () => {
    if (busy) return;
    if (formMode !== "create") openForm("","create");
    else {showView("form"); formTitle.focus();}
  };
  openRoster.onclick = backToRoster.onclick = () => {
    if (busy) return;
    showView("list");
    renderRoster();
    rosterTitle.focus();
  };

  const pilot = () => companies.find(item => item.units.some(unit => supportedUnit(unit.legacyUnit)));
  function filterBranches(selected) {
    const enterprise = companies.find(item => item.id === companyFilter.value) || pilot();
    const units = companyFilter.value ? (enterprise?.units || []) : companies.flatMap(item => item.units.map(unit => ({
      ...unit,name:item.name + " · " + unit.name
    })));
    branchFilter.replaceChildren(option("Todas as unidades",""),...units.map(branch => option(branch.name,branch.id)));
    branchFilter.value = units.some(unit => unit.id === selected) ? selected : "";
  }

  let nativeFilterKey;
  function renderNativeManager() {
    const system = systemFilter.value;
    const company = companies.find(item => item.id === companyFilter.value);
    const branchCompany = companies.find(item => item.units.some(unit => unit.id === branchFilter.value));
    const branch = branchCompany?.units.find(unit => unit.id === branchFilter.value);
    const key = [system,company?.id,branch?.id].join(":");
    if (key === nativeFilterKey) return;
    nativeFilterKey = key;
    nativePanel.hidden = !nativeManagers.has(system);
    nativePanel.replaceChildren();
    if (nativePanel.hidden) return;
    const authorized = pilot();
    if (!authorized || [company,branchCompany].some(item => item && item.id !== authorized.id) || (branch && !supportedUnit(branch.legacyUnit))) {
      nativePanel.append(element("p","hint","O aplicativo não está vinculado à empresa ou unidade selecionada."));
      return;
    }
    if (system === "sterya" && !branch) {
      nativePanel.append(element("p","hint","Selecione Salto de Pirapora ou Sorocaba para gerenciar as contas do STERYA."));
      return;
    }
    if (system === "mentoria" && branch) {
      nativePanel.append(element("p","hint","Os acessos da Mentoria são gerenciados pelos próprios chamados. Escolha Todas as unidades para abrir o gerenciamento."));
      return;
    }
    const forwarded = new URLSearchParams(params);
    forwarded.set("embutido","1");
    const ticketUnit = params.get("unidadeId");
    const oldUnit = params.get("unidade");
    if (params.get("sistema") !== system || (ticketUnit && branch?.id !== ticketUnit) ||
        (supportedUnit(oldUnit) && branch?.legacyUnit !== oldUnit)) forwarded.delete("ticket");
    if (branch) forwarded.set("unidade",branch.legacyUnit);
    else forwarded.delete("unidade");
    const section = element("div");
    nativePanel.append(section);
    const load = system === "lyvra"
      ? import("./integrations/lyvra-access.js").then(module => module.showLyvraAccounts(section,forwarded))
      : system === "sterya"
      ? import("./integrations/sterya.js").then(module => module.showSteryaAccounts(section,forwarded))
      : import("./integrations/mentoria-accounts.js").then(module => module.showMentoriaAccounts(section,forwarded.get("ticket"),true));
    load.catch(() => section.replaceChildren(element("p","notice","Não foi possível abrir os acessos deste aplicativo.")));
  }

  filters.addEventListener("change",event => {
    if (event.target === companyFilter) filterBranches("");
    const url = new URL(location.href);
    url.searchParams.set("modo","lista");
    for (const [name,value] of [["sistema",systemFilter.value],["empresa",companyFilter.value],["unidadeId",branchFilter.value]]) {
      if (value) url.searchParams.set(name,value);
      else url.searchParams.delete(name);
    }
    url.searchParams.delete("unidade");
    history.replaceState(history.state,"",url);
    renderRoster();
  });

  function renderRoster() {
    const system = systemFilter.value;
    const matchesUnit = account => {
      if (!branchFilter.value) return true;
      if (!system || system === "cc-one") return (account.branchIds || []).includes(branchFilter.value);
      const company = companies.find(item => item.id === account.companyId);
      const branch = company?.units.find(unit => unit.id === branchFilter.value);
      if (!branch) return false;
      const allowed = mappedUnits(system,[branch]);
      return (account.grants || []).some(grant => grant.app === system && grant.units.some(unit => allowed.includes(unit.toLowerCase())));
    };
    const ordered = [...users.values()].filter(account => (
      (!system || system === "cc-one" || (account.grants || []).some(grant => grant.app === system)) &&
      (!companyFilter.value || account.companyId === companyFilter.value) &&
      matchesUnit(account)
    )).sort((a,b)=>alphabetical(a.displayName,b.displayName)||alphabetical(a.username,b.username));
    emptyList.hidden = ordered.length > 0;
    emptyList.textContent = "Nenhuma conta do Hub encontrada para estes filtros.";
    columns.hidden = ordered.length === 0;
    accountList.replaceChildren();
    for (const account of ordered) {
      const row = element("li","access-account-row");
      const selected = account.username === activeUsername;
      row.classList.toggle("selected",selected);
      const person = element("div","access-person");
      person.append(element("strong","",account.displayName),element("small","hint",account.username));
      const employer = companies.find(item => item.id === account.companyId);
      if (employer) {
        const branches = employer.units.filter(unit => (account.branchIds || []).includes(unit.id));
        person.append(element("small","hint",[employer.name,...branches.map(branch => branch.name)].join(" · ")));
      }

      const permissions = element("div","access-permissions");
      for (const name of accountSectors(account)) permissions.append(element("span","access-chip",name));
      for (const grant of account.grants || []) {
        const app = applications[grant.app]?.name;
        if (!app) continue;
        const tips = grant.app === "nezva" && grant.trainingTips === true ? " · Dicas ativas" : "";
        permissions.append(element("p","access-grant",app + " · " + profileScopeLabel(grant,grant.app,employer?.units || []) + tips));
      }
      if (!permissions.children.length) permissions.append(element("small","hint","Sem aplicativos liberados."));

      const controls = element("div","access-row-controls");
      const state = account.enabled ? account.activated ? "Ativa" : "Aguardando ativação" : "Desabilitada";
      controls.append(element("span","access-chip access-account-state",state));
      const manage = button("Gerenciar","text-btn");
      manage.setAttribute("aria-label","Gerenciar acesso de " + account.displayName);
      manage.onclick = () => openForm(account.username,"edit");
      const recover = button(account.activated ? "Redefinir senha" : "Gerar código de ativação");
      recover.setAttribute("aria-label",recover.textContent + " de " + account.displayName);
      recover.disabled = !account.enabled;
      recover.onclick = () => openForm(account.username,"code");
      const rowActions = element("div","access-row-actions");
      rowActions.append(manage,recover);
      controls.append(rowActions);
      row.append(person,permissions,controls);
      accountList.append(row);
    }
    if (view === "list") renderNativeManager();
  }

  function loadAccount(prefill = false) {
    manualApps.clear();
    skippedApps.clear();
    defaults.clear();
    result.hidden = true;
    result.replaceChildren();
    notice(status,"");
    const account = users.get(activeUsername);
    const issuing = formMode === "code";
    formTitle.textContent = issuing ? account?.activated ? "Redefinir senha" : "Ativar acesso" : account ? "Gerenciar conta" : "Cadastrar integrante";
    formIntro.textContent = issuing
      ? "Gere um código de uso único para " + account.displayName + " (" + account.username + ")."
      : account ? account.username : "";
    formIntro.hidden = !formIntro.textContent;
    backToRoster.hidden = !account;
    settings.hidden = settings.disabled = issuing;
    username.value = (account?.username || "").replace(/@ceoclubhub$/i,"");
    username.readOnly = Boolean(account);
    displayName.value = account?.displayName || "";
    profileSearch.value = "";
    company.required = !account || Boolean(account.companyId);
    company.disabled = Boolean(account?.companyId);
    const prefilled = prefill ? params.get("empresa") : "";
    company.value = account?.companyId || prefilled || "";
    if (!company.value) company.selectedIndex = 0;
    const branchId = params.get("unidadeId");
    const prefillBranches = prefilled && branchId && params.get("abrangencia") !== "todas" ? [branchId] : [];
    setBranches(account?.branchIds || prefillBranches);
    const savedSectors = accountSectors(account);
    sector.value = account?.sector || savedSectors[0] || "";
    previousPrimary = sector.value;
    for (const [name,{control}] of sectorChecks) control.checked = name !== sector.value && savedSectors.includes(name);
    enabledField.hidden = !account;
    enabled.checked = account?.enabled ?? true;
    identity.checked = false;
    identityLabel.hidden = Boolean(account) && !issuing;
    identity.required = !identityLabel.hidden;
    save.textContent = issuing ? "Gerar código de " + (account.activated ? "recuperação" : "ativação")
      : account ? "Salvar acessos" : "Criar acesso e gerar código";
    const existing = new Map((account?.grants || []).map(grant => [grant.app,grant]));
    trainingTips.checked = existing.get("nezva")?.trainingTips === true;
    permissions.open = Boolean(existing.size);
    centralOptions.open = false;
    for (const [id,row] of rows) {
      const grant = existing.get(id);
      row.toggle.checked = Boolean(grant);
      row.mode.value = grant?.provision?.kind === "new" ? "new" : "existing";
      row.mode.dataset.saved = grant ? "1" : "";
      row.tenant.value = grant?.provision?.tenantId || "";
      row.lab.value = grant?.provision?.laboratoryId || "";
      Object.assign(row.selection,{subject:grant?.subject || "",name:"",role:"",units:[],selectedForName:"",selectedForCompany:""});
      row.searchFailed = false;
      row.role.value = grant?.role || "";
      row.units.value = (grant?.units || fixedUnits[id] || []).join(", ");
      row.syncChecks();
      row.update();
    }
    applySectors();
    queueProfileMatches();
    updateTicketHelp();
    renderRoster();
  }
  async function refresh(target, mode = "edit", prefill = false) {
    const payload = await api("users");
    directories = payload.directories || {};
    users = new Map(payload.users.map(item=>[item.username,item]));
    activeUsername = users.has(target) ? target : "";
    formMode = activeUsername ? mode : "create";
    loadAccount(prefill);
    showView(view);
    if (target && !activeUsername) {
      username.value = target.replace(/@ceoclubhub$/i,"");
      updateTicketHelp();
    }
  }
  function showCode(response) {
    result.replaceChildren(element("strong","","Código de uso único"),element("output","",response.code));
    const expiry = new Date(response.expiresAt);
    if (!Number.isNaN(+expiry)) result.append(element("p","","Válido até " + expiry.toLocaleString("pt-BR") + "."));
    result.hidden = false;
  }
  async function submit(action) {
    if (busy) return;
    const target = canonicalUsername(username.value);
    if (action !== "issue-code") {
      if (company.value && !selectedBranches().length) {
        notice(status,"Selecione pelo menos uma unidade da empresa.");
        return (branchChoices.querySelector("input") || company).focus();
      }
      const selected = selectedSectors();
      for (const [app,row] of rows) {
        if (!appAllowed(selected,app,row) || !row.toggle.checked) continue;
        if (app === "central") centralOptions.open = true;
        const sibling = legacySibling(app);
        if (sibling && !row.mode.dataset.saved && row.mode.value === "new") {
          permissions.open = true;
          notice(status,"O " + applications[sibling].name + " já usa um perfil existente. Vincule o perfil correspondente no " + applications[app].name + " ou desmarque o aplicativo.");
          return row.mode.focus();
        }
        if (sibling && row.selection.subject && row.selection.subject !== rows.get(sibling).selection.subject) {
          permissions.open = true;
          notice(status,"Os perfis do AVERA e do NEZVA precisam corresponder ao mesmo cadastro.");
          return row.toggle.focus();
        }
        if (app === "sterya" && !row.mode.dataset.saved && row.mode.value === "new" &&
            row.role.value === "laboratorio" && !uuid.test(row.lab.value)) {
          permissions.open = true;
          notice(status,"Selecione o laboratório vinculado à clínica no STERYA.");
          return row.toggle.focus();
        }
        const missingProfile = row.mode.value === "existing" && !uuid.test(row.selection.subject);
        const unitProblem = row.validateUnits() || (!splitUnits(row.units.value).length && "Informe as unidades liberadas para " + applications[app].name + ".");
        if (missingProfile || unitProblem) {
          permissions.open = true;
          notice(status,missingProfile ? "Selecione o perfil existente no " + applications[app].name + " ou salve sem vincular esse aplicativo." : unitProblem);
          (missingProfile && !row.pick.disabled ? row.pick : row.toggle).focus();
          return;
        }
      }
    }
    validateTicket();
    if (!approvedTicket.reportValidity()) return;
    if (action !== "update-access" && !identity.checked) {
      notice(status,"Confirme a identidade da pessoa antes de emitir o código.");
      return identity.focus();
    }
    if (action !== "issue-code" && !form.reportValidity()) return;
    busy = true;
    form.inert = roster.inert = true;
    result.hidden = true;
    result.replaceChildren();
    notice(status,"");
    const account = users.get(activeUsername);
    const body = {username:target,ticketId:normalizeTicket(approvedTicket.value)};
    if (action !== "update-access") body.identityConfirmed = true;
    if (action === "issue-code") body.purpose = account.activated ? "reset" : "activate";
    else {
      body.displayName = displayName.value.trim();
      body.sector = sector.value;
      body.sectors = selectedSectors();
      if (action === "create") {
        const skipped = [...skippedApps].filter(id => defaults.has(id) && !rows.get(id).toggle.checked);
        if (skipped.length) body.skippedApps = skipped;
        if (skipped.includes("nezva")) body.skipNezva = true;
      }
      if (company.value) {
        body.companyId = company.value;
        body.branchIds = selectedBranches().map(branch => branch.id);
      }
      body.grants = [...rows.entries()].filter(([id,row])=>appAllowed(body.sectors,id,row)&&row.toggle.checked).map(([app,row])=>{
        const grant = {app,role:row.role.value,units:splitUnits(row.units.value)};
        if (app === "nezva") grant.trainingTips = trainingTips.checked;
        if (row.mode.value === "new") {
          const provision = {kind:"new"};
          if (app === "lyvra" && grant.role === "membro") {
            const saved = account?.grants?.find(item => item.app === app && item.role === "membro");
            provision.area = saved?.provision?.area || "financeiro";
          }
          if (app === "sterya") {
            provision.tenantId = row.tenant.value.trim();
            if (grant.role === "laboratorio") provision.laboratoryId = row.lab.value.trim();
          }
          return {...grant,provision};
        }
        return {...grant,subject:row.selection.subject};
      });
      if (account) body.enabled = enabled.checked;
    }
    try {
      const response = await api(action,body);
      // Keep a returned code visible even if the independent list refresh fails.
      try { await refresh(target,action === "issue-code" ? "code" : "edit"); }
      catch { notice(status,"Operação concluída. Atualize a página para recarregar a lista.",true); }
      if (response.code) showCode(response);
      else notice(status,"Acessos atualizados.",true);
      approvedTicket.value = "";
      identity.checked = false;
    } catch (error) {
      const context = error.status === 403 ? ticketContext(body.grants,body.ticketId) : null;
      if (context && (["O chamado deve abranger todas as unidades deste acesso.",
        "Use um chamado aprovado para a empresa deste acesso."].includes(error.message))) {
        const scope = ticketScopeName(context);
        notice(status,"O chamado aprovado tem outra abrangência. Para este acesso, selecione “" + scope + "” e use o novo protocolo após a aprovação. ");
        const retry = link(accessTicketHref(context), "Abrir chamado com a abrangência correta");
        retry.target = newTicket.target;
        retry.rel = newTicket.rel;
        status.append(retry);
        status.tabIndex = -1;
        status.focus();
      } else notice(status,error.message);
    }
    finally { form.inert = roster.inert = false; busy = false; }
  }
  form.onsubmit = event => {
    event.preventDefault();
    submit(formMode === "code" ? "issue-code" : activeUsername ? "update-access" : "create");
  };
  showView(view);
  form.inert = roster.inert = nav.inert = true;
  try {
    const directory = await api("company-directory");
    companies = directory.companies;
    company.replaceChildren(option("Selecione a empresa",""),...companies.map(item => option(item.name,item.id)));
    companyFilter.replaceChildren(option("Todas as empresas",""),...companies.map(item => option(item.name,item.id)));
    const legacy = params.get("unidade");
    const aliasBranch = pilot()?.units.find(unit => unit.legacyUnit === legacy);
    const initialBranch = params.get("unidadeId") || aliasBranch?.id;
    companyFilter.value = params.get("empresa") || (aliasBranch ? pilot().id : "");
    if (!companyFilter.value) companyFilter.selectedIndex = 0;
    filterBranches(initialBranch);
    const requested = params.get("usuario");
    await refresh(requested ? canonicalUsername(requested) : "", "edit", true);
    form.inert = roster.inert = nav.inert = false;
  } catch (error) {
    layout.replaceChildren(link(location.href,"Tentar novamente","secondary"));
    notice(status,error.message);
  }
}
