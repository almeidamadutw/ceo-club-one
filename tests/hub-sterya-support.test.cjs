"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const handler = require("../api/sterya-support");

test("STERYA enforces support scope and reserves the approved ticket for the actual account", async t => {
  const origin = "https://hub.example.test";
  const database = "https://db.example.test";
  const endpoint = "https://kxhawonmgcsqkdthakci.supabase.co/functions/v1/cpe-hub-support";
  const subject = "a9806673-71de-44c4-9aa9-06d92a3da294";
  const account = "a1e3275d-b49b-421f-bf82-b05d2ef0e2d0";
  const ticket = "6db14964-057e-477e-892d-d76ce2c5649b";
  const code = "1234-ABCD-1234-ABCD-1234-ABCD-1234-ABCD";
  const secret = "s".repeat(43);
  const env = { HUB_ORIGIN: origin, HUB_SUPABASE_URL: database, HUB_SUPABASE_SERVICE_ROLE_KEY: "fixture" };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, env);
  let user = {isSupport: true, grants: [{ app: "central", role: "support", subject, units: ["salto"] }]};
  let claimAccepted = true;
  let unavailable = false;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const payload = JSON.parse(options.body);
    const path = String(url);
    calls.push({ path, payload, headers: options.headers });
    if (path === database + "/rest/v1/rpc/hub_auth_operation") return Response.json(user);
    if (path === database + "/rest/v1/rpc/hub_integration_config") return Response.json({url: endpoint, secret});
    if (path === database + "/rest/v1/rpc/hub_sterya_support_claim") {
      return claimAccepted ? Response.json(null) : Response.json({code:"PT403",message:"Chamado incompatível."}, {status:403});
    }
    if (path === database + "/rest/v1/rpc/central_support_admin_finish") return Response.json(true);
    assert.equal(path, endpoint);
    if (payload.action === "accounts.list") return Response.json({
      ok: true, accounts: [{id:account, name:"Conta existente", email:"ativa@cpe.ceoclub", role:"equipe", status:"active"}],
      roles: [{value:"equipe",label:"Equipe"}], accountFields:[]
    });
    if (payload.action === "integrations.list") return Response.json({
      ok: true, integrations:[{id:"clinicorp",status:"configured",fields:[
        {key:"token",configured:true,value:"valor-privado"},
        {key:"businessId",value:"218"}
      ]}]
    });
    if (unavailable) throw new Error("timeout");
    return Response.json({ok:true,data:{code}});
  });

  async function submit(body, headers = {}) {
    calls.length = 0;
    const result = { statusCode: 200, setHeader() {}, status(status) { this.statusCode = status; return this; }, json(value) { this.value = value; } };
    await handler({method:"POST",headers:{
      host:"hub.example.test",origin,cookie:"__Host-hub="+"a".repeat(43),"content-type":"application/json", ...headers
    },body}, result);
    return result;
  }

  const read = {action:"accounts.list",unit:"salto"};
  assert.equal((await submit(read, {cookie:""})).statusCode, 401);
  assert.equal(calls.length, 0);
  assert.equal((await submit({...read, unit:"sorocaba"})).statusCode, 403);
  assert.equal(calls.length, 1);
  user = {...user,isSupport:false};
  assert.equal((await submit(read)).statusCode, 403);
  user = {...user,isSupport:true};

  const integration = await submit({action:"integrations.list",unit:"salto"});
  assert.deepEqual(integration.value, {configured:true, credentials:{username:false,token:true,subscriberId:false},businessId:"218"});
  assert.doesNotMatch(JSON.stringify(integration.value), /valor-privado/);

  const attempt = {action:"account.code", unit:"salto", ticketId:ticket, actorId:account,
    data:{id:account, identityConfirmed:true, email:"outra@cpe.ceoclub"}};
  claimAccepted = false;
  assert.equal((await submit(attempt)).statusCode, 403);
  assert.equal(calls.at(-1).payload.p_resource, "ativa@cpe.ceoclub");
  assert.equal(calls.filter(call => call.path === endpoint).length, 1);
  claimAccepted = true;
  assert.equal((await submit(attempt)).value.code, code);
  assert.equal(calls.at(-2).payload.actorId, subject);
  assert.equal(calls.at(-2).payload.data.email, "ativa@cpe.ceoclub");
  assert.equal(calls.at(-1).payload.p_status, "succeeded");
  unavailable = true;
  assert.equal((await submit(attempt)).statusCode, 503);
  assert.equal(calls.at(-1).payload.p_status, "uncertain");
});
