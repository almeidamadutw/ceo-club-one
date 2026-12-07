"use strict";

const { createHmac } = require("node:crypto");
const { isIP } = require("node:net");
const { databaseRpc, digest, reject, uuidPattern, usesFederatedDatabase } = require("./hub-auth");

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
  const category = body.categoria === "senha" ? "alteracao_senha" : body.categoria;
  const subject = stringField(body.assunto);
  const description = stringField(body.mensagem);
  const name = stringField(body.nome);
  const email = stringField(body.email).toLowerCase();
  const idempotency = body.idempotency;

  if (!systems.has(system) || !units.has(unit) || !categories.has(category) || subject.length < 3 ||
      subject.length > 160 || description.length < 5 || description.length > 5000 ||
      typeof idempotency !== "string" || !uuidPattern.test(idempotency)) {
    reject(400, "Preencha o sistema, a unidade, o tipo de pedido, o assunto e a descrição.");
  }
  if (name.length < 2 || name.length > 120 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    reject(400, "Informe seu nome e um e-mail válido para retorno.");
  }

  let targetLogin = null;
  if (system === "mentoria" && accessCategories.has(category)) {
    const login = stringField(body.login_alvo).toLowerCase();
    if (!/^[a-z0-9._+%-]{1,64}@ceoclubmentoria$/.test(login)) {
      reject(400, "Informe o login da Mentoria no formato nome@ceoclubmentoria.");
    }
    if (unit !== "mentoria") reject(400, "Selecione a unidade Mentoria.");
    targetLogin = login + ".com.br";
  }
  if ((system === "lyrva" || system === "sterya") && accessCategories.has(category)) {
    const login = stringField(body.login_alvo).toLowerCase();
    if (system === "sterya") {
      targetLogin = login.replace(/@ceoclubcpe$/, "@cpe.ceoclub");
      if (!/^[a-z0-9][a-z0-9._-]{2,39}@cpe[.]ceoclub$/.test(targetLogin) || !["salto", "sorocaba"].includes(unit)) {
        reject(400, "Informe o usuário do STERYA e selecione Salto ou Sorocaba.");
      }
    } else {
      if (!/^[a-z0-9][a-z0-9._-]{2,39}@lyvrafinanceiro$/.test(login) || !["salto", "sorocaba", "outra"].includes(unit)) {
        reject(400, "Informe o usuário do LYVRA e selecione as unidades do acesso.");
      }
      targetLogin = login;
    }
  }
  if (stringField(body.confirmacao)) reject(400, "Não foi possível enviar o chamado.");

  const rateBucket = guestRateBucket(req);
  const hubAccess = system === "cc-one" && accessCategories.has(category);
  if (hubAccess) {
    targetLogin = stringField(body.hub_login_alvo).toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,47}@ceoclubhub$/.test(targetLogin)) {
      reject(400, "Informe o usuário no formato nome@ceoclubhub.");
    }
    if (unit === "outra") reject(400, "Selecione a unidade do acesso ou todas as unidades do Hub.");
  }

  const id = await databaseRpc(hubAccess ? "hub_create_access_ticket" : "central_suporte_create", {
    p_actor_id: null,
    p_sistema: system,
    p_unidade: unit,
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

module.exports = { createGuestTicket, wakeGuestNotifications };
