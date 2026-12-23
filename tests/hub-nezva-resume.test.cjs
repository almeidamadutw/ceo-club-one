"use strict";

const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { PGlite } = require("@electric-sql/pglite");
const api = require("../api/hub");
const { digest, opaque } = require("../lib/hub-auth");

const migration = name => readFileSync(require.resolve("../supabase/migrations/" + name + ".sql"), "utf8");

test("NEZVA only resumes the same Hub login and current authorized profile", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create function public.central_suporte_role(uuid) returns text language sql as $$ select null::text $$;
  `);
  for (const name of ["20261203144500_hub_access", "20261203180312_hub_native_provisioning",
    "20261204132203_hub_multiple_sectors"]) await db.exec(migration(name));
  // Only the company columns read by the current profile are needed for this fixture.
  await db.exec("alter table hub_private.accounts add company_id uuid, add branch_ids uuid[];");
  await db.exec(migration("20261222184041_hub_nezva_training_tips"));
  const upgrade = migration("20261223163000_hub_nezva_resume");
  await db.exec(upgrade);
  await db.exec(upgrade);
  const privileges = await db.query(`select prosecdef,
    has_function_privilege('anon',oid,'execute') as anon,
    has_function_privilege('authenticated',oid,'execute') as staff,
    has_function_privilege('service_role',oid,'execute') as service
    from pg_proc where oid='public.hub_auth_operation(text,jsonb)'::regprocedure`);
  assert.deepEqual(privileges.rows[0], { prosecdef:false, anon:false, staff:false, service:true });

  const account = randomUUID(), subject = randomUUID();
  await db.query(`insert into hub_private.accounts(id,username,display_name,sector,additional_sectors,password_hash)
    values ($1,'pessoa@ceoclubhub','Teste','Administrativo / Clínico',array['CRC / Comercial'],'fixture')`, [account]);
  await db.query(`insert into hub_private.grants(account_id,app,subject,role,units,training_tips)
    values ($1,'nezva',$2,'operator',array['salto'],true),($1,'avera',$2,'member',array['salto'],false)`, [account,subject]);
  const rpc = (operation,input) => db.transaction(async tx => {
    await tx.exec("set local role service_role");
    return (await tx.query("select public.hub_auth_operation($1,$2) as value",[operation,JSON.stringify(input)])).rows[0].value;
  });
  async function login() {
    const tokenHash = digest(opaque());
    await rpc("login",{ username:"pessoa@ceoclubhub", expectedHash:"fixture", tokenHash });
    return tokenHash;
  }
  const session = await login();
  async function authorize(sessionHash=session, app="nezva") {
    const verifier = opaque(), code = opaque();
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    await rpc("authorize",{app, sessionHash, codeHash:digest(code), challenge});
    return { app, code, verifier };
  }

  const apps = {};
  for (const app of ["nezva","avera"]) {
    apps[app] = { startUrl:"https://app.example.test/start", callbackUrl:"https://app.example.test/callback", secret:opaque() };
  }
  const env = { HUB_ORIGIN:"https://hub.example.test", HUB_APPS:JSON.stringify(apps),
    HUB_SUPABASE_URL:"https://db.example.test", HUB_SUPABASE_SERVICE_ROLE_KEY:"fixture" };
  for (const [key,value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  let input;
  t.mock.method(globalThis,"fetch",async (url,options) => {
    assert.equal(String(url),"https://db.example.test/rest/v1/rpc/hub_auth_operation");
    const body = JSON.parse(options.body);
    assert.equal(body.operation,"exchange");
    input = body.input;
    try { return Response.json(await rpc(body.operation,input)); }
    catch (e) { return Response.json({ code:e.code, message:e.message }, { status:400 }); }
  });
  async function exchange(entry, previousToken, status=200, secret=apps[entry.app].secret) {
    const res = { statusCode:200, setHeader(){}, status(n){this.statusCode=n; return this;}, json(data){this.body=data;} };
    await api({method:"POST",url:"/api/hub?action=exchange",headers:{"content-type":"application/json",
      authorization:"Bearer "+secret},body:{ ...entry, previousToken }},res);
    assert.equal(res.statusCode,status);
    return res.body;
  }

  const initial = await exchange(await authorize());
  assert.ok(!Object.hasOwn(initial,"resumeAllowed"));
  assert.ok(!Object.hasOwn(input,"previousTokenHash"));
  const next = await authorize();
  await exchange(next,initial.token,401,apps.avera.secret);
  await exchange({...next,verifier:opaque()},initial.token,401);
  const resumed = await exchange(next,initial.token);
  assert.equal(input.previousTokenHash,digest(initial.token));
  assert.ok(!JSON.stringify(input).includes(initial.token));
  assert.ok(!JSON.stringify(resumed).includes(initial.token));
  assert.ok(!JSON.stringify(resumed).includes(input.previousTokenHash));
  assert.equal(resumed.resumeAllowed,true);
  assert.notEqual(resumed.token,initial.token);
  assert.deepEqual(resumed.grant,{ app:"nezva", role:"operator", subject, units:["salto"], provision:null, trainingTips:true });
  for (const token of [initial.token,resumed.token]) {
    const identity = await rpc("introspect",{app:"nezva",tokenHash:digest(token)});
    assert.deepEqual(identity.grant,resumed.grant);
    assert.ok(!Object.hasOwn(identity,"resumeAllowed"));
  }
  await exchange(next,initial.token,401);

  for (const bad of ["short",[initial.token],null]) {
    assert.ok(!Object.hasOwn(await exchange(await authorize(),bad),"resumeAllowed"));
    assert.ok(!Object.hasOwn(input,"previousTokenHash"));
  }
  const avera = await exchange(await authorize(session,"avera"),initial.token);
  assert.ok(!Object.hasOwn(input,"previousTokenHash"));
  assert.ok(!Object.hasOwn(avera,"resumeAllowed"));
  assert.ok(!Object.hasOwn(await exchange(await authorize(),avera.token),"resumeAllowed"));
  assert.ok(!Object.hasOwn(await exchange(await authorize(await login()),initial.token),"resumeAllowed"));
  // A stale app token for a different native subject does not confer access.
  const stale = opaque();
  await db.query("insert into hub_private.app_sessions values ($1,$2,'nezva',$3)",[digest(stale),session,randomUUID()]);
  assert.ok(!Object.hasOwn(await exchange(await authorize(),stale),"resumeAllowed"));
  await db.query("delete from hub_private.app_sessions where token_hash=$1",[digest(initial.token)]);
  assert.ok(!Object.hasOwn(await exchange(await authorize(),initial.token),"resumeAllowed"));

  const revoked = await authorize(), loggedOut = await authorize();
  await db.exec("update hub_private.accounts set enabled=false");
  await exchange(revoked,resumed.token,401);
  await db.exec("update hub_private.accounts set enabled=true");
  await rpc("logout",{tokenHash:session});
  await exchange(loggedOut,resumed.token,401);
});
