"use strict";
const {isIP} = require("node:net");
const {opaque, opaquePattern, digest, sessionHash, uuidPattern, reject, databaseRpc} = require("./hub-auth");

const browserKey = "__Host-hub-browser=";
function clientName(header) {
  const ua = String(header || "").slice(0, 600);
  const browser = /Edg(?:e|A|iOS)?\//.test(ua) ? "Edge" :
    /OPR\/|Opera\//.test(ua) ? "Opera" : /Firefox\/|FxiOS\//.test(ua) ? "Firefox" :
    /SamsungBrowser\//.test(ua) ? "Samsung Internet" : /Chrome\/|CriOS\//.test(ua) ? "Chrome" :
    /Safari\//.test(ua) ? "Safari" : "Outro navegador";
  const platform = /Android/.test(ua) ? "Android" : /iPad|iPhone|iPod/.test(ua) ? "iOS" :
    /Windows/.test(ua) ? "Windows" : /Macintosh/.test(ua) ? "macOS" : /CrOS/.test(ua) ? "ChromeOS" :
    /Linux/.test(ua) ? "Linux" : "";
  return [browser,platform].filter(Boolean).join(" · ");
}

function auditContext(req, inCentral = false) {
  const value = req.headers.cookie?.split(/;\s*/).find(pair=>pair.startsWith(browserKey))?.slice(browserKey.length);
  const exists = opaquePattern.test(value || "");
  const id = exists ? value : opaque();
  // The browser cookie carries no privileges, does not contain a user identifier
  // and deliberately survives sign-out. Only its domain-separated digest goes to SQL.
  const cookie = browserKey + id + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000";
  const address = String(req.headers["x-vercel-forwarded-for"] || "").split(",")[0].trim();
  const audit = {deviceHash:digest("hub/browser/v1/" + id),browser:clientName(req.headers["user-agent"]),
    ip:isIP(address) && !address.includes("%") ? address : null};
  if (inCentral) audit.area = "central";
  return {audit,cookie,exists};
}

function accessAudit(req,body,review) {
  const fields = Object.keys(body);
  if (review ? fields.length !== 1 || typeof body.id !== "string" || !uuidPattern.test(body.id) : fields.length !== 0)
    reject(400,"Pedido de auditoria inválido.");
  // The RPC rechecks the live Hub AND Central grants before every read and review.
  return databaseRpc("hub_access_audit",{p_session_hash:sessionHash(req),p_review_id:review ? body.id : null});
}

module.exports = {auditContext,accessAudit};
