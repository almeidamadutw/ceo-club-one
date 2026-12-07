"use strict";

const { databaseRpc, reject, uuidPattern } = require("./hub-auth");

const nativeProjects = {
  avera: "uurlfnpuorqunlbvybau", nezva: "uurlfnpuorqunlbvybau",
  lyvra: "mzungwfjrhauyirmjvxi", sterya: "kxhawonmgcsqkdthakci", "re-human": "hjypnipgjrghniiuooln"
};
const centralApps = new Set(["central", "mentoria"]);
const clinics = new Set(["salto", "sorocaba"]);

function connector(session, app) {
  return databaseRpc("hub_legacy_directory_config", { p_session_hash: session, p_app: app });
}

async function directoryAvailability(configs, session) {
  const enabled = await connector(session, null).catch(() => []);
  return Object.fromEntries([...Object.keys(nativeProjects), ...centralApps].map(app => [app,
    (Array.isArray(enabled) && enabled.includes(app)) || (!centralApps.has(app) && configs.has(app))
  ]));
}

function directoryHeaders(apiKey, project) {
  if (typeof apiKey === "string" && /^sb_publishable_[A-Za-z0-9_-]+$/.test(apiKey)) return { apikey: apiKey };
  try {
    const parts = apiKey.split(".");
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (parts.length === 3 && claims.ref === project && claims.role === "anon") {
      return { apikey: apiKey, Authorization: "Bearer " + apiKey };
    }
  } catch { /* A key for another project or role cannot be sent. */ }
  reject(503, "A conexão de leitura do aplicativo precisa ser revisada.");
}

async function directoryRequest(url, headers, payload) {
  let response;
  try {
    response = await fetch(url, {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(payload)
    });
  } catch { reject(503, "Não foi possível consultar os perfis deste aplicativo."); }
  if (!response.ok) reject(503, "A busca de perfis deste aplicativo está indisponível.");
  return response.json().catch(() => null);
}

async function findProfiles(configs, body, session) {
  const { app, unit } = body;
  const search = typeof body.search === "string" ? body.search.trim() : "";
  const central = centralApps.has(app);
  if (!(central ? unit === "mentoria" : Object.hasOwn(nativeProjects, app) && clinics.has(unit))
      || search.length < 2 || search.length > 80 || /[\x00-\x1f\x7f]/u.test(search)) {
    reject(400, "Selecione o aplicativo, a unidade e informe pelo menos duas letras do nome.");
  }
  let profiles;
  if (central) {
    profiles = await databaseRpc("hub_find_central_legacy_profiles", { p_session_hash: session, p_app: app, p_unit: unit, p_search: search });
  } else {
    const nativeUnit = app === "avera" || app === "nezva" ? "casal-odonto-" + unit : unit;
    const config = configs.get(app);
    const readOnly = await connector(session, app).catch(error => {
      if (config && error.status === 503) return null;
      throw error;
    });
    if (readOnly) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(readOnly.token || "")) reject(503, "A conexão de leitura do aplicativo precisa ser revisada.");
      const project = nativeProjects[app];
      profiles = await directoryRequest("https://" + project + ".supabase.co/rest/v1/rpc/hub_search_legacy_profiles",
        directoryHeaders(readOnly.apiKey, project), { p_app: app, p_unit: nativeUnit, p_search: search, p_token: readOnly.token });
    } else {
      if (!config) reject(503, "A busca por nome deste aplicativo ainda precisa ser conectada.");
      profiles = (await directoryRequest(new URL("/api/hub/profile-directory", config.start.origin),
        { Authorization: "Bearer " + config.secret }, { app, unit: nativeUnit, search }))?.profiles;
    }
  }
  if (!Array.isArray(profiles) || profiles.length > 35) reject(502, "O aplicativo devolveu uma lista inválida.");
  return profiles.map(profile => {
    if (!uuidPattern.test(profile?.subject || "") || typeof profile.name !== "string" || !profile.name.trim() || profile.name.length > 200 ||
      typeof profile.role !== "string" || profile.role.length > 64 || !Array.isArray(profile.units) ||
      profile.units.length > 100 || profile.units.some(item => typeof item !== "string" || !item || item.length > 100)) {
      reject(502, "Não foi possível validar o perfil informado pelo aplicativo.");
    }
    return { subject: profile.subject, name: profile.name, role: profile.role, units: profile.units };
  });
}

async function verifyExistingRhIdentity(session, username, grants) {
  const grant = grants.find(item => item.app === "re-human" && item.role === "rh" && !item.provision);
  if (!grant || !grant.units.length) return null;
  const connection = await connector(session, "re-human");
  if (!/^[A-Za-z0-9_-]{43}$/.test(connection?.token || "")) return null;
  const project = nativeProjects["re-human"];
  const proof = await directoryRequest("https://" + project + ".supabase.co/rest/v1/rpc/hub_verify_rh_identity",
    directoryHeaders(connection.apiKey, project), { p_subject: grant.subject, p_hub_username: username, p_token: connection.token });
  if (proof?.subject !== grant.subject || !Array.isArray(proof.units) ||
      proof.units.some(unit => !["salto", "sorocaba"].includes(unit))) return null;
  const units = [...new Set(proof.units)].sort();
  if (units.length !== grant.units.length || units.some((unit, index) => unit !== grant.units[index])) return null;
  return { username, subject: grant.subject, units };
}

async function steryaAccessCatalog(session) {
  // The connector checks the live Central support profile before releasing its read credential.
  const connection = await connector(session, "sterya");
  if (!/^[A-Za-z0-9_-]{43}$/.test(connection?.token || "")) reject(503, "O catálogo do STERYA ainda precisa ser conectado.");
  const project = nativeProjects.sterya;
  const result = await directoryRequest("https://" + project + ".supabase.co/rest/v1/rpc/hub_sterya_access_catalog",
    directoryHeaders(connection.apiKey, project), { p_token: connection.token });
  const validOption = option => uuidPattern.test(option?.id || "") &&
    typeof option.name === "string" && Boolean(option.name.trim()) && option.name.length <= 200;
  if (!Array.isArray(result) || result.length > 50 || result.some(clinic => !validOption(clinic) ||
      !Array.isArray(clinic.units) || !clinic.units.length || clinic.units.length > 100 || clinic.units.some(unit => !validOption(unit)) ||
      !Array.isArray(clinic.labs) || clinic.labs.length > 250 || clinic.labs.some(lab => !validOption(lab)))) {
    reject(502, "O STERYA devolveu um catálogo inválido.");
  }
  return result.map(clinic => ({
    id: clinic.id,
    name: clinic.name,
    units: clinic.units.map(({ id, name }) => ({ id, name })),
    labs: clinic.labs.map(({ id, name }) => ({ id, name }))
  }));
}

module.exports = { directoryAvailability, findProfiles, steryaAccessCatalog, verifyExistingRhIdentity };
