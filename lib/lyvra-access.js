"use strict";

const { randomUUID } = require("node:crypto");
const { databaseRpc, reject, uuidPattern } = require("./hub-auth");

const units = new Set(["sorocaba", "salto"]);
const roles = new Set(["membro", "gestora", "ceo"]);
const areas = new Set(["financeiro", "reminders", "collections", "invoices"]);

function normalizeLyvraLogin(value) {
  if (typeof value !== "string") return "";
  const username = value.trim().toLowerCase().replace(/@lyvrafinanceiro$/, "");
  return /^[a-z0-9][a-z0-9._-]{2,39}$/.test(username) ? username : "";
}

async function claimLyvraAccount(action, input, actor) {
  const { ticketId, identityConfirmed, recoveryUnit } = input;
  const username = normalizeLyvraLogin(input.username);
  const invite = action === "account-invite";
  if (!uuidPattern.test(ticketId || "") || identityConfirmed !== true ||
      !username || username === "suporte" || !units.has(recoveryUnit)) {
    reject(400, "Confira o chamado aprovado, a identidade e a unidade de recuperação.");
  }
  const selected = invite ? input.units : [recoveryUnit];
  if (!Array.isArray(selected) || !selected.length || selected.length > units.size ||
      new Set(selected).size !== selected.length || !selected.includes(recoveryUnit) ||
      selected.some(unit => !units.has(unit) || !actor.units.includes(unit))) {
    reject(400, "Confira as unidades do acesso.");
  }
  const fullName = typeof input.fullName === "string" ? input.fullName.trim() : "";
  if (invite && (!roles.has(input.role) || fullName.length < 2 || fullName.length > 120 ||
      (input.role === "membro" && input.area != null && !areas.has(input.area)))) {
    reject(400, "Confira o nome e a função no Financeiro.");
  }

  const id = randomUUID();
  const approvedUnits = await databaseRpc("hub_claim_lyvra_legacy_account", {
    p_id: id, p_ticket_id: ticketId, p_actor_id: actor.subject, p_action: invite ? "account.create" : "account.code",
    p_username: username + "@lyvrafinanceiro", p_units: selected,
  });
  const finish = status => databaseRpc("central_support_admin_finish", { p_id: id, p_actor_id: actor.subject, p_status: status });
  if (!Array.isArray(approvedUnits) || approvedUnits.some(unit => !units.has(unit) || !actor.units.includes(unit)) ||
      selected.some(unit => !approvedUnits.includes(unit))) {
    await finish("rejected");
    reject(503, "A Central não confirmou as unidades da autorização.");
  }
  return {
    input: {
      username, recoveryUnit, approvedUnits,
      ...(invite ? { fullName, role: input.role, area: input.role === "membro" ? "financeiro" : "management", units: selected } : {}),
    },
    finish,
  };
}

module.exports = { claimLyvraAccount, normalizeLyvraLogin };
