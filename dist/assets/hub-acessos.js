import {accountSectors, api, applications, canonicalUsername, element, link, notice, uuid} from "./hub-common.js";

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

function makePicker(onSelected, central) {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label","Selecionar perfil do sistema");
  const title = element("h2","","Selecionar perfil");
  const close = button("Fechar");
  const header = element("div","picker-heading");
  header.append(title,close);
  const form = element("form","form-stack");
  const units = select("unidade",[["salto","Salto"],["sorocaba","Sorocaba"]]);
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
  dialog.append(header,form,frame);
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
    if (!directoryApps.has(selectedApp) || submit.disabled) return;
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
        if (profiles.some(other=>other!==profile&&other.name===profile.name)) item.append(element("small","hint","ID · "+profile.subject));
        item.onclick = () => {onSelected(id,profile);dialog.close();};
        results.append(item);
      }
    } catch (error) {
      if (request === sequence && dialog.open) status.textContent = error.message;
    } finally {
      if (request === sequence) submit.disabled = false;
    }
  };
  window.addEventListener("message", event => {
    if (!dialog.open || directoryApps.has(selectedApp) || event.source !== frame.contentWindow || event.origin !== central?.origin) return;
    const value = event.data;
    if (value?.type !== "ceoclubhub:profile" || value.app !== selectedApp || !uuid.test(value.subject || "")) return;
    if (typeof value.name !== "string" || !applications[selectedApp]?.roles.includes(value.role)) return;
    onSelected(selectedApp,{subject:value.subject, name:value.name.slice(0,120), role:value.role, units:fixedUnits[selectedApp]});
    dialog.close();
  });
  return {dialog,available:id=>directoryApps.has(id)||Boolean(central?.ready&&central.origin),open(id,initialUnit) {
    selectedApp = id;
    const isDirectory = directoryApps.has(id);
    title.textContent = "Perfil · " + applications[id].name;
    frame.hidden = isDirectory;
    form.hidden = !isDirectory;
    clearResults();
    if (isDirectory) {
      search.value = "";
      units.value = /sorocaba$/i.test(initialUnit || "") ? "sorocaba" : "salto";
    } else {
      const query = new URLSearchParams({action:"launch",app:"central",view:"gerenciar-acessos",sistema:id==="central"?"cc-one":"mentoria",unidade:"mentoria"});
      frame.src = "/api/hub?" + query;
    }
    dialog.showModal();
    if (isDirectory) search.focus();
  }};
}

export async function showAccess(parent, params, central) {
  const layout = element("section","admin-layout");
  const title = element("div","heading");
  title.append(element("h1","","Acessos do Hub"),element("p","","Crie usuários, libere aplicativos por setor e emita códigos de uso único."));
  const status = element("p","notice");
  status.setAttribute("role","status");
  status.hidden = true;
  parent.append(title,layout,status);

  const form = element("form","admin-box");
  const choose = select("conta",[["","Criar usuário"]]);
  form.append(label("Conta do Hub",choose));
  const username = input("username",{required:true,placeholder:"seunome@ceoclubhub",maxLength:64,autocapitalize:"none",spellcheck:false});
  const displayName = input("displayName",{required:true,maxLength:120});
  const sector = select("sector",[["","Escolha o setor"],...sectorsInOrder.map(s=>[s,s])]);
  sector.required = true;
  const fields = element("div","fields");
  fields.append(label("Usuário",username),label("Nome",displayName),label("Setor principal",sector));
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
  const rows = new Map();
  const picker = makePicker((app,value) => {
    const row = rows.get(app);
    if (!row) return;
    row.subject.value = value.subject;
    row.picked.textContent = value.name;
    if (applications[app].roles.includes(value.role)) row.role.value = value.role;
    row.units.value = [...new Set(value.units)].join(", ");
    row.syncChecks();
    row.update();
  },central);
  parent.append(picker.dialog);
  const grantHeading = element("div");
  grantHeading.append(element("h2","","Aplicativos e unidades"),element("p","hint","Você pode criar a conta agora e vincular os aplicativos depois."));
  for (const id of Object.keys(applications).sort((a,b)=>alphabetical(applications[a].name,applications[b].name))) {
    const app = applications[id];
    const wrapper = element("div","grant");
    const [toggleLabel,toggle] = check(app.name);
    const details = element("div","grant-details");
    const mode = select("vinculo",[["existing","Vincular perfil existente"],["new","Novo perfil neste aplicativo"]]);
    const modeField = label("Vínculo com o aplicativo",mode);
    details.append(modeField);
    const role = select("role",[["","Selecione"],...app.roles.map(id=>[id,roleNames[id] || id.charAt(0).toUpperCase()+id.slice(1)])]);
    role.required = true;
    const subject = input("subject",{required:true,pattern:uuidFieldPattern,maxLength:36,placeholder:"ID do perfil"});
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
    const manual = document.createElement("details");
    manual.append(element("summary","","Identificador no sistema de origem"),label("ID do perfil",subject));
    subject.addEventListener("invalid",() => {manual.open = true;});
    const existingFields = element("div","grant-details");
    if (picker.available(id)) {
      const pick = button("Selecionar perfil no sistema");
      pick.onclick = () => picker.open(id,splitUnits(units.value)[0]);
      existingFields.append(pick,picked);
    } else manual.open = true;
    existingFields.append(manual);
    const extraFields = element("div","fields");
    const area = select("area",[["","Selecione"],["collections","Cobranças"],["invoices","Notas fiscais"],["reminders","Lembretes"]]);
    const tenant = input("tenantId",{required:true,pattern:uuidFieldPattern,maxLength:36,placeholder:"ID da clínica no STERYA"});
    const lab = input("laboratoryId",{required:true,pattern:uuidFieldPattern,maxLength:36,placeholder:"ID do laboratório no STERYA"});
    const areaField = label("Área do financeiro",area);
    const tenantField = label("Clínica no STERYA",tenant);
    const labField = label("Laboratório vinculado",lab);
    area.required = true;
    if (id === "lyvra") extraFields.append(areaField);
    if (id === "sterya") extraFields.append(tenantField,labField);
    details.append(existingFields,grantFields,unitOptions,extraFields);
    const update = () => {
      const linked = toggle.checked && !wrapper.hidden;
      const isNew = mode.value === "new";
      details.hidden = !linked;
      details.querySelectorAll("input,select,button").forEach(control => {control.disabled = !linked;});
      mode.disabled = !linked || Boolean(mode.dataset.saved);
      existingFields.hidden = isNew;
      existingFields.querySelectorAll("input,button").forEach(control => {control.disabled = !linked || isNew;});
      for (const opt of role.options) {
        opt.disabled = isNew && ((id === "central" && opt.value !== "" && opt.value !== "requester") || (id === "mentoria" && opt.value === "suporte"));
      }
      if (role.selectedOptions[0]?.disabled) role.value = "";
      if (id === "central" && isNew) role.value = "requester";
      const showArea = linked && isNew && id === "lyvra" && role.value === "membro";
      const showTenant = linked && isNew && id === "sterya";
      const showLab = showTenant && role.value === "laboratorio";
      areaField.hidden = area.disabled = !showArea;
      tenantField.hidden = tenant.disabled = !showTenant;
      labField.hidden = lab.disabled = !showLab;
      extraFields.hidden = !showArea && !showTenant;
      validateUnits();
    };
    mode.onchange = role.onchange = toggle.onchange = update;
    update();
    wrapper.append(toggleLabel,details);
    grants.append(wrapper);
    rows.set(id,{wrapper,toggle,update,subject,role,units,picked,manual,syncChecks,mode,area,tenant,lab});
  }
  const applySectors = () => {
    additional.hidden = !sector.value;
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
  const approvedTicket = input("ticketId",{required:true,pattern:uuidFieldPattern,placeholder:"Protocolo completo",maxLength:36});
  if (uuid.test(params.get("ticket") || "")) approvedTicket.value = params.get("ticket");
  const ticketHelp = element("p","hint");
  ticketHelp.append(document.createTextNode("Use o protocolo de um chamado aprovado e em execução. "),link("/suporte/?aba=pedidos-de-acesso","Consultar chamados"));
  const [identityLabel,identity] = check("Confirmei a identidade da pessoa titular da conta.");
  const save = button("Criar usuário e emitir código","primary");
  save.type = "submit";
  const issue = button("Emitir código");
  const actions = element("div","actions");
  actions.append(save,issue);
  const result = element("div","code-box");
  result.hidden = true;
  result.setAttribute("role","status");
  form.append(fields,additional,enabledField,grantHeading,grants,label("Chamado aprovado",approvedTicket),ticketHelp,identityLabel,actions,result);
  layout.append(form);
  let users = new Map();
  let busy = false;
  function loadAccount() {
    result.hidden = true;
    result.replaceChildren();
    notice(status,"");
    const account = users.get(choose.value);
    username.value = account?.username || "";
    username.readOnly = Boolean(account);
    displayName.value = account?.displayName || "";
    const savedSectors = accountSectors(account);
    sector.value = account?.sector || savedSectors[0] || "";
    previousPrimary = sector.value;
    for (const [name,{control}] of sectorChecks) control.checked = name !== sector.value && savedSectors.includes(name);
    enabledField.hidden = !account;
    enabled.checked = account?.enabled ?? true;
    identity.checked = false;
    identity.required = !account;
    save.textContent = account ? "Salvar acessos" : "Criar usuário e emitir código";
    issue.hidden = !account;
    issue.disabled = !account?.enabled;
    issue.textContent = account?.activated ? "Emitir código de recuperação" : "Emitir código de ativação";
    const existing = new Map((account?.grants || []).map(grant => [grant.app,grant]));
    for (const [id,row] of rows) {
      const grant = existing.get(id);
      row.toggle.checked = Boolean(grant);
      row.mode.value = grant?.provision?.kind === "new" ? "new" : "existing";
      row.mode.dataset.saved = grant ? "1" : "";
      row.area.value = grant?.provision?.area || "";
      row.tenant.value = grant?.provision?.tenantId || "";
      row.lab.value = grant?.provision?.laboratoryId || "";
      row.subject.value = grant?.subject || "";
      row.role.value = grant?.role || "";
      row.units.value = (grant?.units || fixedUnits[id] || []).join(", ");
      row.syncChecks();
      row.picked.textContent = "";
      row.manual.open = !picker.available(id);
      row.update();
    }
    applySectors();
  }
  async function refresh(target) {
    const payload = await api("users");
    users = new Map(payload.users.map(item=>[item.username,item]));
    choose.replaceChildren(option("Criar usuário",""));
    for (const account of [...users.values()].sort((a,b)=>alphabetical(a.displayName,b.displayName)||alphabetical(a.username,b.username))) {
      choose.add(option(account.displayName + " · " + account.username,account.username));
    }
    choose.value = users.has(target) ? target : "";
    loadAccount();
    if (target && !choose.value) username.value = target;
  }
  choose.addEventListener("change",loadAccount);
  function showCode(response) {
    result.replaceChildren(element("strong","","Código de uso único"),element("output","",response.code));
    const expiry = new Date(response.expiresAt);
    if (!Number.isNaN(+expiry)) result.append(element("p","","Válido até " + expiry.toLocaleString("pt-BR") + "."));
    result.hidden = false;
  }
  async function submit(action) {
    if (busy) return;
    const target = canonicalUsername(username.value);
    if (!approvedTicket.reportValidity()) return;
    if (action !== "update-access" && !identity.checked) {
      notice(status,"Confirme a identidade da pessoa antes de emitir o código.");
      return identity.focus();
    }
    if (action !== "issue-code" && !form.reportValidity()) return;
    busy = true;
    form.inert = true;
    result.hidden = true;
    result.replaceChildren();
    notice(status,"");
    const account = users.get(choose.value);
    const body = {username:target,ticketId:approvedTicket.value.trim()};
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
          if (!row.tenant.disabled) provision.tenantId = row.tenant.value.trim();
          if (!row.lab.disabled) provision.laboratoryId = row.lab.value.trim();
          return {...grant,provision};
        }
        return {...grant,subject:row.subject.value.trim()};
      });
      if (account) body.enabled = enabled.checked;
    }
    try {
      const response = await api(action,body);
      // Keep a returned code visible even if the independent list refresh fails.
      try { await refresh(target); }
      catch { notice(status,"Operação concluída. Atualize a página para recarregar a lista.",true); }
      if (response.code) showCode(response);
      else notice(status,"Acessos atualizados.",true);
      approvedTicket.value = "";
      identity.checked = false;
    } catch (error) { notice(status,error.message); }
    finally { form.inert = false; busy = false; }
  }
  form.onsubmit = event => {event.preventDefault(); submit(choose.value ? "update-access" : "create");};
  issue.onclick = () => submit("issue-code");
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
