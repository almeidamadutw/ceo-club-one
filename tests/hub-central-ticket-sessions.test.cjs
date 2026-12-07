"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomUUID, randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { PGlite } = require("@electric-sql/pglite");

const hash = () => randomBytes(32).toString("hex");
const units = ["salto","sorocaba","mentoria","outra"];
const migration = name => readFileSync(require.resolve("../supabase/migrations/" + name + ".sql"), "utf8");

test("Central verifies staff and requester identities against current native role and Hub session", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public.fixture_staff(subject uuid primary key, role text);
    grant select on public.fixture_staff to service_role;
    create function public.central_suporte_role(uuid) returns text language sql stable as
      $$ select role from public.fixture_staff where subject=$1 $$;
  `);
  for (const name of ["20261203144500_hub_access","20261203180312_hub_native_provisioning","20261204132203_hub_multiple_sectors"])
    await db.exec(migration(name));
  const sql = migration("20261204142423_hub_central_ticket_sessions");
  await db.exec(sql);
  await db.exec(sql);
  await db.exec(migration("20261204192624_hub_central_requesters"));

  const invoke = async (fn, ...params) => db.transaction(async tx => {
    await tx.exec("set local role service_role");
    return (await tx.query("select public." + fn + "(" + params.map((_,i)=>"$"+(i+1)).join(",") + ") as value",params)).rows[0].value;
  });
  const roleOf = s => invoke("hub_central_ticket_role",s);
  const issue = (s,h) => invoke("hub_issue_central_ticket_entry",s,h);
  const exchange = (code,local) => invoke("hub_exchange_central_ticket_entry",code,local);
  const resolve = h => invoke("hub_resolve_central_ticket_session",h);
  const fixtures = async ({grantRole,nativeRole=grantRole,internal=false,allowedUnits=units,app="central"}) => {
    const id = randomUUID(), subject = randomUUID(), session = hash();
    await db.query("insert into public.fixture_staff values ($1,$2)",[subject,nativeRole]);
    await db.query(`insert into hub_private.accounts(id,username,display_name,sector,is_support,password_hash)
      values ($1,$2,'Pessoa de teste',$3,$4,'fixture')`,[id,"test"+id+"@ceoclubhub",internal?"Suporte":"Direção",internal]);
    await db.query("insert into hub_private.grants(account_id,app,subject,role,units) values ($1,$2,$3,$4,$5)",[id,app,subject,grantRole,allowedUnits]);
    await db.query("insert into hub_private.sessions(token_hash,account_id,expires_at) values ($1,$2,now()+interval '2 hours')",[session,id]);
    return {id,subject,session};
  };
  const support = await fixtures({grantRole:"support",internal:true});
  const approver = await fixtures({grantRole:"approver"});
  for (const denied of [
    await fixtures({grantRole:"support",internal:false}),
    await fixtures({grantRole:"approver",nativeRole:"requester"}),
    await fixtures({grantRole:"mentor",nativeRole:"approver",app:"mentoria",allowedUnits:["mentoria"]}),
    await fixtures({grantRole:"approver",allowedUnits:["salto"]})
  ]) {
    assert.equal(await roleOf(denied.session),null);
    await assert.rejects(issue(denied.session,hash()),{code:"PT403"});
  }
  assert.equal(await roleOf(support.session),"support");
  assert.equal(await roleOf(approver.session),"approver");
  for (const requester of [
    await fixtures({grantRole:"requester",allowedUnits:["salto"]}),
    await fixtures({grantRole:"mentorado",nativeRole:"requester",app:"mentoria",allowedUnits:["mentoria"]}),
  ]) {
    assert.equal(await roleOf(requester.session),"requester");
    const code = hash(), credential = hash();
    await issue(requester.session,code);
    assert.equal((await exchange(code,credential)).role,"requester");
    assert.deepEqual(await resolve(credential),{userId:requester.subject,role:"requester"});
  }
  assert.equal(await roleOf(hash()),null);
  await assert.rejects(issue(support.session,"not-a-digest"),{code:"PT400"});
  const entry = hash(), local = hash();
  const issued = await issue(support.session,entry);
  assert.ok(issued.expiresAt);
  await assert.rejects(exchange(entry,entry),{code:"PT400"});
  const exchanged = await exchange(entry,local);
  assert.equal(exchanged.userId,support.subject);
  assert.equal(exchanged.role,"support");
  assert.deepEqual(await resolve(local),{userId:support.subject,role:"support"});
  await assert.rejects(exchange(entry,hash()),{code:"PT401"});
  const stored = await db.query("select expires_at <= statement_timestamp() + interval '30 minutes' as bounded from hub_private.central_ticket_sessions where local_hash=$1",[local]);
  assert.equal(stored.rows[0].bounded,true);
  const pending = hash();
  await issue(support.session,pending);
  assert.equal((await db.query("select expires_at <= statement_timestamp()+interval '60 seconds' as bounded from hub_private.central_ticket_entries where code_hash=$1",[pending])).rows[0].bounded,true);
  await db.query("update public.fixture_staff set role='requester' where subject=$1",[support.subject]);
  assert.equal(await roleOf(support.session),null);
  await assert.rejects(exchange(pending,hash()),{code:"PT401"});
  await assert.rejects(resolve(local),{code:"PT401"});
  await db.query("update public.fixture_staff set role='support' where subject=$1",[support.subject]);
  await db.query("update hub_private.accounts set enabled=false where id=$1",[support.id]);
  await assert.rejects(resolve(local),{code:"PT401"});
  await db.query("delete from hub_private.sessions where token_hash=$1",[support.session]);
  assert.equal((await db.query("select count(*)::int as n from hub_private.central_ticket_entries where session_hash=$1",[support.session])).rows[0].n,0);
  assert.equal((await db.query("select count(*)::int as n from hub_private.central_ticket_sessions where session_hash=$1",[support.session])).rows[0].n,0);
  await assert.rejects(resolve(local),{code:"PT401"});

  const expiredEntry = hash();
  await issue(approver.session,expiredEntry);
  await db.query("update hub_private.central_ticket_entries set expires_at=now()-interval '1 second' where code_hash=$1",[expiredEntry]);
  await assert.rejects(exchange(expiredEntry,hash()),{code:"PT401"});
  await db.query("update hub_private.sessions set expires_at=now()+interval '10 minutes' where token_hash=$1",[approver.session]);
  const approvalEntry = hash(), approvalLocal = hash();
  await issue(approver.session,approvalEntry);
  const approval = await exchange(approvalEntry,approvalLocal);
  assert.equal(approval.role,"approver");
  assert.equal(approval.userId,approver.subject);
  assert.equal((await db.query(`select n.expires_at=s.expires_at as clipped from hub_private.central_ticket_sessions n
    join hub_private.sessions s on s.token_hash=n.session_hash where n.local_hash=$1`,[approvalLocal])).rows[0].clipped,true);
  await db.query("update hub_private.central_ticket_sessions set expires_at=now()-interval '1 second' where local_hash=$1",[approvalLocal]);
  await assert.rejects(resolve(approvalLocal),{code:"PT401"});
  await db.query("update hub_private.sessions set expires_at=now()-interval '1 second' where token_hash=$1",[approver.session]);
  assert.equal(await roleOf(approver.session),null);

  const procedures = ["public.hub_central_ticket_role(text)","public.hub_issue_central_ticket_entry(text,text)",
    "public.hub_exchange_central_ticket_entry(text,text)","public.hub_resolve_central_ticket_session(text)"];
  for (const fn of procedures) {
    const acl = await db.query(`select has_function_privilege('anon',$1,'execute') as anon,
      has_function_privilege('authenticated',$1,'execute') as auth,has_function_privilege('service_role',$1,'execute') as server`,[fn]);
    assert.deepEqual(acl.rows[0],{anon:false,auth:false,server:true});
  }
});
