"use strict";

const { databaseRpc, reject, sessionHash, uuidPattern } = require("./hub-auth");

function identifier(value, label) {
  if (typeof value !== "string" || !uuidPattern.test(value)) reject(400, "Confira " + label + ".");
  return value.toLowerCase();
}

function accountCompany(body) {
  if (body.companyId === undefined && body.branchIds === undefined) return {};
  const companyId = identifier(body.companyId, "a empresa selecionada");
  if (!Array.isArray(body.branchIds) || !body.branchIds.length || body.branchIds.length > 50) {
    reject(400, "Selecione as unidades do acesso.");
  }
  const branchIds = [...new Set(body.branchIds.map(id => identifier(id, "as unidades selecionadas")))].sort();
  return { companyId, branchIds };
}

function ticketCompany(body) {
  const selectedBranch = body.branchId !== null && body.branchId !== undefined && body.branchId !== "todas" && body.branchId !== "";
  if (body.companyId == null || body.companyId === "") {
    if (selectedBranch) reject(400, "Selecione a empresa da unidade.");
    return null;
  }
  return {
    p_company_id: identifier(body.companyId, "a empresa selecionada"),
    p_branch_id: selectedBranch ? identifier(body.branchId, "a unidade selecionada") : null,
  };
}

function optionalSession(req) {
  try { return sessionHash(req); }
  catch (error) { if (error.status === 401) return null; throw error; }
}

async function companyDirectory(session, companyId = null, includeNative = false) {
  const requested = companyId === null ? null : identifier(companyId, "a empresa selecionada");
  const args = { p_session_hash: session, p_company_id: requested };
  let companies;
  try { companies = await databaseRpc("hub_company_directory", args); }
  catch (error) {
    if (!session || error.status !== 401) throw error;
    companies = await databaseRpc("hub_company_directory", { ...args, p_session_hash: null });
  }
  if (!Array.isArray(companies)) reject(503, "Não foi possível consultar as empresas.");
  return companies.map(({ id, name, units, appTenants }) => ({
    id, name, ...(includeNative && appTenants ? { appTenants } : {}),
    units: units.map(({ id, name, legacyUnit, appUnits }) => ({
      id, name, legacyUnit: legacyUnit ?? null, ...(includeNative && appUnits ? { appUnits } : {}),
    })),
  }));
}

// Older forms could submit the sector and branch without any app grant.
// Derive only the initial operator grant. Edits and revocations are explicit.
async function newAccountGrants(account, session, skipNezva) {
  const { companyId, branchIds, grants, sector, sectors } = account;
  const explicit = grants.find(grant => grant.app === "nezva");
  const legacyAvera = grants.some(grant => grant.app === "avera" && grant.subject);
  const needsExisting = "Vincule o perfil existente do NEZVA correspondente ao AVERA ou desmarque o NEZVA.";
  if (legacyAvera && explicit?.provision) reject(400, needsExisting);
  if (!companyId || skipNezva === true || !(sectors || [sector]).includes("Administrativo / Clínico")
      || explicit) return grants;
  const companies = await companyDirectory(session, companyId, true);
  const company = companies.find(item => item.id === companyId);
  const units = new Set();
  for (const id of branchIds) {
    const branch = company?.units.find(item => item.id === id);
    if (!branch) reject(400, "Confira a empresa e as unidades do cadastro.");
    const unit = ["salto", "sorocaba"].includes(branch.legacyUnit)
      ? "casal-odonto-" + branch.legacyUnit : branch.appUnits?.nezva?.[0];
    if (unit) units.add(unit);
  }
  if (!units.size) return grants;
  if (legacyAvera) reject(400, needsExisting);
  return [...grants, { app: "nezva", role: "operator", units: [...units].sort(), provision: {kind:"new"} }];
}

function companyAdmin(session, action, input = {}) {
  return databaseRpc("hub_company_admin", { p_session_hash: session, p_action: action, p_input: input });
}

async function verifyDirectoryBranch(body, session) {
  if (body.app === "central" || body.app === "mentoria") return;
  const companyId = identifier(body.companyId, "a empresa da busca");
  const branchId = identifier(body.branchId, "a unidade da busca");
  const companies = await companyDirectory(session, companyId);
  const branch = companies.find(company => company.id === companyId)?.units.find(unit => unit.id === branchId);
  if (!branch || branch.legacyUnit !== body.unit || !["salto", "sorocaba"].includes(branch.legacyUnit)) {
    reject(403, "A busca neste aplicativo exige uma unidade conectada.");
  }
}

module.exports = { accountCompany, companyAdmin, companyDirectory, newAccountGrants, optionalSession, ticketCompany, verifyDirectoryBranch };
