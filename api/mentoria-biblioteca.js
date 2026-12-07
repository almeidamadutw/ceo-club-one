"use strict";

const { HubError, databaseRpc, digest, opaque, readOrigin, reject } = require("../lib/hub-auth");
const { withMentoriaIdentity } = require("../lib/mentoria-session");

const upstream = "https://www.ceoclubmentoria.app.br";
const methods = {
  files: new Set(["GET", "POST", "PATCH", "PUT", "DELETE"]),
  folders: new Set(["POST", "PATCH", "DELETE"])
};
const formLimit = 25 * 1024 * 1024 + 64 * 1024;
const jsonLimit = 32768;

async function readBody(req, limit) {
  if (Number(req.headers["content-length"] || 0) > limit) reject(413, "O arquivo é grande demais.");
  if (req.body !== undefined) {
    const result = Buffer.isBuffer(req.body) ? req.body
      : Buffer.from(typeof req.body === "string" ? req.body : JSON.stringify(req.body));
    if (result.length > limit) reject(413, "O arquivo é grande demais.");
    return result;
  }
  const chunks = [];
  let bytes = 0;
  for await (const part of req) {
    const chunk = Buffer.from(part);
    bytes += chunk.length;
    if (bytes > limit) reject(413, "O arquivo é grande demais.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

module.exports = async function mentoriaBiblioteca(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  try {
    const origin = readOrigin(req.headers.host);
    if (req.headers.host !== new URL(origin).host ||
        (req.method !== "GET" && req.headers.origin !== origin)) reject(403, "Origem inválida.");
    const input = new URL(req.url, origin);
    const resource = input.searchParams.get("resource");
    if (!Object.hasOwn(methods, resource)) reject(400, "Recurso da Biblioteca inválido.");
    if (!methods[resource].has(req.method)) reject(405, "Método incorreto.");
    const path = resource === "files" ? "/api/biblioteca" : "/api/biblioteca/pastas";
    const target = new URL(path, upstream);
    if (req.method === "GET") target.searchParams.set("mentoradoId", "todos");
    const headers = { "X-Hub-Biblioteca": opaque() };
    let body;
    if (req.method !== "GET") {
      const contentType = req.headers["content-type"] || "";
      const form = resource === "files" && ["POST", "PATCH"].includes(req.method);
      const type = contentType.split(";", 1)[0].trim().toLowerCase();
      if (type !== (form ? "multipart/form-data" : "application/json")) reject(415, "Formato de envio inválido.");
      body = await readBody(req, form ? formLimit : jsonLimit);
      headers["Content-Type"] = contentType;
      headers.Origin = target.origin;
    }
    const args = {
      p_token_hash: digest(headers["X-Hub-Biblioteca"]),
      p_resource: resource,
      p_verb: req.method,
    };
    await withMentoriaIdentity(req,
      session => databaseRpc("hub_issue_biblioteca_request", { ...args, p_session_hash: session }),
      token => databaseRpc("hub_issue_mentoria_biblioteca_request", { ...args, p_session_hash: token })
    );
    const response = await fetch(target, {
      method: req.method, headers, body, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(50000),
    });
    if (response.status >= 500) reject(502, "A Mentoria não confirmou a operação da Biblioteca.");
    const result = await response.json().catch(() => null);
    if (!result || typeof result !== "object" || Array.isArray(result)) reject(502, "A Mentoria não confirmou a operação da Biblioteca.");
    if (!response.ok && (typeof result.error !== "string" || result.error.length > 500)) {
      reject(response.status, "A Mentoria recusou a operação da Biblioteca.");
    }
    return res.status(response.status).json(response.ok ? result : {error: result.error});
  } catch (error) {
    const known = error instanceof HubError;
    return res.status(known ? error.status : 503).json({
      error: known ? error.message : "Não foi possível confirmar a operação da Biblioteca. Atualize a lista antes de repetir."
    });
  }
};
