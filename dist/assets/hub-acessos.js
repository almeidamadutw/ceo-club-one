import {api, applications, canonicalUsername, element, link, notice, uuid} from "./hub-common.js";

const sectorApps = {
  "Administrativo / Clínico":["nezva"], "CRC / Comercial":["avera"], "Direção":null,
  "Esterilização / Protético":["sterya"], "Financeiro":["lyvra"], "Mentoria":["mentoria"],
  "RH":["re-human"], "Suporte":null
};
const roleNames = {member:"Equipe", leader:"Liderança", support:"Suporte", requester:"Solicitante", approver:"Aprovador", operator:"Operação", admin:"Administração", rh:"RH", ceo:"CEO", laboratorio:"Laboratório"};
const alphabetical = (a,b) => a.localeCompare(b,"pt-BR",{sensitivity:"base"});
const sectorAllows = (sector,id) => Object.hasOwn(sectorApps,sector) && (id === "central" || !sectorApps[sector] || sectorApps[sector].includes(id));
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

const commonUnits = {sorocaba:"Sorocaba",salto:"Salto",mentoria:"Mentoria",outra:"Outra unidade"};
const fixedUnits = {central:["salto","sorocaba","mentoria","outra"],mentoria:["mentoria"]};
function makePicker(onSelected, central) {
  if (!central?.ready || !central.origin) return null;
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label","Selecionar perfil do sistema");
  const row = element("div","actions");
  const title = element("h2","","Selecionar perfil");
  const units = select("unidade",[["salto","Salto"],["sorocaba","Sorocaba"],["mentoria","Mentoria"],["outra","Outra unidade"]]);
  const close = button("Fechar");
  const frame = document.createElement("iframe");
  frame.title = "Perfis cadastrados na Central";
  frame.referrerPolicy = "no-referrer";
  row.append(title,label("Unidade",units),close);
  dialog.append(row,frame);
  let selectedApp = "";
  function reload() {
    const system = selectedApp === "central" ? "cc-one" : selectedApp === "lyvra" ? "lyrva" : selectedApp;
    const query = new URLSearchParams({action:"launch",app:"central",view:"gerenciar-acessos",sistema:system,unidade:units.value});
    frame.src = "/api/hub?" + query;
  }
  units.onchange = reload;
  close.onclick = () => dialog.close();
  dialog.addEventListener("close",() => { selectedApp = ""; frame.src = "about:blank"; });
  window.addEventListener("message", event => {
    if (!dialog.open || event.source !== frame.contentWindow || event.origin !== central.origin) return;
    const value = event.data;
    if (value?.type !== "ceoclubhub:profile" || (value.app === "lyrva" ? "lyvra" : value.app) !== selectedApp || !uuid.test(value.subject || "")) return;
    if (typeof value.name !== "string" || typeof value.role !== "string" || typeof value.unit !== "string") return;
    onSelected(selectedApp,{subject:value.subject, name:value.name.slice(0,120), role:value.role, unit:value.unit.slice(0,100)});
    dialog.close();
  });
  return {dialog,open(id) {
    selectedApp = id;
    title.textContent = "Perfil · " + applications[id].name;
    units.value = (id === "central" || id === "mentoria") ? "mentoria" : "salto";
    reload();
    dialog.showModal();
  }};
}

export async function showAccess(parent, params, central) {
  const layout = element("section","admin-layout");
  const title = element("div","heading");
  title.append(element("h1","","Acessos do Hub"),element("p","","Crie usuários, vincule os aplicativos do setor e emita códigos de uso único."));
  const status = element("p","notice");
  status.setAttribute("role","status");
  status.hidden = true;
  parent.append(title,layout,status);

  const form = element("form","admin-box");
  const choose = select("conta",[["","Criar usuário"]]);
  form.append(label("Conta do Hub",choose));
  const username = input("username",{required:true,placeholder:"seunome@ceoclubhub",maxLength:64,autocapitalize:"none",spellcheck:false});
  const displayName = input("displayName",{required:true,maxLength:120});
  const sector = select("sector",[["","Escolha o setor"],...Object.keys(sectorApps).sort(alphabetical).map(s=>[s,s])]);
  sector.required = true;
  const fields = element("div","fields");
  fields.append(label("Usuário",username),label("Nome",displayName),label("Setor",sector));
  const [enabledField,enabled] = check("Conta habilitada",true);
  const grants = element("div");
  const rows = new Map();
  const picker = makePicker((app,value) => {
    const row = rows.get(app);
    if (!row) return;
    row.subject.value = value.subject;
    row.picked.textContent = value.name;
    if (applications[app].roles.includes(value.role)) row.role.value = value.role;
    const existingUnits = row.units.value.split(",").map(x=>x.trim()).filter(Boolean);
    if (value.unit && !existingUnits.includes(value.unit)) existingUnits.push(value.unit);
    row.units.value = (fixedUnits[app] || existingUnits).join(", ");
    row.syncChecks();
  },central);
  if (picker) parent.append(picker.dialog);
  const grantHeading = element("div");
  grantHeading.append(element("h2","","Aplicativos e unidades"),element("p","hint","Você pode criar a conta agora e vincular os aplicativos depois."));
  for (const id of Object.keys(applications).sort((a,b)=>alphabetical(applications[a].name,applications[b].name))) {
    const app = applications[id];
    const wrapper = element("div","grant");
    const [toggleLabel,toggle] = check(app.name);
    const details = element("div","grant-details");
    const role = select("role",[["","Selecione"],...app.roles.map(id=>[id,roleNames[id] || id.charAt(0).toUpperCase()+id.slice(1)])]);
    role.required = true;
    const subject = input("subject",{required:true,pattern:uuid.source.slice(1,-1),maxLength:36,placeholder:"ID do perfil"});
    const units = input("units",{required:true,maxLength:1500,placeholder:"Unidades separadas por vírgula"});
    const defaultUnits = fixedUnits[id];
    const unitChecks = new Map();
    const unitOptions = element("div","unit-options");
    if (defaultUnits) {
      units.readOnly = true;
      units.value = defaultUnits.join(", ");
      unitOptions.append(element("p","hint",id === "central" ? "A Central atende todas as unidades. Solicitantes consultam apenas seus próprios chamados." : "Este perfil pertence à unidade Mentoria."));
    } else if (id === "re-human") {
      for (const unit of ["salto","sorocaba"]) {
        const [field,box] = check(commonUnits[unit]);
        box.onchange = () => {units.value = [...unitChecks].filter(([,box]) => box.checked).map(([unit])=>unit).join(", ");};
        unitChecks.set(unit,box);
        unitOptions.append(field);
      }
    }
    function syncChecks() {
      const assigned = units.value.split(",").map(x=>x.trim());
      for (const [unit,box] of unitChecks) box.checked = assigned.includes(unit);
    }
    units.oninput = syncChecks;
    const picked = element("p","hint");
    const grantFields = element("div","fields");
    grantFields.append(label("Perfil de acesso",role),label("Unidades liberadas",units));
    const manual = document.createElement("details");
    manual.append(element("summary","","Identificador no sistema de origem"),label("ID do perfil",subject));
    subject.addEventListener("invalid",() => {manual.open = true;});
    if (picker) {
      const pick = button("Selecionar perfil no sistema");
      pick.onclick = () => picker.open(id);
      details.append(pick,picked);
    } else manual.open = true;
    details.append(grantFields,unitOptions,manual);
    const update = () => {
      details.hidden = !toggle.checked;
      details.querySelectorAll("input,select,button").forEach(el => {el.disabled = !toggle.checked;});
    };
    toggle.onchange = update;
    update();
    wrapper.append(toggleLabel,details);
    grants.append(wrapper);
    rows.set(id,{wrapper,toggle,update,subject,role,units,picked,manual,syncChecks});
  }
  const applySector = () => {
    for (const [id,row] of rows) {
      const allowed = sectorAllows(sector.value,id);
      row.wrapper.hidden = !allowed;
      if (!allowed) {row.toggle.checked = false; row.update();}
    }
  };
  sector.addEventListener("change",applySector);
  const approvedTicket = input("ticketId",{required:true,pattern:uuid.source.slice(1,-1),placeholder:"Protocolo completo",maxLength:36});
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
  form.append(fields,enabledField,grantHeading,grants,label("Chamado aprovado",approvedTicket),ticketHelp,identityLabel,actions,result);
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
    sector.value = account?.sector || "";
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
      row.subject.value = grant?.subject || "";
      row.role.value = grant?.role || "";
      row.units.value = (grant?.units || fixedUnits[id] || []).join(", ");
      row.syncChecks();
      row.picked.textContent = "";
      row.manual.open = !picker;
      row.update();
    }
    applySector();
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
      body.grants = [...rows.entries()].filter(([id,row])=>sectorAllows(sector.value,id)&&row.toggle.checked).map(([app,row])=>({
        app,role:row.role.value,subject:row.subject.value.trim(),units:[...new Set(row.units.value.split(",").map(x=>x.trim()).filter(Boolean))]
      }));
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
