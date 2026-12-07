"use strict";

const { randomUUID } = require("node:crypto");
const { HubError, databaseRpc, readOrigin, reject, rpc, sessionHash, uuidPattern } = require("../lib/hub-auth");

const endpoint = "https://kxhawonmgcsqkdthakci.supabase.co/functions/v1/cpe-hub-support";
const units = new Set(["salto", "sorocaba"]);
const readActions = new Set(["accounts.list", "integrations.list"]);
const accountActions = new Set(["account.create", "account.update", "account.code"]);
const roles = new Set(["suporte", "gestor", "equipe", "laboratorio"]);
const actionResponses = {
  "account.create": "Código de ativação válido por 24 horas.",
  "account.update": "Acesso do CPE atualizado.",
  "account.code": "Código de recuperação válido por 15 minutos.",
  "integration.update": "Conexão validada e configuração salva para a unidade.",
  "integration.check": "Conexão e unidade confirmadas no Clinicorp."
};

function isObject(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function nativeLogin(value) {
  const username = typeof value === "string" ? value.trim().toLowerCase().replace(/@(?:cpe\.ceoclub|ceoclubcpe)$/, "") : "";
  if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username)) reject(400, "Confira o usuário do STERYA.");
  return username + "@cpe.ceoclub";
}

function readOperation(req) {
  if ((req.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    reject(415, "Envie dados JSON.");
  }
  let body;
  try { body = typeof req.body === "string" ? JSON.parse(req.body) : req.body; } catch {}
  if (!isObject(body) || JSON.stringify(body).length > 12000 || !units.has(body.unit) ||
      (!readActions.has(body.action) && !Object.hasOwn(actionResponses, body.action))) {
    reject(400, "Confira a unidade e a operação do STERYA.");
  }
  if (readActions.has(body.action)) return { action: body.action, unit: body.unit, data: {} };
  if (!uuidPattern.test(body.ticketId || "") || !isObject(body.data)) {
    reject(400, "Informe o identificador do chamado aprovado em execução.");
  }

  const { action, unit, ticketId } = body;
  const input = body.data;
  if (action === "integration.check") return { action, unit, ticketId, data: { id: "clinicorp" } };
  if (action === "integration.update") {
    if (!isObject(input.values)) reject(400, "Confira a configuração da unidade.");
    const values = {};
    for (const [key, max] of [["username", 250], ["token", 3000], ["subscriberId", 250], ["businessId", 32]]) {
      const value = input.values[key] ?? "";
      if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) {
        reject(400, "Confira a configuração da unidade.");
      }
      values[key] = value.trim();
    }
    return { action, unit, ticketId, data: { id: "clinicorp", values } };
  }

  if (action !== "account.create" && !uuidPattern.test(input.id || "")) reject(400, "Selecione um usuário.");
  if (action === "account.code") {
    if (input.identityConfirmed !== true) reject(400, "Confirme a identidade para emitir o código de recuperação.");
    return { action, unit, ticketId, data: { id: input.id, kind: "reset", identityConfirmed: true } };
  }
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const laboratory = input.fields?.laboratory_id;
  if (name.length < 2 || name.length > 100 || !roles.has(input.role) ||
      !["active", "inactive"].includes(input.status) || (input.role === "laboratorio" && !uuidPattern.test(laboratory || ""))) {
    reject(400, "Confira o nome, o perfil e a situação do usuário.");
  }
  const data = { name, role: input.role, status: input.status,
    fields: input.role === "laboratorio" ? { laboratory_id: laboratory } : {} };
  if (action === "account.create") {
    if (input.status !== "active") reject(400, "Selecione Ativo para emitir o código de primeiro acesso.");
    data.email = nativeLogin(input.email);
  } else {
    data.id = input.id;
  }
  return { action, unit, ticketId, data };
}

async function callCpe(secret, operation, subject, operationId) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
    body: JSON.stringify({ system: "sterya", ...operation, actorId: subject, operationId }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(16000)
  });
  return { response, result: await response.json().catch(() => null) };
}

function readCpeResult(action, result) {
  if (result?.ok !== true) reject(502, "O STERYA não confirmou a consulta.");
  if (action === "accounts.list") {
    if (!Array.isArray(result.accounts) || !Array.isArray(result.roles)) reject(502, "O STERYA retornou dados inválidos.");
    return {
      accounts: result.accounts.filter(row => row && uuidPattern.test(row.id || "") && roles.has(row.role))
        .map(({ id, name, email, role, status, fields }) => ({ id, name, email, role, status, laboratory: fields?.laboratory_id })),
      roles: result.roles.filter(row => row && roles.has(row.value)).map(({ value, label }) => ({ value, label })),
      laboratories: (result.accountFields?.find(row => row?.key === "laboratory_id")?.options || [])
        .filter(row => row && uuidPattern.test(row.value || "")).map(({ value, label }) => ({ value, label }))
    };
  }
  const clinicorp = result.integrations?.find(row => row?.id === "clinicorp");
  if (!clinicorp || !Array.isArray(clinicorp.fields)) reject(502, "O STERYA retornou dados inválidos.");
  return {
    configured: clinicorp.status === "configured",
    credentials: Object.fromEntries(["username", "token", "subscriberId"].map(key =>
      [key, clinicorp.fields.some(field => field?.key === key && field.configured === true)])),
    businessId: String(clinicorp.fields.find(field => field?.key === "businessId")?.value ?? "").match(/^\d{1,32}$/)?.[0] || ""
  };
}

function reportedRejection(status) {
  switch (status) {
    case 400: return "Confira os dados do STERYA.";
    case 403: return "O usuário está indisponível neste escopo.";
    case 409: return "O usuário está cadastrado ou a operação já foi executada.";
    case 422: return "O Clinicorp recusou a credencial ou não encontrou a unidade configurada.";
    default: return null;
  }
}

module.exports = async function steryaSupport(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  try {
    const origin = readOrigin(req.headers.host);
    if (req.method !== "POST") reject(405, "Método incorreto.");
    if (req.headers.host !== new URL(origin).host || req.headers.origin !== origin) reject(403, "Origem inválida.");
    const operation = readOperation(req);
    const session = sessionHash(req);
    const user = await rpc("session", { tokenHash: session });
    const central = user?.grants?.find(grant => grant.app === "central" && grant.role === "support");
    if (user?.isSupport !== true || !uuidPattern.test(central?.subject || "") ||
        !Array.isArray(central.units) || !central.units.includes(operation.unit)) {
      reject(403, "O suporte da Central precisa ter acesso à unidade selecionada.");
    }
    const config = await databaseRpc("hub_integration_config", { p_session_hash: session, p_system: "sterya" });
    if (config?.url !== endpoint || typeof config.secret !== "string" || !/^[\w-]{32,256}$/.test(config.secret)) {
      reject(503, "A conexão do STERYA com a Central precisa ser revisada.");
    }

    const subject = central.subject;
    const operationId = randomUUID();
    if (readActions.has(operation.action)) {
      const { response, result } = await callCpe(config.secret, operation, subject, operationId);
      if (!response.ok) reject(502, "Não foi possível consultar o STERYA.");
      return res.json(readCpeResult(operation.action, result));
    }

    let resource = "clinicorp";
    if (accountActions.has(operation.action)) {
      if (operation.action !== "account.create") {
        const lookup = { action: "accounts.list", unit: operation.unit, data: {} };
        const { response, result } = await callCpe(config.secret, lookup, subject, randomUUID());
        if (!response.ok) reject(502, "Não foi possível confirmar o usuário do STERYA.");
        const target = readCpeResult("accounts.list", result).accounts.find(row => row.id === operation.data.id);
        if (!target) reject(404, "Usuário do STERYA não encontrado.");
        operation.data.email = nativeLogin(target.email);
      }
      resource = operation.data.email;
    }

    await databaseRpc("hub_sterya_support_claim", {
      p_id: operationId, p_ticket_id: operation.ticketId, p_actor_id: subject,
      p_unit: operation.unit, p_action: operation.action, p_resource: resource
    });
    let state = "uncertain";
    let reply;
    try {
      reply = await callCpe(config.secret, operation, subject, operationId);
      const codeNeeded = ["account.create", "account.code"].includes(operation.action);
      if (reply.response.ok && reply.result?.ok === true &&
          (!codeNeeded || /^[A-F0-9]{4}(?:-[A-F0-9]{4}){7}$/.test(reply.result.data?.code || ""))) {
        state = "succeeded";
      } else if (reportedRejection(reply.response.status)) {
        state = "rejected";
      }
    } catch {}
    const finished = await databaseRpc("central_support_admin_finish", {
      p_id: operationId, p_actor_id: subject, p_status: state
    });
    if (finished !== true || state === "uncertain") {
      reject(503, "O STERYA não confirmou a execução. Consulte o histórico do chamado antes de repetir.");
    }
    if (state === "rejected") reject(reply.response.status, reportedRejection(reply.response.status));
    const code = ["account.create", "account.code"].includes(operation.action) ? reply.result.data.code : undefined;
    return res.json({ message: actionResponses[operation.action], ...(code ? { code } : {}) });
  } catch (error) {
    const known = error instanceof HubError;
    return res.status(known ? error.status : 503).json({
      error: known ? error.message : "Não foi possível confirmar a operação do STERYA. Confira o histórico antes de repetir."
    });
  }
};
