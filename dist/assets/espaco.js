import {accountSectors, applications, api, element, isApp, link, loginPath, notice} from "./hub-common.js";
import {showAccess} from "./hub-acessos.js";
import {showIntegrations} from "./hub-integrations.js";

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
let centralTickets = false;
let mentoria = null;
let mentoriaError = "";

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
  if (support && tab === "integracoes" && (params.get("sistema") ?? params.get("ferramenta")) === "lyvra" && user?.isSupport) {
    origins.add("https://www.facebook.com");
    origins.add("https://web.facebook.com");
  }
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
  return user?.isSupport === true || grants.get("central")?.role === "approver" ||
    (!centralTickets && ["support", "approver"].includes(mentoria?.role));
}

function mentoriaLogin() {
  return "/api/central-support?" + new URLSearchParams({mentoria: "entry", next: location.pathname + location.search});
}

async function resolveMentoria() {
  if (location.hash.startsWith("#mentoria=")) {
    const code = location.hash.slice("#mentoria=".length);
    history.replaceState(null, "", location.pathname + location.search);
    try {
      const response = await fetch("/api/central-support?mentoria=exchange", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({code}), cache: "no-store"
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Entre novamente com a conta da Mentoria.");
      const target = new URL(result.next, location.origin);
      if (target.origin !== location.origin || target.pathname !== "/suporte/") throw new Error("Retorno da Central inválido.");
      location.replace(target.href);
      return true;
    } catch (error) {
      mentoriaError = error.message;
    }
  }
  try {
    const response = await fetch("/api/central-support?mode=mentoria-session", {cache: "no-store"});
    if (response.ok) mentoria = await response.json();
  } catch { /* The normal Hub entry remains available. */ }
  return false;
}

async function nativeSupport(options) {
  if (!centralTickets && !mentoria && !options.newTicket) {
    panel.append(heading("Consultar chamados", mentoriaError || "Entre com sua conta para acompanhar seus chamados."),
      link(loginPath(location.pathname + location.search), "Entrar no Hub", "primary"),
      link(mentoriaLogin(), "Entrar com a conta da Mentoria", "secondary"),
      link("/suporte/?novo=1", "Abrir chamado", "secondary"));
    return;
  }
  const {mountCentralSupport} = await import("./central-support.js");
  mountCentralSupport(panel, params, {
    ...options,
    isSignedIn: Boolean(centralTickets || mentoria),
    loginHref: loginPath(location.pathname + location.search)
  });
}

function selectSupportNav() {
  const privileged = user?.isSupport;
  const access = tab === "acessos" || tab === "gerenciar-acessos";
  const companies = tab === "empresas";
  const integrations = tab === "integracoes";
  const operations = tab === "operacoes" || tab === "operacao-avera";
  const mentoriaOperations = operations && mentoria?.canOperateMentoria && params.get("sistema") === "mentoria";
  const current = params.get("novo") === "1" ? "#menu-new-ticket" : tab === "aprovacoes" && ticketStaff() ? "#menu-approvals" :
    access && privileged ? "#menu-access" : companies && privileged ? "#menu-companies" : integrations && privileged ? "#menu-integrations" :
    operations && (privileged || mentoriaOperations) ? "#menu-operations" :
    tab === "pedidos-de-acesso" && ticketStaff() ? "#menu-access-tickets" : "#menu-tickets";
  active($(current));
  return {privileged, access, companies, integrations, operations, mentoriaOperations};
}
async function openSupport() {
  setTitle("Central de Suporte");
  active($("#rail-support"));
  const {privileged, access, companies, integrations, operations, mentoriaOperations} = selectSupportNav();
  const isNew = params.get("novo") === "1";
  if (isNew && params.get("sistema") === "nezva" && params.get("tipo") === "cadastro_dentista") {
    const {showNezvaDentistRequest} = await import("./nezva-dentist-request.js");
    return showNezvaDentistRequest(panel, params);
  }
  if (isNew) return nativeSupport({newTicket:true});
  if (!user && !mentoria) {
    panel.append(heading("Central de Suporte", mentoriaError ||
      (sessionUnavailable ? "A consulta à sua sessão está indisponível. Você ainda pode abrir um chamado." : "Entre para consultar seus chamados.")),
      link(loginPath(location.pathname + location.search), "Entrar no Hub", "primary"),
      link(mentoriaLogin(), "Entrar com a conta da Mentoria", "secondary"),
      link("/suporte/?novo=1", "Abrir chamado", "secondary"));
    return;
  }
  if (mentoriaOperations && !privileged) {
    setTitle("Operações da Mentoria");
    panel.append(heading("Operações da Mentoria"));
    const {mountMentoriaSupport} = await import("./integrations/mentoria-support.js");
    return mountMentoriaSupport(panel, params);
  }
  if ((access || companies || integrations || operations) && !privileged) {
    panel.append(heading("Área restrita ao suporte", "A equipe recebe solicitações de acesso e integração pela Central."));
    if (operations && params.get("sistema") === "mentoria" && !mentoria) {
      panel.append(link(mentoriaLogin(), "Entrar com a conta da Mentoria", "primary"));
    }
    panel.append(link("/suporte/?novo=1&sistema=cc-one", "Abrir chamado", "secondary"));
    return;
  }
  if (integrations) {
    setTitle("Integrações");
    return showIntegrations(panel, params);
  }
  if (operations) {
    setTitle("Operações de suporte");
    return showIntegrations(panel, params, true);
  }
  if (access) {
    setTitle("Acessos");
    return showAccess(panel, params, grants.get("central"));
  }
  if (companies) {
    setTitle("Empresas");
    const {showCompanies} = await import("./hub-companies.js");
    return showCompanies(panel);
  }
  const view = tab === "pedidos-de-acesso" ? "acessos" : tab === "aprovacoes" ? "aprovacoes" : "chamados";
  if (view === "aprovacoes" && !ticketStaff()) {
    panel.append(heading("Aprovações","A consulta das aprovações é reservada à equipe de suporte e à responsável pelas decisões."));
    if (!mentoria) panel.append(link(mentoriaLogin(), "Entrar com a conta da Mentoria", "primary"));
    panel.append(link("/suporte/?aba=chamados","Ir para chamados","secondary"));
    return;
  }
  return nativeSupport({view});
}

async function init() {
  try {
    const result = await api("session");
    user = result.user;
    centralTickets = result.centralTickets === true;
  } catch (error) {
    sessionUnavailable = error.status !== 401;
    if (!support && sessionUnavailable) {
      const wrapper = $("#loading");
      wrapper.replaceChildren(element("p","",error.message),link(location.href,"Tentar novamente","secondary"),link("/suporte/?novo=1","Falar com suporte","subtle-link"));
      return;
    }
  }
  if (support && await resolveMentoria()) return;
  if (!support && !user) return location.replace(loginPath(location.pathname + location.search));
  grants = new Map((user?.grants || []).filter(grant => isApp(grant.app)).map(grant => [grant.app,grant]));
  installFramePolicy();
  $("#work").hidden = false;
  $("#loading").hidden = true;
  $("#logout").hidden = !user && !mentoria;
  $("#enter").hidden = Boolean(user || mentoria);
  if (user) {
    $("#side-name").textContent = user.displayName || user.username;
    $("#side-sector").textContent = accountSectors(user).join(" · ") || user.username;
    $("#avatar").textContent = (user.displayName || user.username).trim().split(/\s+/).slice(0,2).map(s => s[0]).join("").toUpperCase();
    $("#menu-access").hidden = $("#menu-integrations").hidden = !user.isSupport;
    $("#menu-approvals").hidden = !ticketStaff();
    if (support) {
      $("#menu-access-tickets").hidden = !ticketStaff();
      $("#menu-operations").hidden = !user.isSupport;
      $("#menu-companies").hidden = !user.isSupport;
    }
  } else if (mentoria) {
    $("#side-name").textContent = "Conta da Mentoria";
    $("#side-sector").textContent = "Central de Suporte";
    $("#avatar").textContent = "M";
  } else $(".side-person").hidden = true;
  if (support && mentoria) {
    $("#menu-approvals").hidden = $("#menu-access-tickets").hidden = !ticketStaff();
    if (mentoria.canOperateMentoria && !user?.isSupport) {
      $("#menu-operations").href = "/suporte/?aba=operacoes&sistema=mentoria";
      $("#menu-operations").hidden = false;
    }
  }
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
    if (mentoria) {
      const response = await fetch("/api/central-support?mentoria=logout", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: "{}"
      });
      if (!response.ok) throw new Error("Não foi possível encerrar a sessão da Mentoria.");
    }
    if (user) await api("logout",{});
    panel.replaceChildren();
    location.replace("/acesso/");
  } catch (error) {
    notice($("#global-error"),error.message);
    button.disabled = false;
  }
});
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
init().catch(error => notice($("#global-error"),error.message));
