"use strict";

const { reject, uuidPattern } = require("./hub-auth");

const supported = new Set(["avera", "nezva", "lyvra", "sterya", "re-human"]);
const clinics = new Set(["salto", "sorocaba"]);

async function findProfiles(configs, body) {
  const { app, unit } = body;
  const search = typeof body.search === "string" ? body.search.trim() : "";
  if (!supported.has(app) || !clinics.has(unit) || search.length < 2 || search.length > 80 || /[\x00-\x1f\x7f]/u.test(search)) {
    reject(400, "Selecione o aplicativo, a unidade e informe pelo menos duas letras do nome.");
  }
  const config = configs.get(app);
  if (!config) reject(503, "O diretório deste aplicativo ainda precisa ser conectado.");
  const nativeUnit = app === "avera" || app === "nezva" ? "casal-odonto-" + unit : unit;
  let response;
  try {
    response = await fetch(new URL("/api/hub/profile-directory", config.start.origin), {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + config.secret },
      body: JSON.stringify({ app, unit: nativeUnit, search })
    });
  } catch { reject(503, "Não foi possível consultar o diretório do aplicativo."); }
  if (!response.ok) reject(503, "O diretório do aplicativo está indisponível.");
  const result = await response.json().catch(() => null);
  if (!Array.isArray(result?.profiles) || result.profiles.length > 35) reject(502, "O aplicativo devolveu uma lista inválida.");
  return result.profiles.map(profile => {
    if (!uuidPattern.test(profile?.subject || "") || typeof profile.name !== "string" || !profile.name.trim() || profile.name.length > 200 ||
      typeof profile.role !== "string" || profile.role.length > 64 || !Array.isArray(profile.units) ||
      profile.units.length > 100 || profile.units.some(item => typeof item !== "string" || !item || item.length > 100)) {
      reject(502, "Não foi possível validar o perfil informado pelo aplicativo.");
    }
    return { subject: profile.subject, name: profile.name, role: profile.role, units: profile.units };
  });
}

module.exports = { findProfiles };
