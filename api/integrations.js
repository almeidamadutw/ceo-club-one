"use strict";

const { HubError, databaseRpc, readOrigin, reject, rpc, sessionHash, uuidPattern } = require("../lib/hub-auth");
const { claimLyvraAccount } = require("../lib/lyvra-access");

const systems = new Set(["avera", "nezva", "lyvra", "sterya", "re-human", "mentoria", "central", "avera-support"]);
const supportUnits = ["salto", "sorocaba", "mentoria", "outra"];

async function integrationTarget(system, session) {
  let config;
  try {
    const entries = JSON.parse(process.env.HUB_INTEGRATIONS || "{}");
    config = entries[system] || (system === "nezva" ? entries.avera : null);
  } catch {
    reject(503, "A conexão do sistema com a Central precisa ser revisada.");
  }
  config ??= await databaseRpc("hub_integration_config", { p_session_hash: session, p_system: system });
  try {
    if (config) {
      const url = new URL(config.url);
      if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search ||
          typeof config.secret !== "string" || !/^[\w-]{32,256}$/.test(config.secret)) throw new Error();
      return { url, secret: config.secret };
    }
  } catch {
    reject(503, "A conexão do sistema com a Central precisa ser revisada.");
  }
  reject(503, "Conexão com a Central pendente para este sistema.");
}

function readOperation(req) {
  if ((req.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    reject(415, "Envie os dados da integração em JSON.");
  }
  let body;
  try { body = typeof req.body === "string" ? JSON.parse(req.body) : req.body; } catch {}
  if (!body || typeof body !== "object" || Array.isArray(body) || JSON.stringify(body).length > 24000 ||
      !systems.has(body.system) || typeof body.action !== "string" || !/^[a-z][\da-z-]{0,63}$/.test(body.action) ||
      !body.input || typeof body.input !== "object" || Array.isArray(body.input)) {
    reject(400, "Confira o sistema e a ação selecionados.");
  }
  return { system: body.system, action: body.action, input: body.input };
}

async function supportActor(session, system) {
  const user = await rpc("session", { tokenHash: session });
  const central = user?.grants?.find(grant => grant.app === "central" && grant.role === "support");
  if (user?.isSupport !== true || !uuidPattern.test(user.id || "") || !uuidPattern.test(central?.subject || "") ||
      !Array.isArray(central.units) || !supportUnits.every(unit => central.units.includes(unit))) {
    reject(403, "Somente o suporte da Central pode administrar as integrações.");
  }
  const actor = { id: user.id, subject: central.subject, units: supportUnits };
  if (system === "avera-support") {
    const local = user.grants.find(grant => grant.app === "avera" && grant.role === "support");
    if (local && uuidPattern.test(local.subject || "") && Array.isArray(local.units)) {
      actor.grant = { subject: local.subject, units: local.units };
    }
  }
  return actor;
}

module.exports = async function integrations(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  try {
    const origin = readOrigin(req.headers.host);
    if (req.method !== "POST") reject(405, "Método incorreto.");
    if (req.headers.host !== new URL(origin).host || req.headers.origin !== origin) reject(403, "Origem inválida.");

    const operation = readOperation(req);
    const session = sessionHash(req);
    const actor = await supportActor(session, operation.system);
    const { url, secret } = await integrationTarget(operation.system, session);
    const lyvraWrite = operation.system === "lyvra" && ["account-invite", "account-recover"].includes(operation.action);
    const claim = lyvraWrite ? await claimLyvraAccount(operation.action, operation.input, actor) : null;
    let response;
    let result;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
        body: JSON.stringify({ ...operation, ...(claim ? { input: claim.input } : {}), actor }),
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(55000)
      });
      result = await response.json().catch(() => null);
    } catch (error) {
      if (claim) await claim.finish("uncertain").catch(() => {});
      throw error;
    }

    const validResult = result && typeof result === "object" && !Array.isArray(result);
    if (claim) {
      const status = response.ok && validResult && typeof result.message === "string" ? "succeeded"
        : response.status >= 400 && response.status < 500 ? "rejected" : "uncertain";
      const finalized = await claim.finish(status).catch(() => false);
      if (!finalized || status === "uncertain") {
        reject(502, "O sistema não confirmou a operação. Consulte o chamado antes de repetir.");
      }
    }

    if (response.status === 401) reject(503, "A conexão do sistema com a Central precisa ser revisada.");
    if (response.status === 404) reject(503, "Esta operação ainda não está disponível pelo sistema.");
    if (response.status >= 500) reject(502, "O sistema não confirmou a operação. Consulte o status antes de tentar novamente.");
    if (!validResult) {
      reject(502, "O sistema retornou uma resposta inválida.");
    }
    if (!response.ok && (typeof result.error !== "string" || result.error.length > 500)) {
      reject(response.status, "O sistema recusou a operação.");
    }
    return res.status(response.status).json(response.ok ? result : { error: result.error });
  } catch (error) {
    const known = error instanceof HubError;
    return res.status(known ? error.status : 503).json({
      error: known ? error.message : "O sistema não confirmou a operação. Consulte o status antes de tentar novamente."
    });
  }
};
