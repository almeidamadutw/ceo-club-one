"use strict";

const owner = "cczone";
const ownerId = "team_VmkAxaV7wnh3QQRCAv0lmQ8m";
const issuerOrigin = "https://oidc.vercel.com";
const issuers = [issuerOrigin + "/" + owner, issuerOrigin];
const audience = "https://vercel.com/" + owner;
const environment = "production";
const avera = { project: "avera-crc", projectId: "prj_0oOqqpXt1O0NzcQYXdVhmhcvlNxu" };

const oidcApps = new Map([
  ["avera", {
    ...avera,
    startUrl: "https://averacrc.com.br/auth/hub/avera/start",
    callbackUrl: "https://averacrc.com.br/auth/hub/avera/callback"
  }],
  ["nezva", {
    ...avera,
    startUrl: "https://averacrc.com.br/auth/hub/nezva/start",
    callbackUrl: "https://averacrc.com.br/auth/hub/nezva/callback"
  }],
  ["lyvra", {
    project: "lyvra-financeiro",
    startUrl: "https://lyvrafinanceiro.com.br/hub/entrar",
    callbackUrl: "https://lyvrafinanceiro.com.br/hub/callback"
  }],
  ["sterya", {
    project: "sterya",
    startUrl: "https://sterya.vercel.app/hub/start",
    callbackUrl: "https://sterya.vercel.app/hub/callback"
  }],
  ["re-human", {
    project: "re-human",
    startUrl: "https://re-human-liard.vercel.app/api/hub/start",
    callbackUrl: "https://re-human-liard.vercel.app/api/hub/callback"
  }],
  ["mentoria", {
    project: "co-hub",
    projectId: "prj_LBho8ecDA4C1vOcZYTccKzUXp6oy",
    startUrl: "https://www.ceoclubmentoria.app.br/api/hub/entrada",
    callbackUrl: "https://www.ceoclubmentoria.app.br/api/hub/retorno"
  }]
]);

// Expose each app in the Hub after verifying its deployed callback and native session.
const enabledLaunchApps = new Set(["avera", "nezva", "lyvra", "sterya", "re-human", "mentoria"]);
const embeddedLaunchApps = new Set(["avera", "nezva", "lyvra", "sterya", "re-human", "mentoria"]);

function addProductionOidcApps(destinations) {
  for (const [app, { startUrl, callbackUrl }] of oidcApps) {
    const existing = destinations.get(app);
    if (existing && (existing.start.href !== startUrl || existing.callback.href !== callbackUrl)) continue;
    destinations.set(app, {
      ...existing, start: new URL(startUrl), callback: new URL(callbackUrl), oidc: true,
      ready: existing?.ready || enabledLaunchApps.has(app),
      embedded: existing?.embedded || embeddedLaunchApps.has(app)
    });
  }
}

function createAppOidcVerifier(keys) {
  return async (token, app) => {
    const config = oidcApps.get(app);
    if (!config || typeof token !== "string" || token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return false;
    try {
      const { createRemoteJWKSet, customFetch, decodeJwt, jwtVerify } = await import("jose");
      const { iss } = decodeJwt(token);
      if (!issuers.includes(iss)) return false;
      keys ??= new Map(issuers.map(issuer => [issuer, createRemoteJWKSet(new URL(issuer + "/.well-known/jwks"), {
        timeoutDuration: 3500,
        [customFetch]: (url, options) => fetch(url, { ...options, redirect: "error" })
      })]));
      const keySet = keys.get(iss);
      if (!keySet) return false;
      const { project, projectId } = config;
      const { payload } = await jwtVerify(token, keySet, {
        algorithms: ["RS256"],
        typ: "JWT",
        issuer: iss,
        audience,
        subject: `owner:${owner}:project:${project}:environment:${environment}`,
        requiredClaims: ["iat", "nbf", "exp", "owner", "owner_id", "project", "project_id", "environment"],
        maxTokenAge: "1h",
        clockTolerance: 5
      });
      return payload.aud === audience && payload.owner === owner && payload.owner_id === ownerId &&
        payload.project === project && payload.environment === environment &&
        typeof payload.project_id === "string" && /^prj_[a-zA-Z0-9]{10,64}$/.test(payload.project_id) &&
        (projectId === undefined || payload.project_id === projectId);
    } catch {
      return false;
    }
  };
}

const verifyAppOidc = createAppOidcVerifier();

module.exports = { addProductionOidcApps, createAppOidcVerifier, verifyAppOidc };
