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

// The browser suggests permissions. Derive missing creation defaults again
// from the authorized directory, never from a client-supplied branch alias.
// An update can revoke privileges, so it must not refill omitted apps.
async function newAccountGrants(account, session, {skipNezva, skippedApps = []} = {}) {
  const { companyId, branchIds, grants, sector, sectors } = account;
  if (!Array.isArray(skippedApps) || skippedApps.some(app => typeof app !== "string")) {
    reject(400, "Confira os aplicativos desmarcados.");
  }
  const skip = new Set(skippedApps);
  if (skipNezva === true) skip.add("nezva");
  const result = new Map(grants.map(grant => [grant.app,grant]));
  if (companyId && (sectors || [sector]).includes("Mentoria") && result.get("mentoria")?.provision) {
    reject(400, "Vincule o perfil existente da Mentoria.");
  }
  if (companyId) {
    const { sectorDefaults } = await import("../dist/assets/hub-sector-defaults.mjs");
    const companies = await companyDirectory(session, companyId, true);
    const company = companies.find(item => item.id === companyId);
    const branches = branchIds.map(id => company?.units.find(item => item.id === id));
    if (branches.some(branch => !branch)) reject(400, "Confira a empresa e as unidades do cadastro.");
    for (const grant of sectorDefaults(sectors || [sector], company, branches)) {
      if (skip.has(grant.app) || result.has(grant.app)) continue;
      if (grant.app === "avera" && grant.units.length !== 1) reject(400, "Selecione a unidade da equipe no AVERA.");
      if (!grant.provision) reject(400, "Vincule o perfil existente da Mentoria.");
      result.set(grant.app,grant);
    }
  }
  const avera = result.get("avera"), nezva = result.get("nezva");
  // Preserve the established legacy link when a pre-company account
  // explicitly reuses its NEZVA identity in AVERA.
  if (avera && nezva && avera.subject !== nezva.subject && (companyId || avera.subject)) {
    reject(400, "Vincule os perfis correspondentes do NEZVA e do AVERA ou desmarque um dos aplicativos.");
  }
  return [...result.values()];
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
