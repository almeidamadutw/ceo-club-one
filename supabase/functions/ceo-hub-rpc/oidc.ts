import {
  createRemoteJWKSet,
  customFetch,
  decodeJwt,
  jwtVerify,
  type JWTVerifyGetKey,
} from "npm:jose@6.1.3";

const owner = "cczone";
const ownerId = "team_VmkAxaV7wnh3QQRCAv0lmQ8m";
const project = "cc-one-hub";
const environment = "production";
const issuerOrigin = "https://oidc.vercel.com";
const issuerUrls = [issuerOrigin + "/" + owner, issuerOrigin];
const audience = "https://vercel.com/" + owner;
const subject = `owner:${owner}:project:${project}:environment:${environment}`;

function vercelKeys(issuer: string) {
  return createRemoteJWKSet(new URL(issuer + "/.well-known/jwks"), {
    timeoutDuration: 3500,
    [customFetch]: (url, options) => fetch(url, { ...options, redirect: "error" }),
  });
}

export function createVercelVerifier(
  keys: ReadonlyMap<string, JWTVerifyGetKey> = new Map(issuerUrls.map(issuer => [issuer, vercelKeys(issuer)])),
) {
  return async (token: string) => {
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) || token.length > 8192) return false;
    try {
      // The unverified issuer can only select one of the two pinned key sets.
      const { iss } = decodeJwt(token);
      if (!iss || !issuerUrls.includes(iss)) return false;
      const keySet = keys.get(iss);
      if (!keySet) return false;
      const { payload } = await jwtVerify(token, keySet, {
        algorithms: ["RS256"],
        typ: "JWT",
        issuer: iss,
        audience,
        subject,
        requiredClaims: ["iat", "nbf", "exp", "owner", "owner_id", "project", "project_id", "environment"],
        maxTokenAge: "2h",
        clockTolerance: 5,
      });
      return payload.aud === audience && payload.owner === owner && payload.owner_id === ownerId &&
        payload.project === project && payload.environment === environment &&
        typeof payload.project_id === "string" && /^prj_[a-zA-Z0-9]{10,64}$/.test(payload.project_id);
    } catch {
      return false;
    }
  };
}
