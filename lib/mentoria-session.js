"use strict";

const { HubError, databaseRpc, digest, opaque, opaquePattern, reject, rpc, sessionHash, uuidPattern } = require("./hub-auth");

const nativeCookie = "__Host-hub-mentoria";
const stateCookie = "__Host-hub-mentoria-state";
const validRoles = new Set(["support", "approver", "requester"]);
const allowedOrigins = new Set([
  "https://cc-one-hub.vercel.app",
  "https://cc-one-hub-git-work-ceo-hub-access-20261203-cczone.vercel.app"
]);

function cookieValue(req, name) {
  return (req.headers.cookie || "").split(/;\s*/).find(part => part.startsWith(name + "="))?.slice(name.length + 1);
}

function cookieHeader(name, value, age) {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
}

function supportPath(value, origin) {
  if (typeof value !== "string" || value.length > 1500) return "/suporte/";
  try {
    const url = new URL(value, origin);
    if (url.origin === origin && url.pathname === "/suporte/" && !url.username && !url.password) return url.pathname + url.search;
  } catch {}
  return "/suporte/";
}

function mentoriaChallenge(res, next) {
  const verifier = opaque();
  res.setHeader("Set-Cookie", cookieHeader(stateCookie, verifier + "." + Buffer.from(next).toString("base64url"), 600));
  return digest(verifier);
}

async function legacyIdentity(req) {
  const local = cookieValue(req, nativeCookie);
  if (!opaquePattern.test(local || "")) reject(401, "Entre com sua conta da Mentoria para continuar.");
  const tokenHash = digest(local);
  const actor = await databaseRpc("hub_resolve_mentoria_requester_session", { p_token_hash: tokenHash });
  if (!uuidPattern.test(actor?.userId || "") || !validRoles.has(actor?.role)) {
    reject(401, "A sessão da Mentoria expirou. Entre novamente.");
  }
  return { local, tokenHash, subject: actor.userId, role: actor.role, canOperateMentoria: actor.canOperateMentoria === true };
}

async function mentoriaEntry(req, res, url) {
  if (!allowedOrigins.has(url.origin)) reject(403, "A entrada da Mentoria está disponível no endereço oficial do Hub.");
  const mode = url.searchParams.get("mentoria");
  if (req.method === "GET" && mode === "entry") {
    const next = supportPath(url.searchParams.get("next"), url.origin);
    const target = new URL("https://www.ceoclubmentoria.app.br/login/central");
    target.searchParams.set("hub", url.origin);
    target.searchParams.set("challenge", mentoriaChallenge(res, next));
    res.setHeader("Location", target.href);
    return res.status(303).end();
  }
  if (req.method === "POST" && mode === "embed-entry") {
    const user = await rpc("session", { tokenHash: sessionHash(req) });
    if (!user.grants.some(grant => grant.app === "mentoria" && grant.role === "suporte")) {
      reject(403, "Seu perfil da Mentoria não tem acesso à operação de suporte.");
    }
    return res.json({ challenge: mentoriaChallenge(res, "/suporte/?aba=chamados&sistema=mentoria") });
  }
  if (req.method === "POST" && mode === "logout") {
    const local = cookieValue(req, nativeCookie);
    if (opaquePattern.test(local || "")) {
      await databaseRpc("hub_revoke_mentoria_requester_session", { p_token_hash: digest(local) });
    }
    res.setHeader("Set-Cookie", cookieHeader(nativeCookie, "", 0));
    return res.json({ ok: true });
  }
  if (req.method !== "POST" || mode !== "exchange") reject(405, "Método incorreto.");
  if (Number(req.headers["content-length"] || 0) > 256) reject(400, "Entrada da Central inválida.");

  let body;
  try { body = typeof req.body === "string" ? JSON.parse(req.body) : req.body; } catch {}
  const code = body?.code;
  const [verifier, encoded, extra] = (cookieValue(req, stateCookie) || "").split(".");
  if (typeof code !== "string" || !opaquePattern.test(code) || !opaquePattern.test(verifier || "") ||
      typeof encoded !== "string" || encoded.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(encoded) || extra !== undefined) {
    reject(401, "A entrada pela Mentoria expirou. Entre novamente.");
  }
  const local = opaque();
  await databaseRpc("hub_exchange_mentoria_requester_entry", {
    p_code_hash: digest(code), p_state_hash: digest(verifier), p_token_hash: digest(local)
  });
  res.setHeader("Set-Cookie", [cookieHeader(stateCookie, "", 0), cookieHeader(nativeCookie, local, 1800)]);
  const next = supportPath(Buffer.from(encoded, "base64url").toString("utf8"), url.origin);
  return res.json({ next });
}

async function withMentoriaIdentity(req, useHub, useNative) {
  if (!opaquePattern.test(cookieValue(req, nativeCookie) || "")) return useHub(sessionHash(req));
  let session;
  let user;
  try {
    session = sessionHash(req);
    user = await rpc("session", { tokenHash: session });
  } catch (error) {
    if (!(error instanceof HubError) || error.status !== 401) throw error;
  }
  if (user?.isSupport === true) return useHub(session);
  const actor = await legacyIdentity(req);
  if (!actor.canOperateMentoria) reject(403, "Seu perfil não tem acesso à operação de suporte da Mentoria.");
  return useNative(actor.tokenHash);
}

module.exports = { legacyIdentity, mentoriaEntry, withMentoriaIdentity };
