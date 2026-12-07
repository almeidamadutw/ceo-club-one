import {accountSectors, api, applications, canonicalUsername, element, link, normalizeTicket, notice, uuid} from "./hub-common.js";
import {accessTicketHref, accessTicketScope} from "./hub-access-ticket.js";

const sectorApps = {
  "Administrativo / Clínico":["nezva"], "CRC / Comercial":["avera"], "Direção":null,
  "Esterilização / Protético":["sterya"], "Financeiro":["lyvra"], "Mentoria":["mentoria"],
  "RH":["re-human"], "Suporte":null
};
const roleNames = {member:"Equipe", leader:"Liderança", support:"Suporte", requester:"Solicitante", approver:"Aprovador", operator:"Operação", admin:"Administração", rh:"RH", ceo:"CEO", laboratorio:"Laboratório"};
const alphabetical = (a,b) => a.localeCompare(b,"pt-BR",{sensitivity:"base"});
const sectorsInOrder = Object.keys(sectorApps).sort(alphabetical);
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
function unitLabel(unit) {
  return commonUnits[unit.replace(/^casal-odonto-/,"")] || unit;
}

function steryaCatalog(tenant, lab, units, render) {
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
  clinic.onchange = () => {
    const selected = clinics.find(item => item.id === clinic.value);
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
    const selected = clinics?.find(item => item.id === tenant.value);
    const guided = active && Boolean(clinics?.length) && (!tenant.value || Boolean(selected)) &&
      (!needsLab || !lab.value || selected?.labs.some(item => item.id === lab.value));
    const displayLab = guided && needsLab;
    clinicField.hidden = clinic.disabled = !guided;
    labField.hidden = laboratory.disabled = !displayLab;
    unitNames.hidden = !(guided && selected);
    if (guided) {
      clinic.replaceChildren(...makeChoices("Selecione", clinics));
      clinic.value = tenant.value;
      laboratory.replaceChildren(...makeChoices("Selecione", selected?.labs));
      laboratory.value = lab.value;
      laboratory.setCustomValidity(displayLab && selected && !selected.labs.length ? "A clínica ainda não tem laboratórios ativos." : "");
      unitNames.textContent = selected ? "Unidades da clínica: " + selected.units.map(unit => unit.name).join(", ") : "";
      if (selected && !units.value) units.value = selected.units.map(unit => unit.id).join(", ");
    }
    return guided;
  }
  return {fields: [clinicField, labField, unitNames], update};
}

function makePicker(onSelected, onUnavailable, central, usesDirectory, skipCentral) {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label","Selecionar perfil do sistema");
  const title = element("h2","","Selecionar perfil");
  const close = button("Fechar");
  const header = element("div","picker-heading");
  header.append(title,close);
  const form = element("form","form-stack");
  const units = select("unidade",[]);
  const search = input("busca",{type:"search",required:true,minLength:2,maxLength:80,placeholder:"Nome do colaborador"});
  const controls = element("div","fields");
  const submit = button("Buscar");
  submit.type = "submit";
  controls.append(label("Unidade",units),label("Nome no aplicativo",search));
  const status = element("p","hint");
  status.setAttribute("role","status");
  const results = element("div","profile-results");
  form.append(controls,submit,status,results);
  const frame = document.createElement("iframe");
  frame.title = "Perfis cadastrados na Central";
  frame.referrerPolicy = "no-referrer";
  const skip = button("Continuar sem perfil da Central");
  skip.onclick = () => {dialog.close(); skipCentral();};
  dialog.append(header,form,frame,skip);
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
    frame.src = "about:blank";
  });
  form.onsubmit = async event => {
    event.preventDefault();
    if (!usesDirectory(selectedApp) || submit.disabled) return;
    clearResults();
    const query = search.value.trim();
    if (query.length < 2) {status.textContent = "Digite ao menos duas letras do nome."; return;}
    const request = sequence;
    const id = selectedApp;
    submit.disabled = true;
    status.textContent = "Buscando perfis…";
    try {
      const data = await api("profiles",{app:id,search:query,unit:units.value});
      if (request !== sequence || !dialog.open) return;
      const profiles = data.profiles.filter(profile =>
        uuid.test(profile?.subject || "") && typeof profile.name === "string" && applications[id].roles.includes(profile.role) &&
        Array.isArray(profile.units) && profile.units.length && profile.units.every(unit => typeof unit === "string" && unit.trim())
      ).sort((a,b)=>alphabetical(a.name,b.name)||alphabetical(a.subject,b.subject));
      status.textContent = profiles.length ? "Confira o perfil e as unidades antes de selecionar." : "Nenhum perfil encontrado para esse nome e unidade.";
      for (const profile of profiles) {
        const item = button("","profile-choice");
        item.append(element("strong","",profile.name),element("span","hint",(roleNames[profile.role] || profile.role)+" · "+profile.units.map(unitLabel).join(", ")));
        const indistinguishable = profiles.some(other => other !== profile && alphabetical(other.name,profile.name) === 0 &&
          other.role === profile.role && [...other.units].sort().join(",") === [...profile.units].sort().join(","));
        if (indistinguishable) {
          item.disabled = true;
          item.append(element("small","hint","Dois cadastros têm esse nome, perfil e unidades. Confira a identificação no aplicativo antes de vincular."));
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
  window.addEventListener("message", event => {
    if (!dialog.open || usesDirectory(selectedApp) || event.source !== frame.contentWindow || event.origin !== central?.origin) return;
    const value = event.data;
    if (value?.type !== "ceoclubhub:profile" || value.app !== selectedApp || !uuid.test(value.subject || "")) return;
    if (typeof value.name !== "string" || !applications[selectedApp]?.roles.includes(value.role)) return;
    onSelected(selectedApp,{subject:value.subject, name:value.name.slice(0,120), role:value.role, units:fixedUnits[selectedApp]});
    dialog.close();
  });
  return {dialog,available:id=>usesDirectory(id)||Boolean(!directoryApps.has(id)&&central?.ready&&central.origin),open(id,initialUnit,initialName) {
    selectedApp = id;
    const isDirectory = usesDirectory(id);
    skip.hidden = id !== "central";
    title.textContent = "Perfil · " + applications[id].name;
    frame.hidden = isDirectory;
    form.hidden = !isDirectory;
    clearResults();
    if (isDirectory) {
      search.value = (initialName || "").trim().slice(0,80);
      const allowedUnits = fixedUnits[id] ? ["mentoria"] : ["salto","sorocaba"];
      units.replaceChildren(...allowedUnits.map(unit => option(commonUnits[unit],unit)));
      const current = (initialUnit || "").replace(/^casal-odonto-/,"");
      units.value = allowedUnits.includes(current) ? current : allowedUnits[0];
    } else {
      const query = new URLSearchParams({action:"launch",app:"central",view:"gerenciar-acessos",sistema:id==="central"?"cc-one":"mentoria",unidade:"mentoria"});
      frame.src = "/api/hub?" + query;
    }
    dialog.showModal();
    if (isDirectory) search.focus();
  }};
}

export async function showAccess(parent, params, central) {
  if (params.get("sistema") === "lyvra") {
    const {showLyvraAccounts} = await import("./integrations/lyvra-access.js");
    return showLyvraAccounts(parent, params);
  }
  if (params.get("sistema") === "sterya") {
    const {showSteryaAccounts} = await import("./integrations/sterya.js");
    return showSteryaAccounts(parent, params);
  }
  if (params.get("sistema") === "mentoria") {
    const { showMentoriaAccounts } = await import("./integrations/mentoria-accounts.js");
    return showMentoriaAccounts(parent, params.get("ticket"));
  }
  const layout = element("section","admin-layout");
  const title = element("div","heading");
  title.append(element("h1","","Acessos do Hub"));
  const status = element("p","notice");
  status.setAttribute("role","status");
  status.hidden = true;
  parent.append(title,status,layout);
  title.append(link("/suporte/?aba=gerenciar-acessos&sistema=mentoria", "Acessos da Mentoria", "secondary"));
  title.append(link("/suporte/?aba=gerenciar-acessos&sistema=lyvra", "Acessos do LYVRA", "secondary"));
  title.append(link("/suporte/?aba=gerenciar-acessos&sistema=sterya", "Acessos do STERYA", "secondary"));

  const form = element("form","admin-box");
  const formTitle = element("h2","","Cadastrar integrante");
  formTitle.tabIndex = -1;
  const formIntro = element("p","hint","");
  const newAccount = button("Novo acesso","text-btn");
  newAccount.hidden = true;
  const formHeader = element("div","access-card-header");
  formHeader.append(formTitle,formIntro,newAccount);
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
  fields.append(label("Nome completo",displayName),label("Usuário de entrada",usernameControl),usernameHint,label("Setor principal",sector));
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
  const grants = element("div");
  const centralOptions = element("details");
  const centralSummary = element("summary");
  centralOptions.append(centralSummary,element("p","hint","Vincule um perfil à Central se a pessoa precisar acompanhar ou atender chamados. Os aplicativos podem ser liberados separadamente."));
  const rows = new Map();
  let directories = {};
  const usesDirectory = id => directories[id] ?? directoryApps.has(id);
  const picker = makePicker((app,value) => {
    const row = rows.get(app);
    if (!row) return;
    Object.assign(row.selection,{subject:value.subject,name:value.name,role:value.role,units:[...new Set(value.units)]});
    row.searchFailed = false;
    if (applications[app].roles.includes(value.role)) row.role.value = value.role;
    row.units.value = row.selection.units.join(", ");
    row.syncChecks();
    row.update();
  },app => {
    const row = rows.get(app);
    row.searchFailed = true;
    row.update();
  },central,usesDirectory,skipCentral);
  function skipCentral() {
    const row = rows.get("central");
    row.toggle.checked = false;
    row.update();
    centralOptions.open = false;
    centralSummary.focus();
  }
  parent.append(picker.dialog);
  const grantHeading = element("div");
  grantHeading.append(element("h2","","Aplicativos e unidades"),element("p","hint","Você pode criar a conta agora e vincular os aplicativos depois."));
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
    const unitChecks = new Map();
    const unitOptions = element("div","unit-options");
    if (defaultUnits) {
      units.readOnly = true;
      units.value = defaultUnits.join(", ");
      unitOptions.append(element("p","hint",id === "central" ? "A Central atende todas as unidades. Solicitantes consultam apenas seus próprios chamados." : "Este perfil pertence à unidade Mentoria."));
    } else if (id === "re-human" || id === "avera" || id === "nezva") {
      for (const city of ["salto","sorocaba"]) {
        const unit = id === "re-human" ? city : "casal-odonto-" + city;
        const [field,box] = check(commonUnits[city]);
        box.onchange = () => {units.value = [...unitChecks].filter(([,box]) => box.checked).map(([unit])=>unit).join(", "); validateUnits();};
        unitChecks.set(unit,box);
        unitOptions.append(field);
      }
    }
    function syncChecks() {
      const assigned = units.value.split(",").map(x=>x.trim());
      for (const [unit,box] of unitChecks) box.checked = assigned.includes(unit);
    }
    const validateUnits = () => {
      const count = splitUnits(units.value).length;
      const onlyOne = mode.value === "new" && ((id === "re-human" && role.value === "colaborador") || (id === "avera" && role.value === "member"));
      units.setCustomValidity(onlyOne && count !== 1 ? "Selecione uma única unidade para este perfil." : "");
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
    pick.onclick = () => picker.open(id,splitUnits(units.value)[0],selection.name || displayName.value);
    later.onclick = () => {
      if (id === "central") return skipCentral();
      toggle.checked = false;
      update();
      toggle.focus();
    };
    existingFields.append(picked,pick,guidance,later);
    const extraFields = element("div","fields");
    const area = select("area",[["","Selecione"],["collections","Cobranças"],["invoices","Notas fiscais"],["reminders","Lembretes"]]);
    const tenant = input("tenantId",{required:true,pattern:uuidFieldPattern,maxLength:36,placeholder:"ID da clínica no STERYA"});
    const lab = input("laboratoryId",{required:true,pattern:uuidFieldPattern,maxLength:36,placeholder:"ID do laboratório no STERYA"});
    const areaField = label("Área do financeiro",area);
    const tenantField = label("Clínica no STERYA",tenant);
    const labField = label("Laboratório vinculado",lab);
    area.required = true;
    if (id === "lyvra") extraFields.append(areaField);
    const cpe = id === "sterya" ? steryaCatalog(tenant, lab, units, () => update()) : null;
    if (cpe) extraFields.append(...cpe.fields,tenantField,labField);
    details.append(existingFields,grantFields,unitOptions,extraFields);
    const update = () => {
      const linked = toggle.checked && !wrapper.hidden;
      const isNew = mode.value === "new";
      if (id === "central") {
        const roleName = roleNames[role.value] || role.value;
        centralSummary.textContent = "Central de Suporte · opcional" + (linked ? " · " + (roleName || "vínculo selecionado") : "");
      }
      details.hidden = !linked;
      details.querySelectorAll("input,select,button").forEach(control => {control.disabled = !linked;});
      mode.disabled = !linked || Boolean(mode.dataset.saved);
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
        : selection.name ? "O Hub usará o perfil e as unidades deste cadastro." : selection.subject ? "" : "Busque a pessoa pelo nome e confira as unidades antes de vincular.";
      guidance.hidden = !guidance.textContent;
      later.hidden = Boolean(selection.subject) || (id !== "central" && configured && !failed);
      later.disabled = !linked || isNew || later.hidden;
      const showScope = isNew || Boolean(selection.subject);
      grantFields.hidden = unitOptions.hidden = !showScope;
      const lockScope = !linked || !showScope || (!isNew && Boolean(selection.name));
      role.disabled = units.disabled = lockScope;
      unitChecks.forEach(box => {box.disabled = lockScope;});
      for (const opt of role.options) {
        opt.disabled = isNew && ((id === "central" && opt.value !== "" && opt.value !== "requester") || (id === "mentoria" && opt.value === "suporte"));
      }
      if (role.selectedOptions[0]?.disabled) role.value = "";
      if (id === "central" && isNew) role.value = "requester";
      const showArea = linked && isNew && id === "lyvra" && role.value === "membro";
      const showTenant = linked && isNew && id === "sterya";
      const showLab = showTenant && role.value === "laboratorio";
      const guided = cpe?.update(showTenant, showLab);
      areaField.hidden = area.disabled = !showArea;
      tenantField.hidden = tenant.disabled = !showTenant || guided;
      labField.hidden = lab.disabled = !showLab || guided;
      if (cpe) {
        units.parentElement.hidden = Boolean(guided);
        units.disabled = units.disabled || guided;
      }
      extraFields.hidden = !showArea && !showTenant;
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
    rows.set(id,{wrapper,toggle,update,selection,role,units,pick,later,syncChecks,mode,area,tenant,lab,searchFailed:false});
  }
  const applySectors = () => {
    additional.hidden = !sector.value;
    centralOptions.hidden = !sector.value;
    for (const [name,{field,control}] of sectorChecks) {
      field.hidden = name === sector.value;
      control.disabled = !sector.value || name === sector.value;
    }
    const selected = selectedSectors();
    for (const [id,row] of rows) {
      const allowed = sectorsAllow(selected,id);
      row.wrapper.hidden = !allowed;
      row.update();
    }
  };
  choices.addEventListener("change",applySectors);
  sector.addEventListener("change",() => {
    const promoted = sectorChecks.get(sector.value)?.control;
    if (promoted?.checked && previousPrimary) sectorChecks.get(previousPrimary).control.checked = true;
    if (promoted) promoted.checked = false;
    previousPrimary = sector.value;
    applySectors();
  });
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
  settings.append(fields,additional,enabledField,grantHeading,grants,centralOptions);
  form.append(formHeader,settings,label("Chamado aprovado",approvedTicket),ticketHelp,identityLabel,save,result);
  const roster = element("section","access-roster");
  const rosterTitle = element("h2","","Acessos cadastrados");
  rosterTitle.id = "access-roster-title";
  roster.setAttribute("aria-labelledby",rosterTitle.id);
  const rosterHeader = element("div","access-card-header");
  rosterHeader.append(rosterTitle,element("p","hint","Gerencie os acessos e emita códigos de recuperação. As senhas ficam ocultas."));
  const columns = element("div","access-roster-columns");
  columns.setAttribute("aria-hidden","true");
  columns.append(element("span","","Pessoa"),element("span","","Função e permissões"),element("span","","Conta"));
  const accountList = element("ul","access-account-list");
  const emptyList = element("p","empty access-empty","Carregando contas…");
  roster.append(rosterHeader,columns,accountList,emptyList);
  layout.append(form,roster);
  let users = new Map();
  let activeUsername = "";
  let formMode = "create";
  let busy = false;

  function ticketContext(requested, previous) {
    const account = users.get(activeUsername);
    const sectors = selectedSectors();
    const selection = requested ?? [...rows].filter(([id,row]) => sectorsAllow(sectors,id) && row.toggle.checked)
      .map(([app,row]) => ({app,units:splitUnits(row.units.value)}));
    const scope = accessTicketScope([...(account?.grants || []), ...(formMode === "code" ? [] : selection)]);
    return {mode:formMode, activated:account?.activated, enabled:enabled.checked,
      scope:scope || (previous ? "mentoria" : ""), username:canonicalUsername(username.value), previous};
  }

  function updateTicketHelp() {
    const context = ticketContext();
    scopeHelp.textContent = context.scope === "mentoria" ? "Para este acesso, selecione “Hub · todas as unidades” no chamado. "
      : context.scope ? "Unidade do chamado: " + unitLabel(context.scope) + ". " : "";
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
    formTitle.focus();
  }
  newAccount.onclick = () => openForm("","create");

  function renderRoster() {
    const ordered = [...users.values()].sort((a,b)=>alphabetical(a.displayName,b.displayName)||alphabetical(a.username,b.username));
    emptyList.hidden = ordered.length > 0;
    emptyList.textContent = "Nenhum acesso cadastrado.";
    columns.hidden = ordered.length === 0;
    accountList.replaceChildren();
    for (const account of ordered) {
      const row = element("li","access-account-row");
      const selected = account.username === activeUsername;
      row.classList.toggle("selected",selected);
      const person = element("div","access-person");
      person.append(element("strong","",account.displayName),element("small","hint",account.username));

      const permissions = element("div","access-permissions");
      for (const name of accountSectors(account)) permissions.append(element("span","access-chip",name));
      for (const grant of account.grants || []) {
        const app = applications[grant.app]?.name;
        if (!app) continue;
        const role = roleNames[grant.role] || grant.role;
        const scope = (grant.units || []).map(unitLabel).join(", ");
        permissions.append(element("p","access-grant",app + " · " + role + (scope ? " · " + scope : "")));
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
  }

  function loadAccount() {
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
    newAccount.hidden = !account;
    settings.hidden = settings.disabled = issuing;
    username.value = (account?.username || "").replace(/@ceoclubhub$/i,"");
    username.readOnly = Boolean(account);
    displayName.value = account?.displayName || "";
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
    centralOptions.open = false;
    for (const [id,row] of rows) {
      const grant = existing.get(id);
      row.toggle.checked = Boolean(grant);
      row.mode.value = grant?.provision?.kind === "new" ? "new" : "existing";
      row.mode.dataset.saved = grant ? "1" : "";
      row.area.value = grant?.provision?.area || "";
      row.tenant.value = grant?.provision?.tenantId || "";
      row.lab.value = grant?.provision?.laboratoryId || "";
      Object.assign(row.selection,{subject:grant?.subject || "",name:"",role:"",units:[]});
      row.searchFailed = false;
      row.role.value = grant?.role || "";
      row.units.value = (grant?.units || fixedUnits[id] || []).join(", ");
      row.syncChecks();
      row.update();
    }
    applySectors();
    updateTicketHelp();
    renderRoster();
  }
  async function refresh(target, mode = "edit") {
    const payload = await api("users");
    directories = payload.directories || {};
    users = new Map(payload.users.map(item=>[item.username,item]));
    activeUsername = users.has(target) ? target : "";
    formMode = activeUsername ? mode : "create";
    loadAccount();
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
      const selected = selectedSectors();
      for (const [app,row] of rows) {
        if (!sectorsAllow(selected,app) || !row.toggle.checked || row.mode.value !== "existing" || uuid.test(row.selection.subject)) continue;
        if (app === "central") centralOptions.open = true;
        notice(status,"Selecione pelo nome o perfil existente no " + applications[app].name + " ou vincule este aplicativo depois.");
        (row.pick.hidden ? row.later : row.pick).focus();
        return;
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
      body.grants = [...rows.entries()].filter(([id,row])=>sectorsAllow(body.sectors,id)&&row.toggle.checked).map(([app,row])=>{
        const grant = {app,role:row.role.value,units:splitUnits(row.units.value)};
        if (row.mode.value === "new") {
          const provision = {kind:"new"};
          if (!row.area.disabled) provision.area = row.area.value;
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
      if (error.status === 403 && error.message === "O chamado deve abranger todas as unidades deste acesso.") {
        const context = ticketContext(body.grants, body.ticketId);
        const scope = context.scope === "mentoria" ? "Hub · todas as unidades" : unitLabel(context.scope);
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
  form.inert = true;
  try {
    const requested = params.get("usuario");
    await refresh(requested ? canonicalUsername(requested) : "");
    form.inert = false;
  } catch (error) {
    layout.replaceChildren(link(location.href,"Tentar novamente","secondary"));
    notice(status,error.message);
  }
}
