"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { PGlite } = require("@electric-sql/pglite");
const { digest, opaque } = require("../lib/hub-auth");

const migration = name => readFileSync(require.resolve("../supabase/migrations/" + name + ".sql"), "utf8");
const hash = () => digest(opaque());
const username = name => name + "@ceoclubhub";

test("Auditoria de acessos • vínculo do navegador, sessão do Hub e isolamento por empresa", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public.test_support(id uuid primary key);
    grant select on public.test_support to service_role;
    create function public.central_suporte_role(uuid) returns text language sql as $$
      select 'support'::text from public.test_support where id=$1
    $$;
  `);
  for (const name of ["20261203144500_hub_access", "20261203180312_hub_native_provisioning",
    "20261204132203_hub_multiple_sectors"]) await db.exec(migration(name));
  await db.exec("alter table hub_private.accounts add company_id uuid, add branch_ids uuid[];");
  await db.exec(migration("20261222184041_hub_nezva_training_tips"));
  await db.exec(migration("20261223163000_hub_nezva_resume"));
  const upgrade = migration("20261228150000_hub_access_audit");
  await db.exec(upgrade);
  await db.exec(upgrade);

  const company = randomUUID();
  async function account(name, support = false, tenant = company) {
    const id = randomUUID();
    await db.query(`insert into hub_private.accounts
      (id,username,display_name,sector,password_hash,company_id,is_support)
      values ($1,$2,$3,$4,'fixture-password',$5,$6)`,
      [id, username(name), name, support ? "Suporte" : "CRC / Comercial", tenant, support]);
    if (support) await db.query("insert into public.test_support values ($1)", [id]);
    await db.query(`insert into hub_private.grants(account_id,app,subject,role,units)
      values ($1,$2,$1,$3,$4)`, [id, support ? "central" : "avera", support ? "support" : "member",
      support ? ["salto","sorocaba","mentoria","outra"] : ["sorocaba"]]);
    return id;
  }
  const admin = await account("suporte", true);
  await account("alfa");
  await account("beta");
  await account("externo", true, randomUUID());
  const call = (sql, args, role = "service_role") => db.transaction(async tx => {
    await tx.exec("set local role " + role);
    return (await tx.query("select public." + sql + " as result", args)).rows[0].result;
  });
  const auth = (operation, input) => call("hub_auth_operation($1,$2)", [operation, JSON.stringify(input)]);
  const audit = (session, review = null, role) => call("hub_access_audit($1,$2)", [session, review], role);
  const browser = "Chrome · Windows", ip = "192.0.2.1", deviceHash = hash();
  const device = { browser, ip, deviceHash };
  async function login(name, metadata, expectedHash = "fixture-password") {
    const tokenHash = hash();
    await auth("login", { username:username(name), expectedHash, tokenHash, audit:metadata });
    return tokenHash;
  }
  const support = await login("suporte", { ...device, deviceHash:hash() });
  const first = await login("alfa", device);
  const session = (tokenHash, audit) => auth("session", {tokenHash, audit});
  assert.equal((await session(support)).auditPending, 0);
  assert.ok(!Object.hasOwn(await session(first, device), "auditPending"));
  await assert.rejects(audit(first), {code:"PT403"});
  await assert.rejects(audit(hash()), {code:"PT401"});
  for (const role of ["anon","authenticated"]) {
    await assert.rejects(audit(support, null, role), {code:"42501"});
  }
  await assert.rejects(login("beta", device, "senha-incorreta"), {code:"PT401"});
  assert.equal((await audit(support)).sessions.length, 2);

  // Autorização não consumida e falha na troca do código não são entradas no aplicativo.
  const codeHash = hash(), challenge = opaque(), tokenHash = hash(), app = "avera";
  await auth("authorize", {sessionHash:first, codeHash, challenge, app});
  await assert.rejects(auth("exchange", {codeHash, challenge:opaque(), app, tokenHash}), {code:"PT401"});
  const entry = report => report.sessions.find(row => row.username === username("alfa"));
  assert.deepEqual(entry(await audit(support)).apps, []);
  await auth("exchange", {codeHash, challenge, app, tokenHash});
  await auth("introspect", {app,tokenHash});
  const opened = entry(await audit(support));
  assert.equal(opened.active, true);
  assert.equal(opened.browser, browser);
  assert.equal(opened.ip, ip);
  assert.deepEqual(opened.apps.map(item => item.app), [app]);
  assert.ok(Date.parse(opened.apps[0].lastAt) >= Date.parse(opened.apps[0].firstAt));
  await auth("logout", {tokenHash:first});
  const closed = entry(await audit(support));
  assert.equal(closed.active, false);
  assert.ok(Date.parse(closed.endedAt) >= Date.parse(closed.startedAt));
  await assert.rejects(auth("introspect", {app,tokenHash}), {code:"PT401"});

  const external = await login("externo", device);
  const repeat = await login("alfa", device);
  await login("beta", { ...device, deviceHash:hash() });
  assert.deepEqual((await audit(support)).alerts, []);
  const second = await login("beta", { ...device, ip:"198.51.100.2" });
  const report = await audit(support);
  assert.equal(report.alerts.length, 1);
  assert.equal((await session(support)).auditPending, 1);
  assert.equal((await session(external)).auditPending, 0);
  const alert = report.alerts[0];
  assert.equal(alert.previousUsername, username("alfa"));
  assert.equal(alert.username, username("beta"));
  assert.equal(alert.device, opened.device);
  assert.ok(alert.device);
  assert.equal(alert.reviewedAt, null);
  assert.equal(report.sessions.length, 5);
  assert.equal(report.sessions.filter(row => row.device === opened.device).length, 3);
  assert.equal(report.truncated, false);
  const serialized = JSON.stringify(report);
  for (const secret of [external, support, first, repeat, second, deviceHash, codeHash, challenge, tokenHash,
    "fixture-password", "externo", "tokenHash", "deviceHash"]) assert.ok(!serialized.includes(secret));
  const otherReport = await audit(external);
  assert.equal(otherReport.sessions.length, 1);
  assert.equal(otherReport.alerts.length, 0);
  await assert.rejects(audit(external, alert.id), error => ["PT403","PT404"].includes(error.code));
  await assert.rejects(audit(second, alert.id), {code:"PT403"});
  assert.equal((await audit(support)).alerts[0].reviewedAt, null);
  assert.equal((await audit(support, alert.id)).ok, true);
  assert.ok(Date.parse((await audit(support)).alerts[0].reviewedAt));
  assert.equal((await session(support)).auditPending, 0);

  // Uma sessão anterior à implantação só ganha histórico após a primeira observação.
  const prior = await login("alfa");
  assert.equal((await audit(support)).sessions.length, 5);
  const seen = { ...device, deviceHash:hash(), area:"central" };
  await session(prior, seen);
  await session(prior, seen);
  const updated = await audit(support);
  assert.equal(updated.sessions.length, 6);
  const resumed = updated.sessions.find(row => !report.sessions.some(old => old.id === row.id));
  assert.deepEqual(resumed.apps.map(item => item.app), ["central"]);
  assert.equal(updated.alerts.length, 1);

  // Dados fora da janela não aparecem nem geram um alerta na próxima entrada.
  await auth("logout", {tokenHash:prior});
  await db.query("update hub_private.access_history set started_at=now()-interval '31 days' where id=$1",
    [resumed.id]);
  assert.equal((await audit(support)).sessions.length, 5);
  await login("beta", seen);
  assert.equal((await audit(support)).alerts.length, 1);
  assert.equal((await db.query("select id from hub_private.access_history where id=$1",
    [resumed.id])).rows.length, 0);

  // A decisão deve usar o vínculo atual da Central, inclusive para uma sessão já aberta.
  await db.query("delete from public.test_support where id=$1", [admin]);
  await assert.rejects(audit(support), {code:"PT403"});
  await db.query("update hub_private.accounts set enabled=false where id=$1", [admin]);
  await assert.rejects(audit(support), {code:"PT401"});
});
