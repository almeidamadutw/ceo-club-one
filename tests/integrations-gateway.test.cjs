"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { digest } = require("../lib/hub-auth");
const integrations = require("../api/integrations");
const hub = require("../api/hub");

test("native controls require Central support and use a server-side connector", async t => {
  const origin = "https://hub.example.test";
  const database = "https://db.example.test";
  const target = "https://app.example.test/integrations";
  const fixtureToken = "a".repeat(43);
  const fixtureSecret = "b".repeat(43);
  const unitScope = ["salto", "sorocaba", "mentoria", "outra"];
  const id = "c9c70fef-55c9-4338-86e7-0188a31125e5";
  const subject = "a9806673-71de-44c4-9aa9-06d92a3da294";
  const environment = {
    HUB_ORIGIN: origin, HUB_SUPABASE_URL: database,
    HUB_SUPABASE_SERVICE_ROLE_KEY: "fixture-key", HUB_INTEGRATIONS: "{}"
  };
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  Object.assign(process.env, environment);
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  let user = { id, isSupport: true, grants: [{ app: "central", role: "support", subject, units: unitScope }] };
  let connector = { url: target, secret: fixtureSecret };
  let upstream = () => Response.json({ status: "connected" });
  const calls = [];
  global.fetch = async (url, options) => {
    const request = { url: String(url), headers: options.headers, redirect: options.redirect, body: JSON.parse(options.body) };
    calls.push(request);
    if (request.url === database + "/rest/v1/rpc/hub_auth_operation") return Response.json(user);
    if (request.url === database + "/rest/v1/rpc/hub_integration_config") return Response.json(connector);
    if (request.url === target) return upstream();
    assert.fail("Unexpected destination " + request.url);
  };
  async function submit({headers, body, method = "POST"} = {}) {
    calls.length = 0;
    const res = { code: 200, setHeader() {}, status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
    await integrations({
      method,
      headers: { host: new URL(origin).host, origin, cookie: "__Host-hub=" + fixtureToken, "content-type": "application/json", ...headers },
      body: body ?? { system: "avera", action: "status", input: {} }
    }, res);
    return res;
  }

  assert.equal((await submit({method: "GET"})).code, 405);
  assert.equal((await submit({headers: {origin: "https://other.example.test"}})).code, 403);
  assert.equal((await submit({headers: {cookie: ""}})).code, 401);
  assert.equal((await submit({body: {system: "https://other.example.test", action: "status", input: {}}})).code, 400);
  assert.equal(calls.length, 0);
  user.isSupport = false;
  assert.equal((await submit()).code, 403);
  assert.equal(calls.length, 1);
  user.isSupport = true;
  user.grants[0].units = ["salto"];
  assert.equal((await submit()).code, 403);
  assert.equal(calls.length, 1);
  user.grants[0].units = unitScope;

  const res = await submit({body: {
    system: "avera", action: "sync", input: {unit: "salto"}, actor: {id: "untrusted"}
  }});
  assert.equal(res.code, 200);
  assert.deepEqual(res.value, {status: "connected"});
  assert.equal(calls[1].body.p_session_hash, digest(fixtureToken));
  assert.deepEqual(calls[2].body, {system: "avera", action: "sync", input: {unit: "salto"}, actor: {id, subject, units: unitScope}});
  assert.equal(calls[2].headers.Authorization, "Bearer " + fixtureSecret);
  assert.equal(calls[2].redirect, "error");

  connector = null;
  assert.equal((await submit()).code, 503);
  assert.equal(calls.length, 2);
  connector = { url: target, secret: fixtureSecret };
  upstream = () => Response.json({error: "provider debug value"}, {status: 500});
  assert.doesNotMatch(JSON.stringify((await submit()).value), /provider debug value/);
  assert.equal(calls.length, 3);

  for (const [app, view, path] of [
    ["avera", "integracoes", "/suporte/?aba=integracoes&sistema=avera"],
    ["lyvra", "integracoes", "/suporte/?aba=integracoes&sistema=lyvra"],
    ["nezva", "acessos", "/suporte/?aba=gerenciar-acessos"],
  ]) {
    const redirect = {code: 200, headers: {}, setHeader(key, value) { this.headers[key] = value; },
      status(code) { this.code = code; return this; }, end() {}};
    await hub({
      method: "GET",
      headers: {host: new URL(origin).host, cookie: "__Host-hub=" + fixtureToken},
      url: "/api/hub?action=launch&app=" + app + "&view=" + view
    }, redirect);
    assert.equal(redirect.code, 303);
    assert.equal(redirect.headers.Location, origin + path);
  }
});
