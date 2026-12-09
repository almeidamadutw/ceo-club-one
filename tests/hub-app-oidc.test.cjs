"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const api = require("../api/hub");
const { configuredApps, opaque } = require("../lib/hub-auth");
const { createAppOidcVerifier } = require("../lib/hub-app-oidc");

const issuer = "https://oidc.vercel.com/cczone";
const globalIssuer = "https://oidc.vercel.com";
const audience = "https://vercel.com/cczone";
const averaProject = "avera-crc";
const averaProjectId = "prj_0oOqqpXt1O0NzcQYXdVhmhcvlNxu";

test("OIDC authenticates only app projects in the CEO Club production team", async () => {
  const { generateKeyPair, SignJWT } = await import("jose");
  const keys = await generateKeyPair("RS256");
  const foreignKeys = await generateKeyPair("RS256");
  const verify = createAppOidcVerifier(new Map([
    [issuer, async () => keys.publicKey],
    [globalIssuer, async () => keys.publicKey]
  ]));
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: issuer, aud: audience, sub: `owner:cczone:project:${averaProject}:environment:production`,
    iat: now, nbf: now, exp: now + 60, owner: "cczone", owner_id: "team_VmkAxaV7wnh3QQRCAv0lmQ8m",
    project: averaProject, project_id: averaProjectId, environment: "production"
  };
  const issue = (overrides, key = keys.privateKey) => new SignJWT({ ...claims, ...overrides })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" }).sign(key);
  const avera = await issue();
  assert.equal(await verify(avera, "avera"), true);
  assert.equal(await verify(avera, "nezva"), true);
  for (const app of ["lyvra", "sterya", "re-human", "mentoria", "central"]) {
    assert.equal(await verify(avera, app), false, app);
  }
  assert.equal(await verify(await issue({ iss: globalIssuer }), "avera"), true);
  for (const invalid of [
    { iss: "https://oidc.vercel.com.example.test/cczone" }, { aud: [audience, "https://example.com"] },
    { owner_id: "team_other" }, { owner: "other" }, { project_id: "prj_wrong123456789" },
    { project: "re-human" }, { environment: "preview" },
    { sub: `owner:cczone:project:${averaProject}:environment:preview` },
    { exp: now - 60 }, { iat: now - 7200 }, { nbf: now + 60 }
  ]) {
    assert.equal(await verify(await issue(invalid), "avera"), false, JSON.stringify(invalid));
  }
  assert.equal(await verify(await issue({}, foreignKeys.privateKey), "avera"), false);
  assert.equal(await verify("unrecognized", "avera"), false);
});

test("production credentials and an explicit grant are required to launch an app", async t => {
  const productionEnv = {
    VERCEL: "1", VERCEL_PROJECT_NAME: "cc-one-hub", VERCEL_ENV: "production",
    HUB_ORIGIN: "https://cc-one-hub.vercel.app", HUB_SUPABASE_URL: "https://db.example.test",
    HUB_SUPABASE_SERVICE_ROLE_KEY: "server-only-test", HUB_APPS: "{}"
  };
  const before = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(productionEnv)) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  });
  Object.assign(process.env, productionEnv, { VERCEL_ENV: "preview" });
  assert.equal(configuredApps().size, 0);
  process.env.VERCEL_ENV = "production";
  const installed = configuredApps();
  assert.equal(installed.get("re-human").callback.href, "https://re-human-liard.vercel.app/api/hub/callback");
  assert.equal(installed.get("re-human").ready, true);
  assert.equal(installed.get("avera").oidc, true);
  assert.equal(installed.get("avera").ready, true);

  const previousFetch = global.fetch;
  t.after(() => { global.fetch = previousFetch; });
  const nezva = { app: "nezva", role: "operator", units: ["salto"] };
  const enabled = { app: "avera", role: "member", units: ["salto"] };
  const central = { app: "central", role: "support", units: ["salto"] };
  const calls = [];
  global.fetch = async (url, options) => {
    if (url.pathname.endsWith("/hub_central_ticket_role")) {
      calls.push({ operation: "central-ticket-role" });
      return Response.json("support");
    }
    assert.equal(url.href, "https://db.example.test/rest/v1/rpc/hub_auth_operation");
    const { operation, input } = JSON.parse(options.body);
    calls.push({ operation, input });
    return Response.json(operation === "session" ? { grants: [nezva, enabled, central] } : {});
  };
  const cookie = "__Host-hub=" + opaque();
  async function request(query) {
    const result = {
      statusCode: 200, headers: {},
      setHeader(key, value) { this.headers[key] = value; },
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
      end() { return this; }
    };
    await api({ method: "GET", url: "/api/hub?" + query, headers: { cookie } }, result);
    return result;
  }
  const workspace = await request("action=workspace-session");
  assert.deepEqual(workspace.body, { user: { grants: [
    { ...nezva, ready: true, origin: installed.get("nezva").start.origin, embedded: true, embedStartUrl: installed.get("nezva").start.href + "?embed=1" },
    { ...enabled, ready: true, origin: installed.get("avera").start.origin, embedded: true, embedStartUrl: installed.get("avera").start.href + "?embed=1" },
    { ...central, ready: false, origin: null }
  ] }, centralTickets: false });
  assert.deepEqual(calls.map(call => call.operation), ["session"]);
  assert.deepEqual((await request("action=session")).body, { ...workspace.body, centralTickets: true });
  assert.deepEqual(calls.slice(1).map(call => call.operation), ["session", "central-ticket-role"]);
  assert.equal((await request("action=launch&app=nezva")).headers.Location, productionEnv.HUB_ORIGIN + "/espaco/?app=nezva");
  assert.equal((await request("action=launch&app=nezva&embed=1")).headers.Location, installed.get("nezva").start.href + "?embed=1");
  for (const app of ["lyvra", "sterya", "mentoria", "re-human"]) {
    assert.equal(installed.get(app).ready, true, app);
    assert.equal(installed.get(app).embedded, true, app);
    assert.equal((await request("action=launch&app=" + app)).statusCode, 403, app);
  }
  assert.equal((await request("action=launch&app=avera&embed=1")).headers.Location, installed.get("avera").start.href + "?embed=1");
  const proof = "&state=" + opaque() + "&challenge=" + opaque();
  assert.equal((await request("action=authorize&app=lyvra" + proof)).statusCode, 403);
  assert.equal(calls.filter(call => call.operation === "authorize").length, 0);
  const authorize = await request("action=authorize&app=nezva" + proof);
  assert.equal(authorize.statusCode, 303);
  const callback = new URL(authorize.headers.Location);
  assert.equal(callback.origin + callback.pathname, installed.get("nezva").callback.href);
  assert.equal(calls.find(call => call.operation === "authorize").input.app, "nezva");

  const secret = opaque();
  const current = installed.get("avera");
  process.env.HUB_APPS = JSON.stringify({
    avera: { startUrl: current.start.href, callbackUrl: current.callback.href, secret },
    nezva: { startUrl: "https://existing.example.test/start", callbackUrl: "https://existing.example.test/callback", secret: opaque() }
  });
  const configured = configuredApps();
  assert.equal(configured.get("avera").oidc, true);
  assert.equal(configured.get("avera").secret, secret);
  assert.equal(configured.get("avera").ready, true);
  assert.equal(configured.get("nezva").oidc, undefined);
  assert.equal(configured.get("nezva").ready, true);
  const launch = await request("action=launch&app=avera&embed=1");
  assert.equal(launch.statusCode, 303);
  assert.equal(launch.headers.Location, current.start.href + "?embed=1");
});
