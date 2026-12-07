"use strict";

const { HubError, readOrigin, reject } = require("../lib/hub-auth");
const { normalizeLyvraLogin } = require("../lib/lyvra-access");

const endpoint = "https://mzungwfjrhauyirmjvxi.supabase.co/functions/v1/access-auth";
const publishableKey = "sb_publishable_1gGk2olbCOJWm2zvZACoAw_7i3iOYZK";
const unavailable = "O LYVRA não confirmou a operação. Tente novamente em instantes.";

module.exports = async function lyvraCredential(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  try {
    const origin = readOrigin(req.headers.host);
    if (req.method !== "POST") reject(405, "Método incorreto.");
    if (req.headers.host !== new URL(origin).host || req.headers.origin !== origin) reject(403, "Origem inválida.");
    if ((req.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase() !== "application/json") {
      reject(415, "Envie os dados em JSON.");
    }
    let body;
    try { body = typeof req.body === "string" ? JSON.parse(req.body) : req.body; } catch {}
    if (!body || typeof body !== "object" || Array.isArray(body) || JSON.stringify(body).length > 1200 ||
        Object.keys(body).some(key => !["username", "code", "password", "type"].includes(key))) {
      reject(400, "Confira os dados do acesso.");
    }
    const username = normalizeLyvraLogin(body.username);
    const { code, password, type } = body;
    if (!username || typeof code !== "string" || !/^\d{8}$/.test(code) ||
        typeof password !== "string" || password.length < 8 || password.length > 128 ||
        !["invite", "recovery"].includes(type)) {
      reject(400, "Confira o usuário, o código de oito dígitos e a senha.");
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: publishableKey },
      body: JSON.stringify({ action: "verify", username, code, password, type }),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.ok !== true) {
      const message = typeof result?.message === "string" && result.message.length <= 300
        ? result.message : unavailable;
      reject([400, 429, 503].includes(response.status) ? response.status : 502, message);
    }
    return res.status(200).json({ ok: true });
  } catch (error) {
    const known = error instanceof HubError;
    return res.status(known ? error.status : 503).json({ error: known ? error.message : unavailable });
  }
};
