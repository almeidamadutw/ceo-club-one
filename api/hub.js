"use strict";

const { auditContext, accessAudit } = require("../lib/hub-audit");
const { teamMetrics } = require("../lib/hub-metrics");
const { createHash } = require("node:crypto");
const { directoryAvailability, findProfiles, steryaAccessCatalog } = require("../lib/hub-directory");
const { accountCompany, companyAdmin, companyDirectory, newAccountGrants, verifyDirectoryBranch } = require("../lib/hub-companies");
const {
  apps, accountFields, username, uuidPattern, opaquePattern, opaque, digest, HubError, reject,
  encodePassword, verifyPassword, newCode, codeHash, readOrigin, configuredApps, checkAppAuth, sessionHash, cookie, databaseRpc, rpc
} = require("../lib/hub-auth");

const reads = new Set(["session", "workspace-session", "central-session", "users", "launch", "authorize", "sterya-access-options", "company-directory", "companies"]);
const writes = new Set(["access-audit", "review-access-alert", "metrics", "profiles", "login", "logout", "activate", "reset", "create", "issue-code", "update-access", "central-ticket-entry", "authorize-embed", "exchange", "introspect", "save-company"]);
const invalidLogin = () => reject(401, "Usuário ou senha incorretos.");
const shortTicket = /^CC-?([\da-f]{8})$/i;
const centralTicketViews = new Set(["chamados", "acessos", "aprovacoes"]);
const centralViews = ["chamados", "integracoes", "gerenciar-acessos", "acessos", "aprovacoes"];
function withAvailability(account, configs) {
  return { ...account, grants: account.grants.map(grant => {
    const config = configs.get(grant.app);
    const start = config?.ready && config.embedded ? new URL(config.start) : null;
    start?.searchParams.set("embed", "1");
    return { ...grant, ready: config?.ready === true, origin: config?.ready ? config.start.origin : null,
      ...(start ? { embedded: true, embedStartUrl: start.href } : {}) };
  }) };
}
function destination(app, action, configs) {
  const config = configs.get(app);
  if (!config || (action === "launch" && !config.ready)) reject(503, "Este aplicativo ainda está em integração com o Hub.");
  return config;
}
function safeRedirect(res, url) {
  res.setHeader("Location", url.toString());
  return res.status(303).end();
}
async function authorizationCallback({ config, app, session, challenge, state, embedded = false }) {
  if (typeof challenge !== "string" || !opaquePattern.test(challenge) ||
      typeof state !== "string" || !/^[\w-]{32,128}$/.test(state)) reject(400, "Pedido de entrada inválido.");
  const code = opaque();
  await rpc("authorize", { sessionHash: session, app, challenge, codeHash: digest(code) });
  const target = new URL(config.callback);
  target.searchParams.set("code", code);
  target.searchParams.set("state", state);
  if (embedded) target.searchParams.set("embed", "1");
  return target;
}
function bodyFor(req) {
  if (req.method !== "POST") return {};
  if (!(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) reject(415, "Envie dados JSON.");
  let value;
  try { value = typeof req.body === "string" ? JSON.parse(req.body) : req.body; } catch {}
  if (!value || Array.isArray(value) || typeof value !== "object" || JSON.stringify(value).length > 48000) reject(400, "Dados inválidos.");
  return value;
}
async function throttle(req, operation, account) {
  // Vercel overwrites this header with its observed client IP. Ignore user-supplied X-Forwarded-For.
  const ip = req.headers["x-vercel-forwarded-for"]?.split(",")[0].trim() || req.socket?.remoteAddress || "unknown";
  const allowed = await rpc("rate", { ip: digest(operation + ":ip:" + ip), account: digest(operation + ":user:" + account) });
  if (!allowed) reject(429, "Muitas tentativas. Aguarde 10 minutos para tentar de novo.");
}
function launchTarget(config, app, url, user) {
  const target = new URL(config.start);
  const view = url.searchParams.get("view");
  if (app !== "central") {
    if (view) reject(403, "Sem permissão para esta área.");
    return target;
  }
  if (view && !centralViews.includes(view)) reject(400, "Aba da Central inválida.");
  if (view) target.searchParams.set("view", view);
  if (url.searchParams.get("novo") === "1") target.searchParams.set("novo", "1");
  for (const name of ["ticket", "sistema", "unidade", "categoria"]) {
    const value = url.searchParams.get(name);
    if (!value) continue;
    const valid = name === "ticket" ? uuidPattern.test(value) : /^[\p{L}\p{N} ._-]{1,80}$/u.test(value);
    if (!valid) reject(400, "Filtro da Central inválido.");
    target.searchParams.set(name, value);
  }
  return target;
}

module.exports = async function hub(req, res) {
  res.setHeader("Cache-Control", "no-store, private");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  try {
    const origin = readOrigin(req.headers.host);
    const url = new URL(req.url, origin);
    const action = url.searchParams.get("action");
    if (!reads.has(action) && !writes.has(action)) reject(404, "Operação não encontrada.");
    if ((reads.has(action) ? "GET" : "POST") !== req.method) reject(405, "Método incorreto.");
    const isAppCall = action === "exchange" || action === "introspect";
    if (writes.has(action) && !isAppCall && req.headers.origin !== origin) reject(403, "Origem inválida.");
    const body = bodyFor(req);
    if (action === "access-audit" || action === "review-access-alert")
      return res.json(await accessAudit(req,body,action === "review-access-alert"));
    if (action === "metrics") return res.json(await teamMetrics(req,body));
    const configs = configuredApps();
    if (isAppCall) {
      const app = body.app;
      await checkAppAuth(req, app, configs.get(app));
      if (action === "introspect") {
        if (!opaquePattern.test(body.token || "")) reject(401, "Sessão de aplicativo inválida.");
        return res.json(await rpc("introspect", { app, tokenHash: digest(body.token) }));
      }
      if (!opaquePattern.test(body.code || "") || typeof body.verifier !== "string" || !/^[\w-]{43,128}$/.test(body.verifier)) reject(401, "Código de entrada inválido.");
      const token = opaque();
      const result = await rpc("exchange", {
        app, codeHash: digest(body.code), challenge: createHash("sha256").update(body.verifier).digest("base64url"), tokenHash: digest(token),
        ...(app === "nezva" && typeof body.previousToken === "string" && opaquePattern.test(body.previousToken)
          ? { previousTokenHash: digest(body.previousToken) } : {})
      });
      return res.json({ ...result, token });
    }
    if (action === "login" || action === "activate" || action === "reset") {
      const account = username(body.username);
      await throttle(req, action === "login" ? "login" : "credential", account);
      const password = body.password;
      if (typeof password !== "string" || password.length > 128 || !password.length) reject(400, "Confira a senha.");
      if (action === "login") {
        const encoded = await rpc("credentials", { username: account });
        if (!await verifyPassword(password, encoded)) invalidLogin();
        const value = opaque();
        const context = auditContext(req);
        const user = await rpc("login", { username: account, expectedHash: encoded, tokenHash: digest(value), audit:context.audit });
        res.setHeader("Set-Cookie", [cookie(value, 8 * 3600),context.cookie]);
        return res.json({ user: withAvailability(user, configs) });
      }
      if (password.length < 6) reject(400, "Use uma senha com pelo menos 6 caracteres.");
      await rpc("set-password", { username: account, purpose: action, codeHash: codeHash(body.code), passwordHash: await encodePassword(password) });
      res.setHeader("Set-Cookie", cookie("", 0));
      return res.json({ ok: true });
    }
    if (action === "logout") {
      try { await rpc("logout", { tokenHash: sessionHash(req) }); }
      catch (err) { if (err.status !== 401) throw err; }
      res.setHeader("Set-Cookie", cookie("", 0));
      return res.json({ ok: true });
    }
    if (action === "authorize-embed") {
      const { app, challenge, state } = body;
      if (!apps.has(app) || app === "central") reject(400, "Aplicativo desconhecido.");
      const session = sessionHash(req);
      const config = destination(app, "launch", configs);
      if (!config.embedded || config.start.origin === origin) reject(503, "O painel deste aplicativo ainda não está disponível dentro do Hub.");
      const target = await authorizationCallback({ config, app, session, challenge, state, embedded: true });
      return res.json({ callback: target.href });
    }
    if (action === "authorize" || action === "launch") {
      const app = url.searchParams.get("app");
      if (!apps.has(app)) reject(400, "Aplicativo desconhecido.");
      const challenge = url.searchParams.get("challenge");
      const state = url.searchParams.get("state");
      const embedded = action === "launch" && url.searchParams.get("embed") === "1";
      let session;
      let user;
      try {
        session = sessionHash(req);
        user = await rpc("session", { tokenHash: session });
      } catch (err) {
        if (err.status !== 401 || embedded) throw err;
        const login = new URL("/acesso/", origin);
        login.searchParams.set("next", url.pathname + url.search);
        return safeRedirect(res, login);
      }
      if (action === "launch") {
        const view = url.searchParams.get("view");
        if (!embedded && view === "integracoes" && ["avera", "nezva", "lyvra"].includes(app)) {
          if (!user.isSupport) reject(403, "Sem permissão para esta área.");
          return safeRedirect(res, new URL("/suporte/?aba=integracoes&sistema=" + app, origin));
        }
        if (!embedded && view === "acessos" && app === "nezva") {
          if (!user.isSupport) reject(403, "Sem permissão para esta área.");
          return safeRedirect(res, new URL("/suporte/?aba=gerenciar-acessos", origin));
        }
      }
      if (!user.grants.some(grant => grant.app === app)) reject(403, "Seu setor não tem acesso a este aplicativo.");
      const config = destination(app, action, configs);
      if (action === "authorize") return safeRedirect(res, await authorizationCallback({ config, app, session, challenge, state }));
      const target = launchTarget(config, app, url, user);
      if (embedded) {
        if (!config.embedded || app === "central" || config.start.origin === origin) reject(503, "O painel deste aplicativo ainda não está disponível dentro do Hub.");
        target.searchParams.set("embed", "1");
      } else if (config.embedded) {
        return safeRedirect(res, new URL("/espaco/?" + new URLSearchParams({app}), origin));
      }
      return safeRedirect(res, target);
    }
    const session = sessionHash(req);
    if (action === "company-directory") {
      return res.json({ companies: await companyDirectory(session, null, true) });
    }
    if (action === "companies") {
      return res.json({ companies: await companyAdmin(session, "list") });
    }
    if (action === "save-company") {
      const company = body.company;
      if (!company || typeof company !== "object" || Array.isArray(company) ||
          (company.id != null && (typeof company.id !== "string" || !uuidPattern.test(company.id)))) reject(400, "Confira os dados da empresa.");
      return res.json({ company: await companyAdmin(session, company.id ? "update" : "create", company) });
    }
    if (action === "central-ticket-entry") {
      if (!centralTicketViews.has(body.view)) reject(400, "Aba da Central inválida.");
      const code = opaque();
      await databaseRpc("hub_issue_central_ticket_entry", { p_session_hash: session, p_code_hash: digest(code) });
      return res.json({ code });
    }
    if (action === "session" || action === "workspace-session" || action === "central-session") {
      const context = auditContext(req, action === "central-session");
      const user = await rpc("session", { tokenHash: session, audit:context.audit });
      if (!context.exists) res.setHeader("Set-Cookie",context.cookie);
      let centralTickets = false;
      if (action !== "workspace-session" && user.grants.some(grant => grant.app === "central" || grant.app === "mentoria")) {
        const role = await databaseRpc("hub_central_ticket_role", { p_session_hash: session }).catch(() => null);
        centralTickets = ["support", "approver", "requester"].includes(role);
      }
      return res.json({ user: withAvailability(user, configs), centralTickets });
    }
    if (action === "users") {
      const users = await rpc("users", { sessionHash: session });
      return res.json({ users, directories: await directoryAvailability(configs, session) });
    }
    if (action === "sterya-access-options") {
      return res.json({ clinics: await steryaAccessCatalog(session) });
    }
    if (action === "profiles") {
      const actor = await rpc("session", { tokenHash: session });
      if (!actor?.isSupport) reject(403, "Somente o suporte pode consultar o diretório.");
      await verifyDirectoryBranch(body, session);
      return res.json({ profiles: await findProfiles(configs, body, session) });
    }
    const reference = typeof body.ticketId === "string" ? body.ticketId.trim() : "";
    const protocol = shortTicket.exec(reference);
    if (!protocol && !uuidPattern.test(reference)) reject(400, "Informe o protocolo da Central no formato CC-XXXXXXXX.");
    const ticketId = protocol ? "CC-" + protocol[1].toUpperCase() : reference;
    const data = { sessionHash: session, ticketId, username: username(body.username) };
    if (action !== "issue-code") Object.assign(data, accountFields(body), accountCompany(body));
    if (action === "create") data.grants = await newAccountGrants(data, session, body);
    if (data.grants?.some(grant => grant.app === "nezva" && grant.units.length > 20)) {
      reject(400, "Selecione até 20 unidades para o NEZVA.");
    }
    if (action === "update-access") {
      if (typeof body.enabled !== "boolean") reject(400, "Confira a situação da conta.");
      return res.json({ user: await rpc(action, { ...data, enabled: body.enabled }) });
    }
    if (body.identityConfirmed !== true) reject(400, "Confirme a identidade antes de emitir o código.");
    const purpose = action === "create" ? "activate" : body.purpose;
    if (!["activate", "reset"].includes(purpose)) reject(400, "Finalidade de código inválida.");
    const code = newCode();
    const result = await rpc(action, { ...data, identityConfirmed: true, purpose, codeHash: codeHash(code) });
    return res.json({ ...result, code });
  } catch (err) {
    const known = err instanceof HubError;
    return res.status(known ? err.status : 503).json({ error: known ? err.message : "O serviço de acesso está indisponível. Tente novamente." });
  }
};
