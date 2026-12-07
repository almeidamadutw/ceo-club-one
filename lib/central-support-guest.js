"use strict";

const { createHmac } = require("node:crypto");
const { isIP } = require("node:net");
const { databaseRpc, digest, reject, uuidPattern, usesFederatedDatabase } = require("./hub-auth");
const { ticketCompany } = require("./hub-companies");

const systems = new Set(["cc-one", "mentoria", "avera", "nezva", "lyrva", "sterya", "re-human"]);
const units = new Set(["sorocaba", "salto", "mentoria", "outra"]);
const accessCategories = new Set(["acesso", "ativacao_acesso", "desativacao_acesso", "alteracao_senha", "codigo", "troca_perfil"]);
const categories = new Set([
  ...accessCategories,
  "mudanca", "bug", "problema_tecnico", "duvida_aula", "duvida_financeira", "duvida_atividade", "outro"
]);
const whatsappWorker = "https://www.ceoclubmentoria.app.br/api/central-suporte/whatsapp";

function stringField(value) {
  return typeof value === "string" ? value.trim() : "";
}

function validateHubAccessTicket(body, company = ticketCompany(body)) {
  const category = body.categoria === "senha" ? "alteracao_senha" : body.categoria;
  if (!accessCategories.has(category)) return;
  if (body.sistema !== "cc-one") reject(400, "O acesso deve ser solicitado para o CEO Club Hub.");
  if (!company || !Object.hasOwn(body, "branchId")) reject(400, "Selecione a empresa e a abrangência do acesso.");
}

function guestRateBucket(req) {
  // Vercel overwrites this header with the IP it observes at ingress.
  const forwarded = req.headers["x-vercel-forwarded-for"];
  const ip = typeof forwarded === "string" ? forwarded.split(",", 1)[0].trim() : "";
  const secret = process.env.CENTRAL_SUPPORT_RATE_SECRET ?? process.env.SUPABASE_SECRET_KEY ??
    process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.HUB_SUPABASE_SERVICE_ROLE_KEY;
  if (process.env.VERCEL !== "1" || !isIP(ip)) {
    reject(503, "Central de suporte indisponível.");
  }
  const bucket = "central-suporte:" + ip;
  if (secret) return createHmac("sha256", secret).update(bucket).digest("hex");
  if (usesFederatedDatabase()) return digest(bucket);
  reject(503, "Central de suporte indisponível.");
}

async function createGuestTicket(req, body) {
  const system = body.sistema === "co-hub" ? "mentoria" : body.sistema;
  const unit = body.unidade;
  const company = ticketCompany(body);
  const category = body.categoria === "senha" ? "alteracao_senha" : body.categoria;
  const subject = stringField(body.assunto);
  const description = stringField(body.mensagem);
  const name = stringField(body.nome);
  const email = stringField(body.email).toLowerCase();
  const idempotency = body.idempotency;

  if (!systems.has(system) || (!company && !units.has(unit)) || !categories.has(category) || subject.length < 3 ||
      subject.length > 160 || description.length < 5 || description.length > 5000 ||
      typeof idempotency !== "string" || !uuidPattern.test(idempotency)) {
    reject(400, "Preencha o sistema, a unidade, o tipo de pedido, o assunto e a descrição.");
  }
  validateHubAccessTicket(body, company);
  if (name.length < 2 || name.length > 120 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    reject(400, "Informe seu nome e um e-mail válido para retorno.");
  }

  if (stringField(body.confirmacao)) reject(400, "Não foi possível enviar o chamado.");

  const rateBucket = guestRateBucket(req);
  let targetLogin = null;
  if (accessCategories.has(category)) {
    targetLogin = stringField(body.hub_login_alvo).toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,47}@ceoclubhub$/.test(targetLogin)) {
      reject(400, "Informe o usuário no formato nome@ceoclubhub.");
    }
  }

  const operation = company ? "hub_create_company_ticket" : "central_suporte_create";
  const id = await databaseRpc(operation, {
    p_actor_id: null,
    p_sistema: system,
    ...(company ?? { p_unidade: unit }),
    p_categoria: category,
    p_assunto: subject,
    p_mensagem: description,
    p_nome: name,
    p_email: email,
    p_rate_bucket: rateBucket,
    p_idempotencia: idempotency,
    p_login_alvo: targetLogin,
  });
  if (typeof id !== "string" || !uuidPattern.test(id)) {
    reject(503, "Não foi possível confirmar o recebimento do chamado.");
  }
  return id;
}

async function wakeGuestNotifications() {
  const secret = process.env.CENTRAL_SUPPORT_WHATSAPP_CRON_SECRET;
  if (!secret) return false;
  try {
    const response = await fetch(whatsappWorker, {
      method: "POST",
      headers: { Authorization: "Bearer " + secret },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

module.exports = { createGuestTicket, validateHubAccessTicket, wakeGuestNotifications };
