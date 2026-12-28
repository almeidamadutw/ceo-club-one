import {api, applications, element as el, isApp, link} from "./hub-common.js";

const timeZone = "America/Sao_Paulo";
const dateKey = new Intl.DateTimeFormat("sv-SE", {timeZone});
const dateTime = new Intl.DateTimeFormat("pt-BR", {
  timeZone, day:"2-digit", month:"2-digit", hour:"2-digit", minute:"2-digit"
});
const stamp = value => value ? dateTime.format(new Date(value)).replace(",", " às") : "—";
const normalize = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const appName = id => id === "metricas" ? "Métricas" : isApp(id) ? applications[id].name : id;

function button(text, className, action) {
  const node = el("button",className,text);
  node.type = "button";
  node.onclick = action;
  return node;
}

function icon(path) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns,"svg");
  svg.setAttribute("viewBox","0 0 24 24");
  svg.setAttribute("aria-hidden","true");
  const shape = document.createElementNS(ns,"path");
  shape.setAttribute("d",path);
  svg.append(shape);
  return svg;
}

function pair(title, subtitle) {
  const box = el("span","au-pair");
  box.append(el("strong","",title), el("small","",subtitle));
  return box;
}

function sessionRow(item) {
  const row = el("details","au-session");
  const summary = el("summary");
  const account = pair(item.name,item.username);
  const state = el("span",item.active ? "au-state active" : "au-state",item.active ? "Ativa" : "Encerrada");
  const seen = pair(stamp(item.startedAt),"Último registro em " + stamp(item.lastAt));
  const client = pair(item.browser || "Navegador desconhecido",item.device ? "ID " + item.device : "Sem identificador");
  client.append(el("small","au-ip",item.ip || "IP indisponível"));
  const apps = el("span","au-apps");
  for (const {app} of item.apps) apps.append(el("span","au-chip",appName(app)));
  if (!item.apps.length) apps.append(el("small","","Apenas o Hub"));
  summary.append(account, seen, client, apps, state, icon("m6 9 6 6 6-6"));
  const body = el("div","au-details");
  body.append(pair("Fim da sessão",item.active ? "Sessão ativa" : stamp(item.endedAt)));
  for (const app of item.apps) {
    body.append(pair(appName(app.app),"Primeiro registro em " + stamp(app.firstAt) + " · Último em " + stamp(app.lastAt)));
  }
  row.append(summary, body);
  return row;
}

export async function showAudit(panel) {
  const root = el("div","hub-audit");
  const head = el("div","au-bar");
  const title = el("div");
  title.append(el("h1","","Auditoria de acessos"), el("p","","Últimos 30 dias · Horário de São Paulo"));
  const refresh = button("Atualizar","secondary",() => load());
  refresh.prepend(icon("M20 5v6h-6M4 19v-6h6M20 11a8 8 0 0 0-14-4M4 13a8 8 0 0 0 14 4"));
  head.append(title, refresh);
  const status = el("p","au-status","Consultando acessos…");
  status.setAttribute("role","status");
  const alerts = el("section","au-alerts");
  const history = el("section","au-history");
  const results = el("div","au-results");
  const total = el("span","au-total");
  total.setAttribute("role","status");
  const historyHead = el("div","au-bar");
  const historyTitle = el("h2","","Histórico de acessos ");
  historyTitle.append(total);
  const filters = el("div","au-filters");
  const query = el("input");
  query.type = "search";
  query.autocomplete = "off";
  query.spellcheck = false;
  query.placeholder = "Nome, usuário, navegador, ID ou IP";
  const day = el("input");
  day.type = "date";
  const app = el("select");
  app.add(new Option("Todos os sistemas",""));
  for (const id of [...Object.keys(applications),"metricas"].sort((a,b) => appName(a).localeCompare(appName(b)))) {
    app.add(new Option(appName(id),id));
  }
  function filter() {
    limit = 15;
    renderHistory();
  }
  for (const [text, field] of [["Buscar acessos",query],["Primeiro registro",day],["Sistema",app]]) {
    const label = el("label","",text);
    field.oninput = filter;
    label.append(field);
    filters.append(label);
  }
  function reset() {
    query.value = day.value = app.value = "";
    limit = 15;
  }
  const clear = button("Limpar filtros","text-btn",() => {
    reset();
    filter();
    query.focus();
  });
  historyHead.append(historyTitle,clear);
  history.append(historyHead,filters,el("p","au-note",
    "Abra uma sessão para ver os horários por sistema. O último registro pode ser uma atualização automática."),results);
  root.append(head,status,alerts,history);
  panel.replaceChildren(root);

  let data, serial = 0, timer, reviewing = false, reviewed = false, alertLimit = 3, limit = 15;
  const expanded = new Set();
  function badge(count) {
    const node = document.getElementById("menu-audit-count");
    if (!node) return;
    node.textContent = count ? String(count) : "";
    node.hidden = !count;
  }
  function renderHistory() {
    if (!data) return;
    const term = normalize(query.value.trim());
    const sessions = data.sessions.filter(item =>
      (!day.value || dateKey.format(new Date(item.startedAt)) === day.value) &&
      (!app.value || item.apps.some(entry => entry.app === app.value)) &&
      (!term || [item.name,item.username,item.browser,item.device,item.ip].some(value => normalize(value).includes(term)))
    );
    clear.hidden = !query.value && !day.value && !app.value;
    total.textContent = String(sessions.length);
    results.replaceChildren();
    if (data.truncated) results.append(el("p","au-cut","O volume de acessos é alto. Os filtros consideram somente os registros mais recentes retornados pelo Hub."));
    if (!sessions.length) {
      results.append(el("p","au-empty",data.sessions.length ? "Nenhum acesso corresponde aos filtros." : "Nenhuma sessão registrada nos últimos 30 dias."));
      return;
    }
    const labels = el("div","au-columns");
    labels.setAttribute("aria-hidden","true");
    for (const text of ["Conta","Primeiro registro","Navegador e IP","Sistemas","Sessão"]) labels.append(el("span","",text));
    results.append(labels);
    for (const session of sessions.slice(0,limit)) {
      const row = sessionRow(session);
      row.open = expanded.has(session.id);
      row.ontoggle = () => {
        if (!row.isConnected) return;
        if (row.open) expanded.add(session.id);
        else expanded.delete(session.id);
      };
      results.append(row);
    }
    if (sessions.length > limit) results.append(button("Ver mais acessos","text-btn au-more",() => {
      const next = limit;
      limit += 15;
      renderHistory();
      results.querySelectorAll("summary")[next]?.focus();
    }));
  }
  function renderAlerts() {
    if (!data.alerts.length) reviewed = false;
    const pending = data.alerts.filter(a => !a.reviewedAt).length;
    badge(pending);
    alerts.replaceChildren();
    alerts.classList.toggle("has-alerts",pending > 0);
    const bar = el("div","au-bar");
    const caption = el("h2","","Contas diferentes no mesmo navegador");
    caption.prepend(icon(pending ? "M12 8v5m0 3v.1M2 20h20L12 3Z" : "M12 2 3 6v6c0 5 5 8 9 10 4-2 9-5 9-10V6Zm-4 10 3 3 5-6"));
    bar.append(caption);
    if (data.alerts.length) {
      const tabs = el("div","au-switch");
      for (const [done,name,count] of [[false,"Pendentes",pending],[true,"Revisados",data.alerts.length-pending]]) {
        const tab = button(name+" ("+count+")","",() => {
          reviewed = done;
          alertLimit = 3;
          renderAlerts();
          alerts.querySelector('[aria-pressed="true"]').focus();
        });
        tab.setAttribute("aria-pressed",String(done === reviewed));
        tabs.append(tab);
      }
      bar.append(tabs);
    }
    alerts.append(bar,el("p","au-note",
      "O alerta não identifica a pessoa. Trocar de perfil ou apagar os cookies pode impedir a detecção."));
    const list = data.alerts.filter(item => Boolean(item.reviewedAt) === reviewed);
    if (!list.length) alerts.append(el("p","au-quiet",reviewed ? "Nenhum alerta revisado." : "Nenhum alerta pendente."));
    for (const item of list.slice(0,alertLimit)) {
      const card = el("article","au-alert");
      const before = pair(item.previousName,item.previousUsername);
      before.append(el("small","","Antes · " + stamp(item.previousAt)));
      const after = pair(item.name,item.username);
      after.append(el("small","","Depois · " + stamp(item.at)));
      const source = pair(item.browser || "Navegador desconhecido","ID " + item.device);
      const actions = el("div","au-buttons");
      actions.append(button("Ver acessos","text-btn",() => {
        reset();
        query.value = item.device;
        filter();
        history.scrollIntoView({block:"start"});
        query.focus({preventScroll:true});
      }));
      if (reviewed) actions.append(el("small","","Revisado em " + stamp(item.reviewedAt)));
      else actions.append(button("Marcar como revisado","secondary",() => load(item.id)));
      card.append(before, icon("M4 12h16m-6-6 6 6-6 6"), after,source,actions);
      alerts.append(card);
    }
    if (list.length > alertLimit) alerts.append(button("Ver mais alertas","text-btn au-more",() => {
      const next = alertLimit;
      alertLimit += 5;
      renderAlerts();
      alerts.querySelectorAll(".au-alert")[next]?.querySelector("button").focus();
    }));
  }
  function hide() {
    serial++;
    clearTimeout(timer);
    data = null;
    reviewing = false;
    reviewed = false;
    alertLimit = 3;
    expanded.clear();
    reset();
    results.replaceChildren();
    total.textContent = "";
    alerts.replaceChildren();
    alerts.hidden = history.hidden = true;
    badge(0);
    status.textContent = "";
    refresh.disabled = false;
  }
  async function load(id) {
    if (reviewing || document.hidden || !root.isConnected) return;
    clearTimeout(timer);
    const request = ++serial;
    refresh.disabled = true;
    status.className = "au-status";
    if (!data) status.textContent = "Consultando acessos…";
    if (id) {
      reviewing = true;
      status.textContent = "Salvando revisão…";
      alerts.querySelectorAll("button").forEach(b => b.disabled = true);
    }
    try {
      if (id) await api("review-access-alert",{id});
      if (serial !== request) return;
      const next = await api("access-audit",{});
      if (serial !== request || !root.isConnected) return;
      if (!Array.isArray(next.sessions) || !Array.isArray(next.alerts)) throw new Error("Falha ao consultar os registros.");
      next.sessions.sort((a,b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
      next.alerts.sort((a,b) => Date.parse(b.at) - Date.parse(a.at));
      day.max = dateKey.format(new Date());
      alerts.hidden = history.hidden = false;
      if (id || JSON.stringify(data) !== JSON.stringify(next)) {
        data = next;
        renderAlerts();
        renderHistory();
      }
      status.textContent = (id ? "Revisão salva. " : "") + "Atualizado em " + stamp(new Date());
      if (id) alerts.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
      timer = setTimeout(() => load(),60000);
    } catch (error) {
      if (serial !== request) return;
      hide();
      const denied = error.status === 401 || error.status === 403;
      status.className = "notice";
      status.textContent = denied ? "Consulta restrita ao suporte. Confira o acesso da sua conta." :
        id ? "Não foi possível confirmar a revisão. Atualize os registros para conferir." : "Não foi possível consultar os acessos. Tente atualizar.";
      if (denied) {
        refresh.hidden = true;
        status.append(" ",link("/espaco/","Voltar ao Hub","subtle-link"));
      }
    } finally {
      if (request === serial) refresh.disabled = reviewing = false;
    }
  }
  alerts.hidden = history.hidden = true;
  document.addEventListener("visibilitychange",() => {
    if (document.hidden) hide();
    else if (!refresh.hidden) load();
  });
  window.addEventListener("pagehide",hide);
  window.addEventListener("pageshow",e => { if (e.persisted && !refresh.hidden) load(); });
  await load();
}
