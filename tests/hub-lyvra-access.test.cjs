"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { PGlite } = require("@electric-sql/pglite");
const { claimLyvraAccount } = require("../lib/lyvra-access");
const redemption = require("../api/lyvra-credential");

const actor = "e3a450b5-a4ec-4eb1-99e7-48219a607802";
const ticket = "ff1ef5c7-b146-4f12-9fab-087fcbe3b134";
const operation = "d97091e0-6f07-4c30-b3ab-bfdac6d767dc";
const migration = readFileSync(resolve(__dirname, "../supabase/migrations/20261206214500_hub_app_ticket_logins.sql"), "utf8");

test("LYVRA rejects incomplete proof and unsupported role before reaching the database", async () => {
  const verified = { username: "Exemplo@lyvrafinanceiro", ticketId: ticket, identityConfirmed: true, recoveryUnit: "salto" };
  const context = { subject: actor, units: ["salto", "sorocaba"] };
  await assert.rejects(claimLyvraAccount("account-recover", { ...verified, identityConfirmed: false }, context), {status:400});
  await assert.rejects(claimLyvraAccount("account-invite", {
    ...verified, fullName:"Exemplo de teste", role:"suporte", units:["salto"], area:"collections"
  }, context), {status:400});
  await assert.rejects(claimLyvraAccount("account-invite", {
    ...verified, fullName:"Exemplo de teste", role:"membro", units:["sorocaba"], area:"collections"
  }, context), {status:400});
});

test("Central binds LYVRA account writes and STERYA ticket logins to the approved identity and scope", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema private;
    create table private.central_suporte_rate(expires_at timestamptz);
    create function private.central_suporte_bump_rate(text, int) returns text language sql as $$ select $1 $$;
    create table public.profiles(id uuid primary key, nome text, email text, role text);
    insert into public.profiles values ('${actor}', 'Teste', 'suporte@example.test','suporte');
    insert into public.profiles values ('${ticket}', 'Solicitante', 'outro@example.test','mentorado');
    create function public.central_suporte_role(uuid) returns text language sql as $$
      select case when $1='${actor}' then 'support' when $1='${ticket}' then 'requester' end
    $$;
    create table public.suporte_tickets(
      id uuid default gen_random_uuid() primary key, usuario_id uuid, nome_usuario text, email_usuario text,
      tipo_usuario text, role_usuario text, sistema text, unidade text, categoria text, prioridade text, status text,
      assunto text, mensagem text, origem text, identidade_verificada boolean, central_idempotencia uuid, login_alvo text,
      etapa text, aprovador_id uuid, decidido_em timestamptz
    );
    create table private.operations(id uuid primary key, ticket_id uuid, resource text);
    create function public.central_support_admin_claim(uuid,uuid,uuid,text,text,text,text) returns void language plpgsql as $$
    begin
      if not exists (select from public.suporte_tickets where id=$2 and sistema=$4 and unidade=$5
          and etapa='em_execucao' and decidido_em is not null and aprovador_id is not null and
          ($6='account.code' and categoria in ('acesso','ativacao_acesso','alteracao_senha','codigo')
           or $6='account.create' and categoria in ('acesso','ativacao_acesso'))) then
        raise exception using errcode='PT403',message='Chamado pendente';
      end if;
      insert into private.operations values ($1,$2,$7);
    end
    $$;
    insert into public.suporte_tickets(id,sistema,unidade,categoria,login_alvo)
      values ('${ticket}','lyrva','salto','alteracao_senha','exemplo@lyvrafinanceiro');
  `);
  await db.exec(migration);
  const claim = (login, units, by = actor) => db.query(
    "select public.hub_claim_lyvra_legacy_account($1,$2,$3,'account.code',$4,$5) permitted",
    [operation, ticket, by, login, units]);
  await assert.rejects(claim("exemplo@lyvrafinanceiro", ["salto"]), {code:"PT403"});
  await db.query("update public.suporte_tickets set etapa='em_execucao', aprovador_id=$1, decidido_em=now() where id=$2", [actor, ticket]);
  await assert.rejects(claim("exemplo@lyvrafinanceiro", ["salto"], ticket), {code:"PT403"});
  await assert.rejects(claim("outrapessoa@lyvrafinanceiro", ["salto"]), {code:"PT403"});
  await assert.rejects(claim("exemplo@lyvrafinanceiro", ["sorocaba"]), {code:"PT403"});
  assert.deepEqual((await claim("exemplo@lyvrafinanceiro", ["salto"])).rows[0].permitted, ["salto"]);
  const create = (system, unit, login) => db.query(
    "select public.central_suporte_create(null,$1,$2,'alteracao_senha','Assunto','Uma solicitação','Nome','teste@example.test',$3,null,$4) id",
    [system, unit, "a".repeat(64), login]);
  await assert.rejects(create("sterya", "outra", "exemplo@cpe.ceoclub"), {code:"PT400"});
  await assert.rejects(create("lyrva", "salto", "exemplo@cpe.ceoclub"), {code:"PT400"});
  const created = (await create("sterya", "salto", "exemplo@ceoclubcpe")).rows[0].id;
  assert.equal((await db.query("select login_alvo from public.suporte_tickets where id=$1",[created])).rows[0].login_alvo,"exemplo@cpe.ceoclub");
  const signed = (await db.query(
    "select public.central_suporte_create($1,'lyrva','salto','alteracao_senha','Assunto','Uma solicitação',null,null,null,null,'exemplo@lyvrafinanceiro') id",
    [ticket])).rows[0].id;
  const nativeTarget = (await db.query("select login_alvo,identidade_verificada from public.suporte_tickets where id=$1",[signed])).rows[0];
  assert.deepEqual(nativeTarget,{login_alvo:"exemplo@lyvrafinanceiro",identidade_verificada:false});
  assert.equal((await db.query("select has_function_privilege('anon','public.hub_claim_lyvra_legacy_account(uuid,uuid,uuid,text,text,text[])','execute') ok")).rows[0].ok,false);
});

test("LYVRA code completion sends only scoped verification and returns only confirmation", async (t) => {
  const origin = "https://hub.example.test";
  const oldOrigin = process.env.HUB_ORIGIN;
  process.env.HUB_ORIGIN = origin;
  const fetchBefore = global.fetch;
  t.after(() => {
    global.fetch = fetchBefore;
    if (oldOrigin === undefined) delete process.env.HUB_ORIGIN; else process.env.HUB_ORIGIN = oldOrigin;
  });
  let requests = 0;
  global.fetch = async (url, options) => {
    requests += 1;
    assert.match(url, /^https:\/\/mzungwfjrhauyirmjvxi\.supabase\.co\/functions\/v1\/access-auth$/);
    assert.deepEqual(JSON.parse(options.body), {
      action:"verify", username:"exemplo", code:"12345678", password:"teste-fixture", type:"recovery",
    });
    return Response.json({ok:true, unexpectedSession:"fixture"});
  };
  const req = {
    method:"POST", headers:{host:"hub.example.test", origin, "content-type":"application/json"},
    body:{username:"exemplo@lyvrafinanceiro", code:"12345678", password:"teste-fixture", type:"recovery"},
  };
  const send = async request => {
    const result = {setHeader(){}, status(status){this.statusCode=status;return this;},json(body){this.body=body;return this;}};
    await redemption(request, result);
    return result;
  };
  assert.equal((await send({...req,headers:{...req.headers,origin:"https://other.example.test"}})).statusCode,403);
  assert.equal((await send({...req,body:{...req.body,action:"login"}})).statusCode,400);
  assert.deepEqual((await send(req)).body,{ok:true});
  assert.equal(requests,1);
});
