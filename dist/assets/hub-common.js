export const applications = Object.freeze({
  avera: {name: "AVERA", title: "CEO Club CRM", description: "Orçamentos e retornos de pacientes", logo: "avera.webp", roles: ["member", "leader", "support"]},
  mentoria: {name: "CEO Club Mentoria", title: "Mentoria", description: "Aulas, atividades e encontros", logo: "mentoria.webp", roles: ["mentorado", "mentor", "financeiro", "suporte"]},
  lyvra: {name: "LYVRA", title: "CEO Club Finance", description: "Parcelas, cobranças e notas fiscais", logo: "lyvra.webp", roles: ["membro", "gestora", "ceo", "suporte"]},
  nezva: {name: "NEZVA", title: "CEO Club ADM", description: "Planejamentos e acompanhamento clínico", logo: "nezva.png", roles: ["operator", "admin"]},
  "re-human": {name: "RE-HUMAN", title: "Recursos Humanos", description: "Ponto, escalas e banco de horas", logo: "re-human.png", roles: ["rh", "colaborador"]},
  sterya: {name: "STERYA", title: "CEO Club CPE", description: "Laboratórios, próteses e materiais", logo: "sterya.svg", roles: ["equipe", "gestor", "laboratorio", "suporte"]},
  central: {name: "Central de Suporte", roles: ["requester", "approver", "support"]}
});
export function accountSectors(account) {
  const other = Array.isArray(account?.sectors) ? account.sectors : [];
  return [...new Set([account?.sector, ...other].filter(sector => typeof sector === "string" && sector))];
}

export const isApp = (value) => Object.hasOwn(applications, value);
export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export function normalizeTicket(value) {
  const text = (value || "").trim();
  if (uuid.test(text)) return text.toLowerCase();
  const code = /^CC-?([0-9A-F]{8})$/i.exec(text);
  return code ? "CC-" + code[1].toUpperCase() : "";
}

export async function api(action, data) {
  const options = {method: data === undefined ? "GET" : "POST", credentials: "same-origin", cache: "no-store", redirect: "error"};
  if (data !== undefined) {
    options.headers = {"Content-Type": "application/json"};
    options.body = JSON.stringify(data);
  }
  let response;
  try {
    response = await fetch("/api/hub?action=" + encodeURIComponent(action), options);
  } catch {
    throw new Error("Não foi possível conectar ao Hub. Confira a conexão e tente novamente.");
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const error = new Error(result?.error || "O Hub não conseguiu concluir a solicitação. Tente novamente.");
    error.status = response.status;
    throw error;
  }
  return result;
}

export function notice(node, message, success = false) {
  node.textContent = message;
  node.hidden = !message;
  node.classList.toggle("success", success);
}

export function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function link(href, text, className = "") {
  const anchor = element("a", className, text);
  anchor.href = href;
  return anchor;
}

export function canonicalUsername(value) {
  const cleaned = value.trim().toLowerCase();
  return cleaned.includes("@") ? cleaned : cleaned + "@ceoclubhub";
}

export function safeNext(candidate) {
  if (!candidate) return "/espaco/";
  let next;
  try { next = new URL(candidate, location.origin); } catch { return "/espaco/"; }
  if (next.origin !== location.origin || next.username || next.password) return "/espaco/";
  if (next.pathname === "/espaco/" || next.pathname === "/suporte/") return next.pathname + next.search;
  const params = next.searchParams;
  if (next.pathname !== "/api/hub" || !isApp(params.get("app"))) return "/espaco/";
  if (params.get("action") === "launch") {
    const app = params.get("app");
    const view = params.get("view");
    if (view === "integracoes" && ["avera", "nezva", "lyvra"].includes(app)) {
      return "/suporte/?" + new URLSearchParams({aba:"integracoes", sistema:app});
    }
    if (view === "acessos" && app === "nezva") return "/suporte/?aba=gerenciar-acessos";
    if (params.get("app") === "central") {
      const filters = new URLSearchParams();
      const tab = {integracoes:"integracoes", "gerenciar-acessos":"gerenciar-acessos", acessos:"pedidos-de-acesso", aprovacoes:"aprovacoes"}[params.get("view")];
      if (typeof tab === "string") filters.set("aba",tab);
      const ticket = params.get("ticket") || "";
      const reference = tab === "gerenciar-acessos" ? normalizeTicket(ticket) : (uuid.test(ticket) ? ticket : "");
      if (reference) filters.set("ticket",reference);
      return "/suporte/?" + filters;
    }
    return "/espaco/?" + new URLSearchParams({app:params.get("app")});
  }
  if (params.get("action") !== "authorize" || !/^[A-Za-z0-9_-]{43}$/.test(params.get("challenge") || "") || !/^[A-Za-z0-9_-]{32,128}$/.test(params.get("state") || "")) return "/espaco/";
  const filtered = new URLSearchParams({action:"authorize", app:params.get("app"), state:params.get("state"), challenge:params.get("challenge")});
  return "/api/hub?" + filtered;
}

export function loginPath(next) {
  return "/acesso/?" + new URLSearchParams({next: safeNext(next)});
}
