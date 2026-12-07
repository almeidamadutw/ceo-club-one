"use strict";

const { createHmac, timingSafeEqual } = require("node:crypto");
const { HubError, databaseRpc, digest, opaque, opaquePattern, readOrigin, reject, sessionHash, uuidPattern } = require("../lib/hub-auth");
const { createGuestTicket, validateHubAccessTicket, wakeGuestNotifications } = require("../lib/central-support-guest");
const { legacyIdentity, mentoriaEntry } = require("../lib/mentoria-session");
const { companyDirectory, optionalSession } = require("../lib/hub-companies");

const upstream = new URL("https://www.ceoclubmentoria.app.br/api/central-suporte");
const cookieName = "__Host-hub-ticket";
const jsonLimit = 32 * 1024;
const proofLimit = 3 * 1024 * 1024 + 16 * 1024;

function signature(parent, local, subject) {
  return createHmac("sha256", parent).update(`hub-central:${local}:${subject}`).digest("hex");
}

function savedTicket(req, parent) {
  const value = (req.headers.cookie || "").split(/;\s*/).find(part => part.startsWith(cookieName + "="));
  const [local, subject, tag, extra] = (value?.slice(cookieName.length + 1) || "").split(".");
  if (extra !== undefined || !opaquePattern.test(local) || !uuidPattern.test(subject || "") || !/^[a-f0-9]{64}$/.test(tag || "")) return null;
  if (!timingSafeEqual(Buffer.from(tag, "hex"), Buffer.from(signature(parent, local, subject), "hex"))) return null;
  return { local, subject };
}

async function issueTicket(res, parent) {
  const codeHash = digest(opaque());
  const local = opaque();
  await databaseRpc("hub_issue_central_ticket_entry", { p_session_hash: parent, p_code_hash: codeHash });
  const actor = await databaseRpc("hub_exchange_central_ticket_entry", { p_code_hash: codeHash, p_local_hash: digest(local) });
  const subject = actor?.userId;
  if (!uuidPattern.test(subject || "") || !["support", "approver", "requester"].includes(actor?.role)) reject(403, "Seu perfil não tem acesso à fila.");
  const value = [local, subject, signature(parent, local, subject)].join(".");
  res.setHeader("Set-Cookie", `${cookieName}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=1800`);
  return { local, subject };
}

async function readBody(req, limit) {
  const declared = Number(req.headers["content-length"] || 0);
  if (declared > limit) reject(413, "O envio é grande demais.");
  let body = req.body;
  if (body !== undefined) {
    if (!Buffer.isBuffer(body)) body = Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    if (body.length > limit) reject(413, "O envio é grande demais.");
    return body;
  }
  const chunks = [];
  let bytes = 0;
  for await (const part of req) {
    const chunk = Buffer.from(part);
    bytes += chunk.length;
    if (bytes > limit) reject(413, "O envio é grande demais.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function callTicketApi(url, method, contentType, body, { local, subject }) {
  const headers = { Cookie: `__Host-central-hub=${local}`, "X-Central-Subject": subject };
  if (method === "POST") {
    headers.Origin = upstream.origin;
    headers["Content-Type"] = contentType;
  }
  return fetch(url, { method, headers, body, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12000) });
}

async function sendTicketResponse(res, result) {
  const type = (result.headers.get("Content-Type") || "").split(";", 1)[0].toLowerCase();
  if (type !== "application/json" && !["image/png", "image/jpeg", "image/webp", "application/octet-stream"].includes(type)) {
    reject(502, "A Central retornou um formato inesperado.");
  }
  if (type !== "application/json") res.setHeader("Content-Disposition", "inline");
  res.setHeader("Content-Type", type);
  return res.status(result.status).end(Buffer.from(await result.arrayBuffer()));
}

module.exports = async function centralSupport(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  try {
    const origin = readOrigin(req.headers.host);
    if (req.headers.host !== new URL(origin).host) reject(403, "Origem da solicitação inválida.");
    if (req.method !== "GET" && req.method !== "POST") reject(405, "Método incorreto.");
    if (req.method === "POST" && req.headers.origin !== origin) reject(403, "Origem da solicitação inválida.");
    const local = new URL(req.url, origin);
    if (local.search.length > 4096) reject(400, "Filtro da Central inválido.");
    const contentType = req.headers["content-type"] || "";
    const media = contentType.split(";", 1)[0].trim().toLowerCase();
    if (local.searchParams.has("mentoria")) {
      if (req.method === "POST" && media !== "application/json") reject(415, "Formato de envio inválido.");
      return await mentoriaEntry(req, res, local);
    }
    if (local.searchParams.get("mode") === "mentoria-session") {
      if (req.method !== "GET") reject(405, "Método incorreto.");
      const actor = await legacyIdentity(req);
      return res.json({ role: actor.role, canOperateMentoria: actor.canOperateMentoria });
    }
    if (local.searchParams.get("mode") === "company-directory") {
      if (req.method !== "GET") reject(405, "Método incorreto.");
      const companies = await companyDirectory(optionalSession(req), local.searchParams.get("companyId"));
      return res.json({ ok: true, companies });
    }
    const guest = local.searchParams.get("guest") === "1";
    if (guest && (req.method !== "POST" || media !== "application/json")) reject(415, "Formato de envio inválido.");
    if (req.method === "POST" && !["application/json", "multipart/form-data"].includes(media)) reject(415, "Formato de envio inválido.");

    const body = req.method === "POST" ? await readBody(req, media === "multipart/form-data" ? proofLimit : jsonLimit) : undefined;
    let ticket;
    if (body && media === "application/json") {
      try { ticket = JSON.parse(body.toString("utf8")); } catch { reject(400, "Não foi possível ler a solicitação."); }
      if (!ticket || typeof ticket !== "object" || Array.isArray(ticket)) reject(400, "Solicitação inválida.");
    }
    if (guest) {
      const id = await createGuestTicket(req, ticket);
      await wakeGuestNotifications();
      return res.json({ ok: true, id });
    }
    if (ticket?.action === "create") validateHubAccessTicket(ticket);

    const target = new URL(upstream);
    target.search = local.search;
    let parent;
    let actor;
    let saved;
    try {
      parent = sessionHash(req);
      saved = savedTicket(req, parent);
      actor = saved || await issueTicket(res, parent);
    } catch (error) {
      if (!(error instanceof HubError) || ![401, 403].includes(error.status)) throw error;
      actor = await legacyIdentity(req);
    }
    let result = await callTicketApi(target, req.method, contentType, body, actor);
    // The ticket endpoint rejects invalid credentials before loading or mutating ticket data.
    if (saved && result.status === 401) {
      await result.body?.cancel();
      try {
        actor = await issueTicket(res, parent);
      } catch (error) {
        if (!(error instanceof HubError) || ![401, 403].includes(error.status)) throw error;
        actor = await legacyIdentity(req);
      }
      result = await callTicketApi(target, req.method, contentType, body, actor);
    }
    return await sendTicketResponse(res, result);
  } catch (error) {
    return res.status(error instanceof HubError ? error.status : 503)
      .json({ error: error instanceof HubError ? error.message : "A Central está indisponível. Tente novamente." });
  }
};
