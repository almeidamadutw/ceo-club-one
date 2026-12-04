import {accountSectors, applications, api, element, isApp, link, loginPath, notice} from "./hub-common.js";
import {showAccess} from "./hub-acessos.js";

const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const support = location.pathname.startsWith("/suporte");
const appId = params.get("app");
const tab = params.get("aba");
const panel = $("#panel");
const appHref = id => "/espaco/?" + new URLSearchParams({app: id});
let user = null;
let sessionUnavailable = false;
let grants = new Map();

function logo(id) {
  const img = document.createElement("img");
  img.src = "/assets/apps/" + applications[id].logo;
  img.alt = "";
  img.width = img.height = 44;
  const mark = element("span", "app-mark app-" + id);
  mark.append(img);
  return mark;
}

function installFramePolicy() {
  const origins = new Set();
  for (const grant of grants.values()) {
    if (!grant.ready || !grant.origin) continue;
    try {
      const url = new URL(grant.origin);
      if (url.protocol === "https:" && url.origin === grant.origin) origins.add(url.origin);
    } catch { /* Unconfigured origins cannot be embedded. */ }
  }
  const policy = document.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = "frame-src 'self' " + [...origins].join(" ");
  document.head.append(policy);
}

function active(anchor) { anchor.setAttribute("aria-current", "page"); }
function heading(title, description) {
  const block = element("div", "heading");
  block.append(element("h1", "", title));
  if (description) block.append(element("p", "", description));
  return block;
}
function setTitle(title) {
  $("#current-page").textContent = title;
  document.title = title + " | CEO Club Hub";
}

function openHome() {
  setTitle("Área de trabalho");
  active($("#menu-home"));
  const firstName = user.displayName?.trim().split(/\s+/)[0];
  panel.append(heading(firstName ? "Olá, " + firstName : "Área de trabalho", "Escolha um aplicativo para começar."));
  const section = element("section", "apps-section");
  section.append(element("h2", "", "Seus aplicativos"));
  const grid = element("div", "app-grid");
  for (const [id, definition] of Object.entries(applications)) {
    if (id === "central" || !grants.has(id)) continue;
    const available = grants.get(id).ready;
    const card = available ? link(appHref(id), "", "app-card") : element("article", "app-card unavailable");
    const info = element("div", "app-info");
    info.append(element("strong", "", definition.name), element("span", "", definition.description));
    card.append(logo(id), info);
    if (!available) card.append(element("span", "status", "Em integração"));
    grid.append(card);
  }
  if (!grid.children.length) section.append(element("p", "empty", "Seu usuário ainda não tem aplicativos liberados. Solicite o acesso à equipe de suporte."), link("/suporte/?novo=1&sistema=cc-one&categoria=acesso", "Solicitar acesso", "secondary"));
  else section.append(grid);
  panel.append(section);
}

function launch(id, view) {
  const query = new URLSearchParams({action:"launch", app:id});
  if (view) query.set("view", view);
  return "/api/hub?" + query;
}

function showFrame(url, title, parent = panel) {
  const region = element("section", "app-view");
  const toolbar = element("div", "frame-toolbar");
  const full = link(url, "Abrir em tela cheia", "text-btn");
  toolbar.append(element("h1", "frame-title", title), full);
  const frame = document.createElement("iframe");
  frame.title = title;
  frame.referrerPolicy = "no-referrer";
  frame.src = url;
  frame.allow = "fullscreen; clipboard-write; microphone";
  region.append(toolbar, frame);
  parent.append(region);
}
function openApplication() {
  const grant = grants.get(appId);
  if (!isApp(appId) || !grant || appId === "central") {
    setTitle("Aplicativo indisponível");
    panel.append(heading("Acesso indisponível", "Seu setor não tem acesso a este aplicativo."), link("/espaco/", "Voltar à área de trabalho", "secondary"));
    return;
  }
  setTitle(applications[appId].name);
  if (!grant.ready) {
    panel.append(heading("Aplicativo em integração", "O suporte ainda está configurando a entrada deste aplicativo pelo Hub."), link("/espaco/", "Voltar à área de trabalho", "secondary"));
    return;
  }
  $("#work").classList.add("with-app");
  showFrame(launch(appId), applications[appId].name);
}

function ticketStaff() {
  return user?.isSupport === true || grants.get("central")?.role === "approver";
}

async function nativeSupport(options) {
  const {mountCentralSupport} = await import("./central-support.js");
  mountCentralSupport(panel, params, {
    ...options,
    isSignedIn: Boolean(user),
    loginHref: loginPath(location.pathname + location.search)
  });
}

function selectSupportNav() {
  const privileged = user?.isSupport;
  const access = tab === "acessos" || tab === "gerenciar-acessos";
  const integrations = tab === "integracoes";
  const current = params.get("novo") === "1" ? "#menu-new-ticket" : tab === "aprovacoes" && ticketStaff() ? "#menu-approvals" :
    access && privileged ? "#menu-access" : integrations && privileged ? "#menu-integrations" :
    tab === "pedidos-de-acesso" && ticketStaff() ? "#menu-access-tickets" : "#menu-tickets";
  active($(current));
  return {privileged, access, integrations};
}
function toolLinks(links) {
  const holder = element("nav","tool-links");
  holder.setAttribute("aria-label","Ferramentas da Central");
  for (const [label,url] of links) holder.append(link(url,label,"secondary"));
  return holder;
}
function openSupport() {
  setTitle("Central de Suporte");
  active($("#rail-support"));
  const {privileged, access, integrations} = selectSupportNav();
  const isNew = params.get("novo") === "1";
  if (isNew) return nativeSupport({newTicket:true});
  if (!user) {
    if (!sessionUnavailable && (params.has("ticket") || tab)) return location.replace(loginPath(location.pathname + location.search));
    panel.append(heading("Central de Suporte",sessionUnavailable ? "A consulta à sua sessão está indisponível. Você ainda pode abrir um chamado." : "Entre no Hub para consultar seus chamados."),
      link(loginPath(location.pathname + location.search),"Entrar para consultar chamados","primary"),link("/suporte/?novo=1","Abrir chamado","secondary"));
    return;
  }
  const authorizedTools = [
    ["avera","integracoes","Clinicorp no AVERA"],
    ["lyvra","integracoes","Clinicorp no LYVRA"],
    ["nezva","acessos","Unidades do NEZVA"]
  ].filter(([id,view]) => privileged && grants.get(id)?.ready && ((view === "acessos" && access) || (view === "integracoes" && integrations)));
  const selectedTool = authorizedTools.find(([id]) => params.get("ferramenta") === id);
  const links = [];
  if (authorizedTools.length) {
    const base = "/suporte/?" + new URLSearchParams({aba:access ? "gerenciar-acessos":"integracoes"});
    if (selectedTool) links.push([access ? "Contas do Hub" : "Todas as integrações",base]);
    for (const [id,,name] of authorizedTools) if (id !== selectedTool?.[0]) links.push([name, base+"&ferramenta="+id]);
  }
  if (links.length) panel.append(toolLinks(links));
  if (selectedTool) return showFrame(launch(selectedTool[0],selectedTool[1]), selectedTool[2]);
  if ((access || integrations) && !privileged) {
    panel.append(heading("Área restrita ao suporte", "A equipe recebe solicitações de acesso e integração pela Central."), link("/suporte/?novo=1&sistema=cc-one", "Abrir chamado", "secondary"));
    return;
  }
  if (access) return showAccess(panel, params, grants.get("central"));
  if (integrations) {
    panel.append(heading("Integrações", links.length ? "Escolha um sistema para consultar sua integração." :
      "Nenhuma integração está disponível para a sua conta."));
    return;
  }
  const view = tab === "pedidos-de-acesso" ? "acessos" : tab === "aprovacoes" ? "aprovacoes" : "chamados";
  if (view === "aprovacoes" && !ticketStaff()) {
    panel.append(heading("Aprovações","A consulta das aprovações é reservada à equipe de suporte e à responsável pelas decisões."),link("/suporte/?aba=chamados","Ir para chamados","secondary"));
    return;
  }
  return nativeSupport({view});
}

async function init() {
  try {
    const result = await api("session");
    user = result.user;
  } catch (error) {
    sessionUnavailable = error.status !== 401;
    if (!support && sessionUnavailable) {
      const wrapper = $("#loading");
      wrapper.replaceChildren(element("p","",error.message),link(location.href,"Tentar novamente","secondary"),link("/suporte/?novo=1","Falar com suporte","subtle-link"));
      return;
    }
  }
  if (!support && !user) return location.replace(loginPath(location.pathname + location.search));
  grants = new Map((user?.grants || []).filter(grant => isApp(grant.app)).map(grant => [grant.app,grant]));
  installFramePolicy();
  $("#work").hidden = false;
  $("#loading").hidden = true;
  $("#logout").hidden = !user;
  $("#enter").hidden = Boolean(user);
  if (user) {
    $("#side-name").textContent = user.displayName || user.username;
    $("#side-sector").textContent = accountSectors(user).join(" · ") || user.username;
    $("#avatar").textContent = (user.displayName || user.username).trim().split(/\s+/).slice(0,2).map(s => s[0]).join("").toUpperCase();
    $("#menu-access").hidden = $("#menu-integrations").hidden = !user.isSupport;
    $("#menu-approvals").hidden = !ticketStaff();
    if (support) $("#menu-access-tickets").hidden = !ticketStaff();
  } else $(".side-person").hidden = true;
  for (const id of Object.keys(applications)) {
    if (id === "central" || !grants.has(id)) continue;
    const anchor = link(appHref(id),"","rail-link");
    anchor.append(logo(id));
    anchor.title = applications[id].name;
    anchor.setAttribute("aria-label",anchor.title);
    if (!support && id === appId) active(anchor);
    $("#rail-apps").append(anchor);
  }
  if (support) await openSupport();
  else if (appId) openApplication();
  else openHome();
}
$("#logout").addEventListener("click", async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await api("logout",{});
    panel.replaceChildren();
    location.replace("/acesso/");
  } catch (error) {
    notice($("#global-error"),error.message);
    button.disabled = false;
  }
});
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
init().catch(error => notice($("#global-error"),error.message));
