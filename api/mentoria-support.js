"use strict";

const { HubError, databaseRpc, readOrigin, reject } = require("../lib/hub-auth");
const { withMentoriaIdentity } = require("../lib/mentoria-session");

const actions = new Set(["logs", "finance", "finance-adjust"]);

module.exports = async function mentoriaSupport(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  try {
    const origin = readOrigin(req.headers.host);
    if (req.method !== "POST") reject(405, "Método incorreto.");
    if (req.headers.host !== new URL(origin).host || req.headers.origin !== origin) reject(403, "Origem inválida.");
    const contentType = (req.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase();
    if (contentType !== "application/json") reject(415, "Envie dados JSON.");
    let request;
    try { request = typeof req.body === "string" ? JSON.parse(req.body) : req.body; } catch {}
    if (!actions.has(request?.action) || !request.input || typeof request.input !== "object" ||
        Array.isArray(request.input) || JSON.stringify(request).length > 4000) reject(400, "Operação da Mentoria inválida.");

    const args = { p_action: request.action, p_input: request.input };
    const result = await withMentoriaIdentity(req,
      session => databaseRpc("hub_mentoria_support", { ...args, p_session_hash: session }),
      token => databaseRpc("hub_mentoria_legacy_support", { ...args, p_token_hash: token })
    );
    return res.json(result);
  } catch (error) {
    const known = error instanceof HubError;
    return res.status(known ? error.status : 503).json({
      error: known ? error.message : "Não foi possível confirmar a operação da Mentoria. Atualize a tela."
    });
  }
};
