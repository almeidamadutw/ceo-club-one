"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readOrigin, rpc } = require("../lib/hub-auth");

test("Vercel integration credentials and origins are scoped to the Hub project and release", async t => {
  const keys = ["HUB_ORIGIN", "HUB_SUPABASE_URL", "HUB_SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY",
    "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_URL", "VERCEL", "VERCEL_ENV", "VERCEL_PROJECT_NAME",
    "VERCEL_PROJECT_PRODUCTION_URL", "VERCEL_GIT_COMMIT_REF", "VERCEL_URL", "VERCEL_BRANCH_URL"];
  const original = { ...process.env };
  t.after(() => { for (const name of keys) {
    if (original[name] !== undefined) process.env[name] = original[name]; else delete process.env[name];
  } });
  for (const key of keys) delete process.env[key];
  const ref = "lfufcgsfblslppduiwed";
  const central = "https://" + ref + ".supabase.co";
  Object.assign(process.env, { VERCEL:"1", VERCEL_ENV:"production", VERCEL_PROJECT_NAME:"cc-one-hub",
    SUPABASE_URL:central, SUPABASE_SECRET_KEY:"sb_secret_test_fixture" });
  const oldFetch = global.fetch;
  t.after(() => { global.fetch = oldFetch; });
  const calls = [];
  global.fetch = async (url, opts) => { calls.push({url:String(url),opts}); return Response.json(true); };
  assert.equal(readOrigin(), "https://cc-one-hub.vercel.app");
  assert.equal(await rpc("session",{}),true);
  assert.equal(calls[0].url,central+"/rest/v1/rpc/hub_auth_operation");
  assert.equal(calls[0].opts.headers.apikey,"sb_secret_test_fixture");
  assert.equal(calls[0].opts.headers.Authorization,undefined);
  assert.equal(calls[0].opts.redirect,"error");

  Object.assign(process.env, { VERCEL_ENV:"preview", VERCEL_GIT_COMMIT_REF:"work/ceo-hub-access-20261203",
    VERCEL_URL:"cc-one-hub-abc123.vercel.app", VERCEL_BRANCH_URL:"cc-one-hub-git-work-hub.vercel.app" });
  for (const host of [process.env.VERCEL_URL,process.env.VERCEL_BRANCH_URL]) assert.equal(readOrigin(host),"https://"+host);
  assert.throws(() => readOrigin("cc-one-hub.vercel.app"), {status:503});
  assert.throws(() => readOrigin("outra-conta.vercel.app"), {status:503});
  await rpc("session",{});

  process.env.VERCEL_GIT_COMMIT_REF = "unrelated-branch";
  assert.throws(() => readOrigin(process.env.VERCEL_URL),{status:503});
  await assert.rejects(rpc("session",{}),{status:503});
  process.env.VERCEL_ENV = "production";
  process.env.VERCEL_PROJECT_NAME = "another-vercel-project";
  await assert.rejects(rpc("session",{}),{status:503});
  process.env.VERCEL_PROJECT_NAME = "cc-one-hub";
  process.env.SUPABASE_URL = "https://other-project.supabase.co";
  await assert.rejects(rpc("session",{}),{status:503});
  assert.equal(calls.length,2);

  process.env.SUPABASE_URL = central + "/";
  delete process.env.SUPABASE_SECRET_KEY;
  const fixtureJwt = payload => "test."+Buffer.from(JSON.stringify(payload)).toString("base64url")+".test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = fixtureJwt({ref,role:"anon"});
  await assert.rejects(rpc("session",{}),{status:503});
  process.env.SUPABASE_SERVICE_ROLE_KEY = fixtureJwt({ref:"other",role:"service_role"});
  await assert.rejects(rpc("session",{}),{status:503});
  process.env.SUPABASE_SERVICE_ROLE_KEY = fixtureJwt({ref,role:"service_role"});
  await rpc("session",{});
  assert.equal(calls.at(-1).opts.headers.Authorization,"Bearer "+process.env.SUPABASE_SERVICE_ROLE_KEY);

  // Explicit configuration remains usable for an independently configured test environment.
  process.env.HUB_SUPABASE_URL = "https://test-db.example.test";
  await assert.rejects(rpc("session",{}),{status:503});
  process.env.HUB_SUPABASE_SERVICE_ROLE_KEY = "test-only-explicit";
  process.env.HUB_ORIGIN = "https://staff.test.example";
  assert.equal(readOrigin(),"https://staff.test.example");
  await rpc("session",{});
  assert.equal(calls.at(-1).url,"https://test-db.example.test/rest/v1/rpc/hub_auth_operation");
  assert.equal(calls.at(-1).opts.headers.apikey,"test-only-explicit");
});
