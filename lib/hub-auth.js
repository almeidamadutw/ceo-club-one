"use strict";

const { createHash, randomBytes, scrypt, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");
const { getVercelOidcTokenSync } = require("@vercel/oidc");
const { addProductionOidcApps, verifyAppOidc } = require("./hub-app-oidc");

const derive = promisify(scrypt);
const apps = new Set(["avera", "nezva", "lyvra", "sterya", "re-human", "mentoria", "central"]);
const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const opaquePattern = /^[\w-]{43}$/;
const digest = value => createHash("sha256").update(value).digest("hex");
const opaque = () => randomBytes(32).toString("base64url");

class HubError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const reject = (status, message) => { throw new HubError(status, message); };

function username(value) {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!/^[a-z0-9][a-z0-9._-]{0,47}@ceoclubhub$/.test(normalized)) reject(400, "Informe o usuário com @ceoclubhub.");
  return normalized;
}

function label(value, name, max = 120) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) reject(400, "Confira o campo " + name + ".");
  return value.trim();
}

const newRoles = {
  avera: ["member", "leader", "support"], nezva: ["operator", "admin"], lyvra: ["membro", "gestora", "ceo", "suporte"],
  sterya: ["equipe", "gestor", "suporte", "laboratorio"], "re-human": ["rh", "colaborador"],
  mentoria: ["mentor", "mentorado", "financeiro"], central: ["requester"]
};

function newNativeGrant(grant, role, units) {
  const details = grant.provision;
  if (grant.subject !== undefined || details?.kind !== "new" || !newRoles[grant.app].includes(role)) {
    reject(400, "Confira o perfil selecionado para o novo cadastro.");
  }
  if (!units.length || (grant.app === "re-human" && units.some(unit => !["salto", "sorocaba"].includes(unit))) ||
      (grant.app === "re-human" && role === "colaborador" && units.length !== 1) ||
      (grant.app === "avera" && role === "member" && units.length !== 1) ||
      (grant.app === "mentoria" && !units.includes("mentoria"))) {
    reject(400, "Confira as unidades permitidas para o novo perfil.");
  }
  const provision = { kind: "new" };
  if (grant.app === "lyvra" && role === "membro") {
    const area = details.area ?? "financeiro";
    if (!["financeiro", "invoices", "collections", "reminders"].includes(area)) reject(400, "Confira a função do Financeiro.");
    provision.area = area;
  }
  if (grant.app === "sterya") {
    if (typeof details.tenantId !== "string" || !uuidPattern.test(details.tenantId)) reject(400, "Informe a clínica deste perfil CPE.");
    provision.tenantId = details.tenantId.toLowerCase();
    if (role === "laboratorio") {
      if (typeof details.laboratoryId !== "string" || !uuidPattern.test(details.laboratoryId)) reject(400, "Informe o laboratório vinculado.");
      provision.laboratoryId = details.laboratoryId.toLowerCase();
    }
  }
  if (Object.keys(details).some(key => !Object.hasOwn(provision, key))) reject(400, "Dados de cadastro incompatíveis com o aplicativo.");
  return provision;
}

const sectorNames = new Set(["RH", "Financeiro", "CRC / Comercial", "Administrativo / Clínico",
  "Esterilização / Protético", "Mentoria", "Direção", "Suporte"]);

function accountFields(body) {
  const sector = label(body.sector, "setor", 80);
  if (!sectorNames.has(sector)) reject(400, "Selecione um setor principal válido.");
  const sectors = body.sectors;
  if (sectors !== undefined && (!Array.isArray(sectors) || sectors.length > sectorNames.size ||
      !sectors.includes(sector) || sectors.some(name => !sectorNames.has(name)) ||
      new Set(sectors).size !== sectors.length)) reject(400, "Confira os setores selecionados e inclua o setor principal.");
  if (!Array.isArray(body.grants) || body.grants.length > apps.size) reject(400, "Confira os acessos por aplicativo.");
  const seen = new Set();
  const grants = body.grants.map(g => {
    if (!g || !apps.has(g.app) || seen.has(g.app) || !Array.isArray(g.units) || g.units.length > 100) {
      reject(400, "Confira o vínculo de cada aplicativo e suas unidades.");
    }
    seen.add(g.app);
    const role = label(g.role, "perfil", 64);
    const units = [...new Set(g.units.map(unit => label(unit, "unidade", 100)))].sort();
    const grant = { app: g.app, role, units };
    if (Object.hasOwn(g, "trainingTips")) {
      if (g.app !== "nezva" || typeof g.trainingTips !== "boolean") {
        reject(400, "Confira a opção de dicas de treinamento do NEZVA.");
      }
      grant.trainingTips = g.trainingTips;
    }
    if (g.provision != null) return { ...grant, provision: newNativeGrant(g, role, units) };
    if (typeof g.subject !== "string" || !uuidPattern.test(g.subject)) reject(400, "Informe o UUID do perfil existente.");
    return { ...grant, subject: g.subject.toLowerCase() };
  }).sort((a, b) => a.app.localeCompare(b.app));
  return { displayName: label(body.displayName, "nome"), sector, ...(sectors === undefined ? {} : { sectors }), grants };
}

const passwordOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const dummyHash = "s1$" + "00".repeat(16) + "$" + "00".repeat(32);
async function encodePassword(password, salt = randomBytes(16).toString("hex")) {
  const hash = await derive(password, Buffer.from(salt, "hex"), 32, passwordOptions);
  return "s1$" + salt + "$" + hash.toString("hex");
}
async function verifyPassword(password, encoded) {
  const valid = typeof encoded === "string" && /^s1\$[a-f0-9]{32}\$[a-f0-9]{64}$/.test(encoded);
  const expected = valid ? encoded : dummyHash;
  const computed = await encodePassword(password, expected.split("$")[1]);
  return timingSafeEqual(Buffer.from(computed), Buffer.from(expected)) && valid;
}
function newCode() {
  return randomBytes(12).toString("hex").toUpperCase().match(/.{4}/g).join("-");
}
function codeHash(value) {
  const code = typeof value === "string" ? value.trim().replaceAll("-", "").toUpperCase() : "";
  if (!/^[0-9A-F]{24}$/.test(code)) reject(400, "Confira o código informado pelo suporte.");
  return digest(code);
}
const centralRef = "lfufcgsfblslppduiwed";
const centralOrigin = "https://" + centralRef + ".supabase.co";
const productionHost = "cc-one-hub.vercel.app";
const integrationPreview = "work/ceo-hub-access-20261203";

function vercelHubEnvironment() {
  if (process.env.VERCEL !== "1") return null;
  const project = process.env.VERCEL_PROJECT_NAME;
  if (project ? project !== "cc-one-hub" : process.env.VERCEL_PROJECT_PRODUCTION_URL !== productionHost) return null;
  if (process.env.VERCEL_ENV === "production") return "production";
  if (process.env.VERCEL_ENV === "preview" && process.env.VERCEL_GIT_COMMIT_REF === integrationPreview) return "preview";
  return null;
}

function readOrigin(requestHost) {
  if (!process.env.HUB_ORIGIN) {
    const deployment = vercelHubEnvironment();
    if (deployment === "production") return "https://" + productionHost;
    const trustedHosts = [process.env.VERCEL_BRANCH_URL, process.env.VERCEL_URL];
    if (deployment === "preview" && typeof requestHost === "string" && /^[a-z0-9-]+\.vercel\.app$/.test(requestHost) &&
        requestHost !== productionHost && trustedHosts.includes(requestHost)) return "https://" + requestHost;
  }
  try {
    const origin = new URL(process.env.HUB_ORIGIN);
    if (origin.protocol === "https:" && origin.href === origin.origin + "/") return origin.origin;
  } catch {}
  reject(503, "A entrada do Hub ainda não está configurada.");
}
function configuredApps() {
  try {
    const values = JSON.parse(process.env.HUB_APPS || "{}");
    if (!values || Array.isArray(values) || typeof values !== "object") throw new Error();
    const destinations = new Map();
    const secrets = new Set();
    for (const [key, item] of Object.entries(values)) {
      if (!apps.has(key) || typeof item?.secret !== "string" || item.secret.length < 32 || secrets.has(item.secret)) throw new Error();
      const start = new URL(item.startUrl);
      const callback = new URL(item.callbackUrl);
      if (start.protocol !== "https:" || start.origin !== callback.origin || start.username || start.password ||
          callback.username || callback.password || start.hash || callback.hash || callback.search) throw new Error();
      secrets.add(item.secret);
      destinations.set(key, { start, callback, secret: item.secret, ready: true, embedded: key !== "central" && item.embedded === true });
    }
    if (vercelHubEnvironment() === "production") addProductionOidcApps(destinations);
    return destinations;
  } catch {
    reject(503, "A configuração de acesso dos aplicativos precisa ser revisada.");
  }
}
async function checkAppAuth(req, app, config) {
  const authorization = req.headers.authorization;
  if (!config || typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
    reject(401, "Aplicativo não autenticado.");
  }
  const token = authorization.slice(7);
  if (config.secret && timingSafeEqual(Buffer.from(digest(token)), Buffer.from(digest(config.secret)))) return;
  if (config.oidc && await verifyAppOidc(token, app)) return;
  reject(401, "Aplicativo não autenticado.");
}
function sessionHash(req) {
  const cookie = (req.headers.cookie || "").split(/;\s*/).find(x => x.startsWith("__Host-hub="));
  const token = cookie?.slice("__Host-hub=".length);
  if (!opaquePattern.test(token || "")) reject(401, "Entre na sua conta para continuar.");
  return digest(token);
}
function cookie(value, age) {
  return "__Host-hub=" + value + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + age;
}
function databaseConnection() {
  const url = process.env.HUB_SUPABASE_URL;
  const key = process.env.HUB_SUPABASE_SERVICE_ROLE_KEY;
  const unavailable = () => reject(503, "A conexão com o banco de acessos do Hub precisa ser configurada.");
  if (url !== undefined || key !== undefined) {
    let endpoint;
    try { endpoint = new URL(url); } catch { return unavailable(); }
    if (endpoint.protocol !== "https:" || !key) return unavailable();
    return { endpoint, key };
  }
  const vercelEnvironment = vercelHubEnvironment();
  if (!vercelEnvironment) return unavailable();
  const linkedUrl = process.env.SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  const legacy = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret && !legacy && vercelEnvironment === "production" &&
      (linkedUrl === undefined || [centralOrigin, centralOrigin + "/"].includes(linkedUrl))) {
    return { endpoint: new URL("/functions/v1/ceo-hub-rpc", centralOrigin), federated: true };
  }
  if (![centralOrigin, centralOrigin + "/"].includes(linkedUrl)) return unavailable();
  if (secret) {
    if (!/^sb_secret_[A-Za-z0-9_-]+$/.test(secret)) return unavailable();
    return { endpoint: centralOrigin, key: secret };
  }
  try {
    const parts = (legacy || "").split(".");
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    // The API gateway verifies the signature; here we guard against mixing integration projects or roles.
    if (parts.length === 3 && claims.ref === centralRef && claims.role === "service_role") return { endpoint: centralOrigin, key: legacy };
  } catch {}
  return unavailable();
}

async function databaseRpc(functionName, args) {
  const { endpoint, key, federated } = databaseConnection();
  let response;
  try {
    const url = federated ? endpoint : new URL("/rest/v1/rpc/" + functionName, endpoint);
    const headers = { "Content-Type": "application/json" };
    if (federated) {
      headers.Authorization = "Bearer " + getVercelOidcTokenSync();
    } else {
      headers.apikey = key;
      if (!key.startsWith("sb_secret_")) headers.Authorization = "Bearer " + key;
    }
    response = await fetch(url, {
      method: "POST", headers, body: JSON.stringify(federated ? { functionName, args } : args),
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(federated ? 15000 : 8000)
    });
  } catch { reject(503, "O serviço de acesso está indisponível. Tente novamente."); }
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    if (/^PT(400|401|403|404|409|429)$/.test(result.code)) reject(Number(result.code.slice(2)), result.message);
    if (result.code === "23505") reject(409, "Esse usuário ou vínculo de aplicativo já está em uso.");
    reject(503, "Não foi possível concluir a operação no banco do Hub.");
  }
  return response.status === 204 ? null : response.json();
}

function rpc(action, args) {
  return databaseRpc("hub_auth_operation", { operation: action, input: args });
}

function usesFederatedDatabase() {
  return databaseConnection().federated === true;
}

module.exports = { apps, accountFields, label, username, uuidPattern, opaquePattern, opaque, digest, HubError, reject,
  encodePassword, verifyPassword, newCode, codeHash, readOrigin, configuredApps, checkAppAuth, sessionHash, cookie, databaseRpc, rpc, usesFederatedDatabase };
