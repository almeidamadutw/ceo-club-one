"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { directoryAvailability, findProfiles } = require("../lib/hub-directory");

test("existing profiles use a read-only connection without marking the application ready for SSO", async t => {
  const env = { url: process.env.HUB_SUPABASE_URL, key: process.env.HUB_SUPABASE_SERVICE_ROLE_KEY };
  const oldFetch = global.fetch;
  t.after(() => {
    global.fetch = oldFetch;
    for (const [label, key] of [["url", "HUB_SUPABASE_URL"], ["key", "HUB_SUPABASE_SERVICE_ROLE_KEY"]]) {
      if (env[label] === undefined) delete process.env[key]; else process.env[key] = env[label];
    }
  });
  process.env.HUB_SUPABASE_URL = "https://central.example.test";
  process.env.HUB_SUPABASE_SERVICE_ROLE_KEY = "central-service-only";
  const readToken = "A".repeat(43);
  const app = { subject: randomUUID(), name: "Colaboradora de teste", role: "member", units: ["casal-odonto-salto"] };
  const central = { subject: randomUUID(), name: "Operador de teste", role: "support", units: ["salto", "sorocaba", "mentoria", "outra"] };
  const session = "a".repeat(64);
  const direct = new Map();
  global.fetch = async (url, init) => {
    const endpoint = new URL(url);
    const body = JSON.parse(init.body);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    if (endpoint.hostname === "central.example.test") {
      assert.equal(init.headers.apikey, "central-service-only");
      assert.equal(body.p_session_hash, session);
      if (endpoint.pathname.endsWith("hub_find_central_legacy_profiles")) {
        assert.deepEqual(body, {p_session_hash: session, p_app: "central", p_unit: "mentoria", p_search: "Operador"});
        return Response.json([central]);
      }
      assert.ok(endpoint.pathname.endsWith("hub_legacy_directory_config"));
      if (body.p_app === null) return Response.json(["avera", "central", "mentoria"]);
      return Response.json(body.p_app === "avera" ? {apiKey:"sb_publishable_fixture",token:readToken} : null);
    }
    assert.equal(endpoint.href, "https://uurlfnpuorqunlbvybau.supabase.co/rest/v1/rpc/hub_search_legacy_profiles");
    assert.equal(init.headers.apikey, "sb_publishable_fixture");
    assert.equal(init.headers.Authorization, undefined);
    assert.deepEqual(body, {p_app:"avera",p_unit:"casal-odonto-salto",p_search:"Colaboradora",p_token:readToken});
    return Response.json([{...app, internal: "omit this"}]);
  };

  const visible = await directoryAvailability(direct, session);
  assert.deepEqual(visible, {avera:true,nezva:false,lyvra:false,sterya:false,"re-human":false,central:true,mentoria:true});
  assert.deepEqual(await findProfiles(direct, {app:"avera",unit:"salto",search:" Colaboradora "}, session), [app]);
  assert.deepEqual(await findProfiles(direct, {app:"central",unit:"mentoria",search:"Operador"}, session), [central]);
  await assert.rejects(findProfiles(direct, {app:"lyvra",unit:"salto",search:"Colaboradora"}, session), {status:503});
  await assert.rejects(findProfiles(direct, {app:"avera",unit:"mentoria",search:"Colaboradora"}, session), {status:400});
  assert.equal(direct.size, 0);
});
