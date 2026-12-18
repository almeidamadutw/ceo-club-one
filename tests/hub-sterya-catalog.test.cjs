"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { PGlite } = require("@electric-sql/pglite");
const { steryaAccessCatalog } = require("../lib/hub-directory");

test("the STERYA catalog uses the scoped read credential and strips internal fields", async t => {
  const urlKey = "HUB_SUPABASE_URL";
  const serviceKey = "HUB_SUPABASE_SERVICE_ROLE_KEY";
  const original = { ...process.env };
  const oldFetch = global.fetch;
  t.after(() => {
    for (const key of [urlKey, serviceKey]) {
      if (original[key] === undefined) delete process.env[key]; else process.env[key] = original[key];
    }
    global.fetch = oldFetch;
  });
  process.env[urlKey] = "https://central.example.test";
  process.env[serviceKey] = "test-central-service";
  const session = "a".repeat(64);
  const token = "b".repeat(43);
  const unit = { id: randomUUID(), name: "Salto" };
  const lab = { id: randomUUID(), name: "Laboratório de teste" };
  const clinic = { id: randomUUID(), name: "Clínica de teste", units: [unit], labs: [lab] };
  let allow = false;
  let nativeCalls = 0;
  global.fetch = async (endpoint, request) => {
    const url = new URL(endpoint);
    const payload = JSON.parse(request.body);
    if (url.hostname === "central.example.test") {
      assert.ok(url.pathname.endsWith("/hub_legacy_directory_config"));
      assert.deepEqual(payload, {p_session_hash: session, p_app: "sterya"});
      return allow
        ? Response.json({apiKey: "sb_publishable_fixture", token})
        : Response.json({code: "PT403", message: "Acesso restrito"}, {status: 403});
    }
    nativeCalls++;
    assert.equal(url.href, "https://kxhawonmgcsqkdthakci.supabase.co/rest/v1/rpc/hub_sterya_access_catalog");
    assert.equal(request.headers.apikey,"sb_publishable_fixture");
    assert.equal(request.headers.Authorization,undefined);
    assert.deepEqual(payload, {p_token: token});
    return Response.json([{...clinic, labs: [{...lab, internal: "private"}], internal: token}]);
  };
  await assert.rejects(steryaAccessCatalog(session), {status: 403});
  assert.equal(nativeCalls, 0);
  allow = true;
  assert.deepEqual(await steryaAccessCatalog(session), [clinic]);
  assert.equal(nativeCalls, 1);
});

test("the STERYA RPC excludes other tenants, unsupported scopes and inactive laboratories", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key, raw_app_meta_data jsonb);
    create table public.tenants(id uuid primary key, slug text, name text);
    create table public.units(id uuid primary key, tenant_id uuid, name text);
    create table public.laboratories(id uuid primary key, tenant_id uuid, name text, active boolean);
    create table public.profiles(id uuid primary key, tenant_id uuid, laboratory_id uuid, full_name text, username text, role text, active boolean);
  `);
  const migration = readFileSync(require.resolve("../supabase/legacy-directory/sterya.sql"), "utf8");
  await db.exec(migration);
  await db.exec(migration);
  const token = "b".repeat(43);
  await db.query("insert into hub_legacy_directory.credentials values ('sterya',$1)",[createHash("sha256").update(token).digest("hex")]);
  const tenant = randomUUID(), stranger = randomUUID(), unit = randomUUID(), lab = randomUUID();
  await db.query("insert into public.tenants values ($1,'casal-odonto','Casal Odonto'),($2,'outra-clinica','Outra clínica')",[tenant,stranger]);
  await db.query("insert into public.units values ($1,$2,'Salto'),($3,$4,'Salto')",[unit,tenant,randomUUID(),stranger]);
  await db.query("insert into public.laboratories values ($1,$2,'Ativo',true),($3,$2,'Inativo',false)",[lab,tenant,randomUUID()]);
  const catalog = value => db.transaction(async tx => {
    await tx.exec("set local role anon");
    return (await tx.query("select public.hub_sterya_access_catalog($1) as result",[value])).rows[0].result;
  });
  const managed = randomUUID(), legacy = randomUUID();
  await db.query("insert into public.profiles(id,tenant_id,full_name,role,active) values ($1,$2,'Teste gerido','equipe',true),($3,$2,'Teste antigo','equipe',true)",[managed,tenant,legacy]);
  await db.query("insert into auth.users values ($1,$2)",[managed,JSON.stringify({cpe_hub_account:randomUUID()})]);
  const found = await db.query("select subject from public.hub_search_legacy_profiles('sterya','salto','Teste',$1)",[token]);
  assert.deepEqual(found.rows,[{subject:legacy}]);
  await assert.rejects(catalog(null), {code: "PT403"});
  await assert.rejects(catalog("c".repeat(43)), {code: "PT403"});
  assert.deepEqual(await catalog(token), [{id: tenant,name: "Casal Odonto",units: [{id: unit,name:"Salto"}],labs: [{id: lab,name:"Ativo"}]}]);
  await db.query("insert into public.units values ($1,$2,'Unidade não coberta')",[randomUUID(),tenant]);
  assert.deepEqual(await catalog(token), []);
});
