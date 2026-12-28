import {accountSectors, applications, api, element, isApp, link, loginPath, notice} from "./hub-common.js";

import {accessTicketHref} from "./hub-access-ticket.js";

const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const support = location.pathname.startsWith("/suporte");
const appId = params.get("app");
const tab = params.get("aba");
const panel = $("#panel");
const appHref = id => "/espaco/?" + new URLSearchParams({app: id});
const appTicketsHref = id => "/suporte/?" + new URLSearchParams({aba: "chamados", sistema: id});
let user = null;
let sessionUnavailable = false;
let grants = new Map();
let centralTickets = false;
let mentoria = null;
let mentoriaError = "";
const metricsPage = support ? tab === "metricas" : appId === "metricas";
const metricsHref = () => user ? appHref("metricas") : "/suporte/?aba=metricas";
let metricsAccess = null;
function metricsMark(light = false) {
  const mark = element("span","app-mark app-metricas");
  const icon = element("img");
  icon.src = light ? "/assets/apps/metricas-clara.png" : "/assets/apps/metricas.png";
  icon.alt = "";
  mark.append(icon);
  return mark;
}
function metricsShortcut() {
  const anchor = link(metricsHref(),"","rail-link");
  anchor.append(metricsMark(true));
  anchor.title = "Métricas";
  anchor.setAttribute("aria-label",anchor.title);
  if (metricsPage) active(anchor);
  $("#rail-apps").append(anchor);
  const menuLink = link(metricsHref(),"Métricas");
  if (metricsPage) active(menuLink);
  $("#menu-home").after(menuLink);
  const grid = $(".apps-section .app-grid");
  if (grid) {
    const card = link(metricsHref(),"","app-card");
    const info = element("div","app-info");
    info.append(element("strong","","Métricas"),element("span","","Ações e produtividade da equipe"));
    card.append(metricsMark(),info);
    grid.prepend(card);
  }
  if (metricsAccess.expiresAt) {
    const end = performance.now()+metricsAccess.remainingMs;
    const check = () => {
      if (performance.now()>=end || Date.now()>=Date.parse(metricsAccess.expiresAt)) {
        anchor.remove();
        menuLink.remove();
        if (metricsPage || grid) location.reload();
      }
    };
    setTimeout(check,Math.min(metricsAccess.remainingMs+5,2147483647));
    document.addEventListener("visibilitychange",check);
  }
}
async function openMetrics() {
  setTitle("Métricas");
  if (!user && !mentoria) {
    panel.append(heading("Métricas","Entre para consultar as ações da equipe."),
      link(loginPath(appHref("metricas")),"Entrar pelo Hub","primary"),
      link(mentoriaLogin(),"Entrar pela Mentoria","secondary"));
    return;
  }
  const {showMetrics} = await import("./hub-metrics.js");
  return showMetrics(panel);
}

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
  const grant = grants.get(appId);
  if (!support && grant?.embedded && grant.origin) origins.add(grant.origin);
  if (support && tab === "integracoes" && (params.get("sistema") ?? params.get("ferramenta")) === "lyvra" && user?.isSupport) {
    origins.add("https://www.facebook.com");
    origins.add("https://web.facebook.com");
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
    const available = grants.get(id).ready && grants.get(id).embedded;
    const card = available ? link(appHref(id), "", "app-card") : element("article", "app-card unavailable");
    const info = element("div", "app-info");
    info.append(element("strong", "", definition.name), element("span", "", definition.description));
    if (user.isSupport && available && ["avera","nezva","lyvra","sterya","re-human"].includes(id))
      info.append(element("small","beta-caption","Modo beta disponível no painel"));
    card.append(logo(id), info);
    if (!available) card.append(element("span", "status", "Em integração"));
    grid.append(card);
  }
  if (!grid.children.length) section.append(element("p", "empty", "Seu usuário ainda não tem aplicativos liberados. Solicite o acesso à equipe de suporte."), link("/suporte/?novo=1&sistema=cc-one&categoria=acesso", "Solicitar acesso", "secondary"));
  else section.append(grid);
  panel.append(section);
}

function openApplication() {
  const grant = grants.get(appId);
  if (!isApp(appId) || appId === "central") {
    setTitle("Aplicativo indisponível");
    panel.append(heading("Acesso indisponível", "Seu setor não tem acesso a este aplicativo."), link("/espaco/", "Voltar à área de trabalho", "secondary"));
    return;
  }
  const app = applications[appId];
  setTitle(app.name);
  if (!grant) {
    const actions = element("div", "actions");
    actions.append(
      link(accessTicketHref({mode:"edit", enabled:true, username:user.username}), "Solicitar acesso", "primary"),
      link("/espaco/", "Voltar à área de trabalho", "secondary")
    );
    panel.append(heading("Solicitar acesso ao " + app.name,
      "O " + app.name + " ainda não está liberado para sua conta. Para pedir a liberação, informe o aplicativo e as unidades no chamado."), actions);
    return;
  }
  $("#work").dataset.app = appId;
  $("#work").classList.add("with-app");
  const logout = $("#logout");
  logout.className = "rail-link rail-logout";
  logout.setAttribute("aria-label", "Sair do Hub");
  $("#rail-support").after(logout);
  const entry = element("section", "app-entry");
  entry.append(logo(appId));
  panel.append(entry);

  if (!grant.ready || !grant.embedded || !grant.origin) {
    entry.append(heading(app.name, "O painel deste aplicativo ainda não está disponível dentro do Hub."), link("/espaco/", "Voltar à área de trabalho", "secondary"));
    return;
  }
  if (appId === "mentoria" && grant.role === "suporte" && centralTickets && grants.has("central")) {
    location.replace(appTicketsHref(appId));
    return;
  }
  mountAppPanel(app, grant, entry);
}

function mountAppPanel(app, grant, entry) {
  const status = element("p", "app-entry-status", "Conectando ao aplicativo…");
  status.setAttribute("role", "status");
  const progress = element("div", "app-entry-progress");
  progress.setAttribute("aria-hidden", "true");
  entry.append(heading(app.name), status, progress);

  const frame = element("iframe", "app-frame");
  frame.title = "Painel do " + app.name;
  frame.referrerPolicy = "no-referrer";
  const sandbox = ["allow-same-origin", "allow-scripts", "allow-forms", "allow-modals", "allow-downloads", "allow-popups"];
  if (appId === "lyvra") sandbox.push("allow-popups-to-escape-sandbox");
  frame.setAttribute("sandbox", sandbox.join(" "));
  frame.hidden = true;

  const tickets = appTicketsHref(appId);
  const newTicket = "/suporte/?" + new URLSearchParams({novo: "1", sistema: appId});
  let deadline;
  let slow;
  const retry = link(appHref(appId), "Tentar novamente", "secondary");
  retry.hidden = true;
  entry.append(retry);
  const clearStage = () => {
    clearTimeout(deadline);
    clearTimeout(slow);
    retry.hidden = true;
  };
  const stop = () => {
    window.removeEventListener("message", receiveMessage);
    clearStage();
  };
  const fail = (message, signedOut = false) => {
    stop();
    frame.remove();
    progress.remove();
    entry.hidden = false;
    status.textContent = message;
    if (signedOut) entry.append(link(loginPath(appHref(appId)), "Entrar no Hub", "primary"));
    else retry.hidden = false;
    entry.append(link(newTicket, "Falar com suporte", "subtle-link"));
  };
  // The startup, Hub authorization and panel render are separate requests.
  // A slow successful step must not consume the next step's deadline.
  const waitForStage = (message, limit) => {
    clearStage();
    status.textContent = message;
    slow = setTimeout(() => {
      status.textContent = "A abertura está demorando. Você pode aguardar ou tentar de novo.";
      retry.hidden = false;
    }, 12_000);
    deadline = setTimeout(() => fail("O aplicativo não respondeu a tempo."), limit);
  };
  let authorizing = false;
  let openingPanel = false;
  let supportChallenge = false;

  async function receiveMessage(event) {
    if (event.origin !== grant.origin || event.source !== frame.contentWindow || !event.data) return;
    const {type, challenge, state, code, app: nextApp, unit, handoff} = event.data;
    try {
      if (!authorizing && type === "ceo-club-hub:authorize") {
        authorizing = true;
        waitForStage("Confirmando seu acesso…", 25_000);
        const result = await api("authorize-embed", {app: appId, challenge, state});
        if (!frame.isConnected) return;
        const callback = new URL(result.callback);
        if (callback.origin !== grant.origin || callback.searchParams.get("embed") !== "1") throw new Error();
        openingPanel = true;
        waitForStage("Abrindo o painel…", 45_000);
        frame.src = callback.href;
      } else if (openingPanel && type === "ceo-club-hub:ready") {
        clearStage();
        entry.hidden = true;
        frame.hidden = false;
      } else if (type === "ceo-club-hub:unavailable") {
        fail("Não foi possível iniciar a sessão do aplicativo pelo Hub.");
      } else if (openingPanel && type === "ceo-club-hub:workspace") {
        location.assign("/espaco/");
      } else if (openingPanel && type === "ceo-club-hub:support") {
        location.assign(newTicket);
      } else if (openingPanel && type === "ceo-club-hub:tickets") {
        location.assign(tickets);
      } else if (openingPanel && type === "ceo-club-hub:application" &&
          ["avera", "nezva"].includes(appId) && ["avera", "nezva"].includes(nextApp) && grants.get(nextApp)?.ready) {
        location.assign(appHref(nextApp));
      } else if (openingPanel && appId === "avera" && user.isSupport && type === "ceo-club-hub:avera-operations") {
        location.assign("/suporte/?aba=operacao-avera");
      } else if (openingPanel && appId === "nezva" && type === "ceo-club-hub:dentist-request" &&
          ["salto", "sorocaba"].includes(unit) && typeof handoff === "string" && /^[\w-]{43}$/.test(handoff)) {
        const query = new URLSearchParams({novo: "1", sistema: "nezva", tipo: "cadastro_dentista", unidade: unit});
        location.assign("/suporte/?" + query + "#handoff=" + handoff);
      } else if (openingPanel && appId === "mentoria" && type === "ceo-club-hub:mentoria-support") {
        if (centralTickets) return location.assign(tickets);
        if (supportChallenge) return;
        supportChallenge = true;
        const result = await mentoriaSupportRequest("embed-entry", {});
        frame.contentWindow?.postMessage({type: "ceo-club-hub:mentoria-support-challenge", challenge: result.challenge}, grant.origin);
      } else if (supportChallenge && type === "ceo-club-hub:mentoria-support-code") {
        supportChallenge = false;
        const result = await mentoriaSupportRequest("exchange", {code});
        const target = new URL(result.next, location.origin);
        if (target.origin !== location.origin || target.pathname !== "/suporte/") throw new Error();
        location.assign(target.pathname + target.search);
      }
    } catch (error) {
      if (frame.isConnected) fail(error.status ? error.message : "Não foi possível abrir o painel pelo Hub.", error.status === 401);
    }
  }

  waitForStage("Conectando ao aplicativo…", 25_000);
  window.addEventListener("message", receiveMessage);
  const start = new URL(grant.embedStartUrl || "/", location.origin);
  const direct = start.protocol === "https:" && start.origin === grant.origin && start.origin !== location.origin &&
    start.searchParams.get("embed") === "1";
  frame.src = direct ? start.href : "/api/hub?" + new URLSearchParams({action: "launch", app: appId, embed: "1"});
  panel.append(frame);
}

async function mentoriaSupportRequest(action, body) {
  const response = await fetch("/api/central-support?mentoria=" + action, {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body), cache: "no-store", redirect: "error"
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Não foi possível acessar a Central pela Mentoria.");
  return result;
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
      const result = await mentoriaSupportRequest("exchange", {code});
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
  const audit = tab === "auditoria";
  const companies = tab === "empresas";
  const integrations = tab === "integracoes";
  const operations = tab === "operacoes" || tab === "operacao-avera";
  const mentoriaOperations = operations && mentoria?.canOperateMentoria && params.get("sistema") === "mentoria";
  const current = params.get("novo") === "1" ? "#menu-new-ticket" : tab === "aprovacoes" && ticketStaff() ? "#menu-approvals" :
    audit && privileged ? "#menu-audit" : access && privileged ? "#menu-access" : companies && privileged ? "#menu-companies" : integrations && privileged ? "#menu-integrations" :
    operations && (privileged || mentoriaOperations) ? "#menu-operations" :
    tab === "pedidos-de-acesso" && ticketStaff() ? "#menu-access-tickets" : "#menu-tickets";
  active($(current));
  return {privileged, access, audit, companies, integrations, operations, mentoriaOperations};
}
async function openSupport() {
  setTitle("Central de Suporte");
  active($("#rail-support"));
  const {privileged, access, audit, companies, integrations, operations, mentoriaOperations} = selectSupportNav();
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
  if ((audit || access || companies || integrations || operations) && !privileged) {
    panel.append(heading("Área restrita ao suporte", "A equipe recebe solicitações de acesso e integração pela Central."));
    if (operations && params.get("sistema") === "mentoria" && !mentoria) {
      panel.append(link(mentoriaLogin(), "Entrar com a conta da Mentoria", "primary"));
    }
    panel.append(link("/suporte/?novo=1&sistema=cc-one", "Abrir chamado", "secondary"));
    return;
  }
  if (audit) {
    setTitle("Auditoria de acessos");
    const {showAudit} = await import("./hub-audit.js");
    return showAudit(panel);
  }
  if (integrations || operations) {
    setTitle(integrations ? "Integrações" : "Operações de suporte");
    const {showIntegrations} = await import("./hub-integrations.js");
    return showIntegrations(panel, params, operations);
  }
  if (access) {
    setTitle("Acessos");
    const {showAccess} = await import("./hub-acessos.js");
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
  const mentoriaPending = support && !location.hash.startsWith("#mentoria=") ? resolveMentoria() : null;
  try {
    const result = await api(support && !metricsPage ? "central-session" : (appId === "mentoria" || support ? "session" : "workspace-session"));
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
  if (support && await (mentoriaPending ?? resolveMentoria())) return;
  if (!support && !user) return location.replace(loginPath(location.pathname + location.search));
  grants = new Map((user?.grants || []).filter(grant => isApp(grant.app)).map(grant => [grant.app,grant]));
  // Warm just the authorized origin. Requesting /start early would change
  // the one-use state in another tab before the user chooses NEZVA.
  const nezva = grants.get("nezva");
  if (appId !== "nezva" && nezva?.embedded && nezva.ready && nezva.origin?.startsWith("https://")) {
    const connection = document.createElement("link");
    connection.rel = "preconnect";
    connection.href = nezva.origin;
    document.head.append(connection);
  }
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
    const auditLink = $("#menu-audit");
    if (auditLink && user.isSupport === true) {
      auditLink.hidden = false;
      const count = $("#menu-audit-count");
      if (Number.isSafeInteger(user.auditPending) && user.auditPending > 0) {
        count.textContent = String(user.auditPending);
        count.hidden = false;
      }
    }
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
  if (metricsPage) await openMetrics();
  else if (support) await openSupport();
  else if (appId) openApplication();
  else openHome();

  // A slow metrics service must never block the rest of the Hub.
  if (user?.isSupport || user?.grants.some(g => ["leader","gestora","gestor","approver","admin"].includes(g.role))
      || (!user && mentoria?.role === "approver")) {
    metricsAccess = await api("metrics",{month:null}).catch(()=>null);
    if (metricsAccess) metricsShortcut();
  }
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
