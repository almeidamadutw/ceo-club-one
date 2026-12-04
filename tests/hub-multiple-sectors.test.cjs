"use strict";

const assert = require("node:assert/strict");
const { randomUUID, randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { PGlite } = require("@electric-sql/pglite");
const { accountFields } = require("../lib/hub-auth");

const migration = name => readFileSync(require.resolve("../supabase/migrations/" + name + ".sql"), "utf8");
const hash = () => randomBytes(32).toString("hex");
const crc = "CRC / Comercial";
const fields = { displayName:"Colaboradora", sector:crc, grants:[] };

test("account requests retain legacy shape and accept only selected, known sectors", () => {
  assert.ok(!Object.hasOwn(accountFields(fields), "sectors"));
  assert.deepEqual(accountFields({...fields,sectors:["RH",crc]}).sectors, ["RH",crc]);
  for (const sectors of [null, [], ["RH"], ["RH",crc,crc], [crc,"TI"], "RH"]) {
    assert.throws(() => accountFields({...fields,sectors}), {status:400});
  }
});

test("CRC and RH share one identity with separate approved app grants and revocation", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  const support = randomUUID();
  const forwarder = randomUUID();
  const approver = randomUUID();
  const sessionHash = hash();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public.support_ids(id uuid primary key);
    create table public.profiles(id uuid primary key,nome text,email text);
    create function public.central_suporte_role(uuid) returns text language sql as
      $$ select 'support'::text from public.support_ids where id=$1 $$;
    grant select on public.support_ids to service_role;
    create table public.suporte_tickets(id uuid primary key,sistema text,unidade text,categoria text,etapa text,
      encaminhado_por_id uuid,encaminhado_para_id uuid,encaminhado_em timestamptz,aprovador_id uuid,decidido_em timestamptz);
    create table public.central_suporte_events(ticket_id uuid,action text,actor_id uuid,from_stage text,to_stage text,created_at timestamptz);
    create function public.central_support_admin_claim(uuid,uuid,uuid,text,text,text,text) returns void
      language sql as $$ select $$;
    create function public.central_support_admin_finish(uuid,uuid,text) returns boolean language sql as $$ select true $$;
  `);
  for (const name of ["20261203144500_hub_access", "20261203174947_hub_ticket_access",
    "20261203180312_hub_native_provisioning", "20261203180654_hub_ticket_unit_scope"]) await db.exec(migration(name));

  await db.query("insert into public.support_ids values ($1)", [support]);
  await db.query("insert into hub_private.accounts(id,username,display_name,sector,is_support,password_hash) values ($1,'ti@ceoclubhub','TI','Suporte',true,'fixture')",[support]);
  await db.query("insert into hub_private.grants(account_id,app,subject,role,units) values ($1,'central',$1,'support',array['salto','sorocaba','mentoria','outra'])",[support]);
  await db.query("insert into hub_private.sessions values ($1,$2,now()+interval '8 hours')",[sessionHash,support]);
  const upgrade = migration("20261204132203_hub_multiple_sectors");
  await db.exec(upgrade);
  await db.exec(upgrade);
  await db.exec(migration("20261204141500_hub_short_ticket_protocol"));
  await db.exec(migration("20261204175032_hub_direct_ticket_approval"));

  const rpc = async (action, input) => db.transaction(async tx => {
    await tx.exec("set local role service_role");
    return (await tx.query("select public.hub_auth_operation($1,$2) as result",[action,JSON.stringify(input)])).rows[0].result;
  });
  const operator = await rpc("session",{tokenHash:sessionHash});
  assert.equal(operator.isSupport,true);
  assert.deepEqual(operator.sectors,["Suporte"]);
  const username = "crc.rh@ceoclubhub";
  const ticket = async (category, unit, target=username) => {
    const id = randomUUID();
    await db.query(`insert into public.suporte_tickets(id,sistema,unidade,categoria,etapa,encaminhado_por_id,encaminhado_para_id,aprovador_id,decidido_em,hub_login_alvo)
      values ($1,'cc-one',$2,$3,'em_execucao',$4,$5,$5,now(),$6)`,[id,unit,category,forwarder,approver,target]);
    return id;
  };
  const directDecision = async (eventActor = support, eventAction = "approve") => {
    const id = await ticket("acesso", "salto");
    await db.query(`update public.suporte_tickets set encaminhado_por_id=null,encaminhado_para_id=null,aprovador_id=$2 where id=$1`, [id,support]);
    await db.query(`insert into public.central_suporte_events(ticket_id,action,actor_id,from_stage,to_stage,created_at)
      select id,$2,$3,'triagem','aprovado',decidido_em from public.suporte_tickets where id=$1`, [id,eventAction,eventActor]);
    return id;
  };
  const apps = {avera:{app:"avera",role:"member",units:["casal-odonto-salto"],provision:{kind:"new"}},
    rh:{app:"re-human",role:"rh",units:["salto"],provision:{kind:"new"}}};
  const codeHash = hash();
  const createData = { sessionHash, username, ...fields, sectors:["RH",crc], grants:[apps.avera,apps.rh],
    identityConfirmed:true, purpose:"activate", codeHash };
  const oldRh = "abcd1234-0000-4000-8000-000000000001";
  await db.query("insert into public.suporte_tickets(id,sistema,unidade,categoria,etapa) values ($1,'re-human','salto','ativacao_acesso','novo')",[oldRh]);
  await assert.rejects(rpc("create",{...createData,ticketId:"CCABCD1234"}), {code:"PT403",message:/outro aplicativo/});
  await assert.rejects(rpc("create",{...createData,ticketId:"CC-00000000"}), {code:"PT400",message:/Não encontrei/});
  const pending = await ticket("acesso","salto");
  await db.query("update public.suporte_tickets set etapa='novo' where id=$1",[pending]);
  await assert.rejects(rpc("create",{...createData,ticketId:"CC-"+pending.slice(0,8)}), {code:"PT403",message:/aprovado/});
  await assert.rejects(rpc("create",{...createData,ticketId:await ticket("acesso","sorocaba")}), {code:"PT403"});
  const wrongActor = await directDecision(approver);
  const denied = await directDecision(support,"deny");
  const beforeExecution = await directDecision();
  const staleEvent = await directDecision();
  await db.query("update public.suporte_tickets set etapa='aprovado' where id=$1", [beforeExecution]);
  await db.query("update public.central_suporte_events set created_at=created_at-interval '1 second' where ticket_id=$1", [staleEvent]);
  for (const ticketId of [wrongActor,denied,beforeExecution,staleEvent]) {
    await assert.rejects(rpc("create",{...createData,ticketId}), {code:"PT403",message:/aprovado/});
  }
  const validTicket = await directDecision();
  await assert.rejects(rpc("create",{...createData,ticketId:validTicket,
    grants:[...createData.grants,{app:"lyvra",role:"membro",units:["salto"],provision:{kind:"new",area:"invoices"}}]}), {code:"PT400"});
  const {user} = await rpc("create",{...createData,ticketId:" cc-"+validTicket.slice(0,8)+" "});
  assert.deepEqual(user.sectors,[crc,"RH"]);
  assert.equal(user.sector,crc);
  assert.equal(user.isSupport,false);
  assert.deepEqual(user.grants.map(grant => grant.app),["avera","re-human"]);
  assert.notEqual(user.grants[0].subject,user.grants[1].subject);
  await rpc("set-password",{username,purpose:"activate",codeHash,passwordHash:"fixture"});
  const login = async () => {
    const tokenHash = hash();
    await rpc("login",{username,expectedHash:"fixture",tokenHash});
    return tokenHash;
  };
  const enter = async (app, token) => {
    const codeHash = hash();
    const challenge = "A".repeat(43);
    await rpc("authorize",{app,sessionHash:token,codeHash,challenge});
    const tokenHash = hash();
    return {tokenHash,identity:await rpc("exchange",{app,codeHash,challenge,tokenHash})};
  };
  const userSession = await login();
  const rh = await enter("re-human",userSession);
  const crm = await enter("avera",userSession);
  assert.deepEqual(rh.identity.grant.units,["salto"]);
  assert.deepEqual(crm.identity.grant.units,["casal-odonto-salto"]);
  assert.equal(crm.identity.user.id,rh.identity.user.id);
  assert.equal(rh.identity.user.sector,crc);
  assert.equal(rh.identity.user.sectors,undefined);
  await assert.rejects(enter("central",userSession),{code:"PT403"});
  await assert.rejects(enter("lyvra",userSession),{code:"PT403"});
  await assert.rejects(rpc("users",{sessionHash:userSession}),{code:"PT403"});

  // A single-sector editor sends only the apps visible for its primary selection.
  const change = {...fields,username,sessionHash,enabled:true,grants:[apps.avera]};
  const legacy = await rpc("update-access",{...change,ticketId:await ticket("troca_perfil","salto")});
  assert.deepEqual(legacy.sectors,[crc,"RH"]);
  assert.deepEqual(legacy.grants.map(g=>g.app),["avera","re-human"]);
  assert.equal(legacy.grants.find(g=>g.app==="re-human").subject,rh.identity.grant.subject);
  await assert.rejects(rpc("introspect",{app:"re-human",tokenHash:rh.tokenHash}),{code:"PT401"});

  const second = await login();
  const rhAgain = await enter("re-human",second);
  const revokeTicket = await ticket("troca_perfil","salto");
  await assert.rejects(rpc("update-access",{...change,ticketId:revokeTicket,sectors:[crc],grants:[apps.avera,apps.rh]}),{code:"PT400"});
  const removed = await rpc("update-access",{...change,ticketId:revokeTicket,sectors:[crc]});
  assert.deepEqual(removed.grants.map(g=>g.app),["avera"]);
  assert.deepEqual(removed.sectors,[crc]);
  await assert.rejects(rpc("introspect",{app:"re-human",tokenHash:rhAgain.tokenHash}),{code:"PT401"});
  await assert.rejects(enter("re-human",await login()),{code:"PT403"});

  // Secondary support/management labels alone grant neither applications nor support management.
  const limited = await rpc("update-access",{...change,sectors:[crc,"Suporte"],ticketId:await ticket("troca_perfil","salto")});
  assert.equal(limited.isSupport,false);
  assert.deepEqual(limited.grants.map(g=>g.app),["avera"]);
  const collision = await ticket("troca_perfil","salto");
  const collidingId = collision.slice(0,8) + "-0000-4000-8000-000000000000";
  await db.query("insert into public.suporte_tickets(id,sistema,unidade,categoria,etapa) values ($1,'re-human','salto','ativacao_acesso','novo')",[collidingId]);
  await assert.rejects(rpc("update-access",{...change,ticketId:"CC"+collision.slice(0,8)}),{code:"PT409"});
  await rpc("update-access",{...change,ticketId:collision});
  await assert.rejects(rpc("update-access",{...change,ticketId:collision}),{code:"PT409"});
});
