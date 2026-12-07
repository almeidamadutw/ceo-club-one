"use strict";

const { HubError, databaseRpc, digest, opaquePattern, readOrigin, reject, uuidPattern } = require("../lib/hub-auth");

const endpoint = "https://uurlfnpuorqunlbvybau.supabase.co/functions/v1/hub-support-operations";
const specialties = new Set(["ortodontia", "estetica", "clinica", "cirurgia", "implantodontia", "protese", "ppfAnterior", "dtm", "endodontia"]);
const unavailable = "Não foi possível confirmar a solicitação ao NEZVA. Tente novamente.";

module.exports = async function nezvaDentistRequest(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  try {
    const origin = readOrigin(req.headers.host);
    if (req.method !== "POST") reject(405, "Método incorreto.");
    if (req.headers.host !== new URL(origin).host || req.headers.origin !== origin) reject(403, "Origem inválida.");
    if ((req.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase() !== "application/json") {
      reject(415, "Envie os dados em JSON.");
    }
    let body;
    try { body = typeof req.body === "string" ? JSON.parse(req.body) : req.body; } catch {}
    if (!body || typeof body !== "object" || Array.isArray(body) || JSON.stringify(body).length > 4096) {
      reject(400, "Confira os dados da solicitação.");
    }
    const { handoff, unit, name, specialty, evaluator, note } = body;
    if (typeof handoff !== "string" || !opaquePattern.test(handoff)) reject(403, "Abra a solicitação pelo Planejamento do NEZVA.");
    if ((unit !== "salto" && unit !== "sorocaba") || typeof name !== "string" ||
        name.trim().length < 3 || name.trim().length > 120 || (specialty !== null && !specialties.has(specialty)) ||
        typeof evaluator !== "boolean" || typeof note !== "string" || note.length > 1000) {
      reject(400, "Confira nome, especialidade e observação.");
    }

    const config = await databaseRpc("hub_nezva_dentist_target", {});
    if (config?.url !== endpoint || typeof config.secret !== "string" || !/^[\w-]{32,256}$/.test(config.secret)) reject(503, unavailable);
    const result = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: "Bearer " + config.secret, "Content-Type": "application/json" },
      body: JSON.stringify({
        system: "avera-support", action: "request-professional",
        input: { handoffHash: digest(handoff), unit, name: name.trim(), specialty, evaluator, note: note.trim() },
      }),
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000),
    });
    const data = await result.json().catch(() => null);
    if ([400, 403, 409].includes(result.status) && typeof data?.error === "string" && data.error.length <= 200) {
      reject(result.status, data.error);
    }
    if (!result.ok || !uuidPattern.test(data?.id || "")) reject(502, unavailable);
    return res.status(200).json({ ok: true });
  } catch (error) {
    const known = error instanceof HubError;
    return res.status(known ? error.status : 503).json({ error: known ? error.message : unavailable });
  }
};
