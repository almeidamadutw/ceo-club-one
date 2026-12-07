"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { PGlite } = require("@electric-sql/pglite");

test("Mentoria exposes the native history and enforces the individual adjustment permission and actor", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema hub_private;
    create schema auth;
    create table auth.sessions(id uuid primary key, user_id uuid not null, not_after timestamptz);
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table hub_private.accounts(id uuid primary key, session text, is_support boolean);
    create table hub_private.sessions(token_hash text primary key);
    create table hub_private.central_ticket_sessions(local_hash text primary key, session_hash text, subject uuid, role text, expires_at timestamptz);
    create function hub_private.central_ticket_actor(text) returns table(subject uuid, role text, expires_at timestamptz)
      language sql stable as $$select null::uuid, null::text, null::timestamptz where false$$;
    grant usage on schema hub_private to service_role;
    grant select on hub_private.central_ticket_sessions to service_role;
    create table hub_private.grants(account_id uuid, subject uuid, app text, role text, units text[]);
    create function hub_private.current_account(session text) returns uuid language plpgsql as $$
      declare account uuid;
      begin
        select id into account from hub_private.accounts a where a.session=$1;
        if account is null then raise exception using errcode='PT401', message='Sessão expirou'; end if;
        return account;
      end
    $$;
    create function hub_private.profile(account uuid) returns jsonb language sql as
      $$select jsonb_build_object('isSupport',is_support) from hub_private.accounts a where a.id=$1$$;
    create table public.profiles(id uuid primary key, nome text, email text, codigo_inscricao text, excluido_em timestamptz,
      role text, can_adjust boolean, acesso_suporte boolean, fixture_ticket_role text);
    create function public.central_suporte_role(uuid) returns text language sql stable as
      $$select coalesce(p.fixture_ticket_role,'requester') from public.profiles p where p.id=$1 and p.excluido_em is null$$;
    create table public.suporte_logs(id uuid primary key, suporte_nome text, suporte_email text, acao text, entidade text,
      entidade_id uuid, descricao text, created_at timestamptz default now(), metadata jsonb);
    create table public.financeiro_cobrancas(id uuid primary key, mentorado_id uuid, titulo text, status text,
      data_vencimento date, data_pagamento date, forma_pagamento text, parcela_atual integer, valor_parcela numeric,
      updated_at timestamptz default now());
    create function public.financeiro_listar_cobrancas_suporte() returns setof public.financeiro_cobrancas
      language plpgsql as $$
      begin
        if auth.uid() is null then raise exception 'Missing native actor'; end if;
        return query select * from public.financeiro_cobrancas;
      end
      $$;
    create function public.financeiro_listar_historico_suporte(integer) returns table(id uuid, created_at timestamptz)
      language sql as $$select null::uuid, null::timestamptz where false$$;
    create function public.pode_ajustar_financeiro() returns boolean language sql as
      $$select exists(select 1 from public.profiles where id=auth.uid() and can_adjust)$$;
    create table public.financeiro_ajustes_administrativos(id uuid primary key not null default gen_random_uuid(),
      cobranca_id uuid, data_vencimento date, data_pagamento date, forma_pagamento text, status text, motivo text, solicitado_por uuid);
    create function public.fixture_verify_adjustment() returns trigger language plpgsql as $$
      begin
        if auth.uid() is distinct from new.solicitado_por then raise exception 'Invalid native actor'; end if;
        update public.financeiro_cobrancas set status=new.status, updated_at=clock_timestamp() where id=new.cobranca_id;
        return new;
      end
      $$;
    create trigger apply_adjustment before insert on public.financeiro_ajustes_administrativos
    for each row execute function public.fixture_verify_adjustment();
  `);
  const sql = readFileSync(require.resolve("../supabase/migrations/20261204182216_hub_mentoria_support.sql"), "utf8");
  await db.exec(sql);
  await db.exec(sql);
  await db.exec(readFileSync(require.resolve("../supabase/migrations/20261204183700_hub_biblioteca_requests.sql"), "utf8"));
  const nativeSql = readFileSync(require.resolve("../supabase/migrations/20261206233000_hub_mentoria_native_session.sql"), "utf8");
  await db.exec(nativeSql);
  await db.exec(nativeSql);
  async function seed(session, support, canAdjust) {
    const account = randomUUID();
    const actor = randomUUID();
    await db.query("insert into hub_private.accounts values ($1,$2,$3)", [account,session,support]);
    await db.query("insert into hub_private.grants values ($1,$2,'central','support',array['mentoria'])", [account, actor]);
    await db.query("insert into public.profiles(id,role,can_adjust) values ($1,'suporte',$2)", [actor,canAdjust]);
    return actor;
  }
  const authorizedActor = await seed("allowed", true, true);
  const readOnlyActor = await seed("read-only", true, false);
  await seed("no-support", false, true);
  const mentored = randomUUID(), charge = randomUUID();
  await db.query("insert into public.profiles(id,nome,role) values ($1,'Mentorado de teste','mentorado')", [mentored]);
  await db.query(`insert into public.financeiro_cobrancas(id,mentorado_id,titulo,status,data_vencimento,parcela_atual,valor_parcela)
    values ($1,$2,'Mensalidade','Pendente','2026-12-04',1,100.00)`, [charge,mentored]);
  await db.query("insert into public.suporte_logs(id,acao,descricao,metadata) values ($1,'atualizacao_usuario','Evento de teste',$2)",
    [randomUUID(),JSON.stringify({private: "exclude"})]);
  function invoke(session, action, input = {}) {
    return db.transaction(async tx => {
      await tx.exec("set local role service_role");
      return (await tx.query("select public.hub_mentoria_support($1,$2,$3) as result", [session,action,input])).rows[0].result;
    });
  }
  await assert.rejects(invoke("expired", "logs"), {code: "PT401"});
  await assert.rejects(invoke("no-support", "logs"), {code: "PT403"});
  assert.equal((await invoke("allowed","logs")).logs[0].metadata,undefined);
  const readOnly = await invoke("read-only","finance");
  assert.equal(readOnly.canAdjust,false);
  assert.equal(readOnly.charges[0].mentorado_nome,"Mentorado de teste");
  const data = await invoke("allowed","finance");
  assert.equal(data.canAdjust,true);
  const adjustment = {id:charge, version:data.charges[0].updated_at, status:"Pago", paymentMethod:"Pix",
    dueDate:"2026-12-04", paidDate:"2026-12-03", reason:"Correção autorizada para o teste.", actor:readOnlyActor};
  await assert.rejects(invoke("read-only","finance-adjust",adjustment),{code:"PT403"});
  await assert.rejects(invoke("allowed","finance-adjust",{...adjustment,paidDate:"2026-13-03"}),{code:"PT400"});
  assert.ok((await invoke("allowed","finance-adjust",adjustment)).id);
  await assert.rejects(invoke("allowed","finance-adjust",adjustment),{code:"PT409"});
  const stored = (await db.query("select solicitado_por,motivo from public.financeiro_ajustes_administrativos")).rows;
  assert.deepEqual(stored,[{solicitado_por:authorizedActor,motivo:adjustment.reason}]);
  const acl = (await db.query(`select
    has_function_privilege('anon','public.hub_mentoria_support(text,text,jsonb)','execute') as anon,
    has_function_privilege('authenticated','public.hub_mentoria_support(text,text,jsonb)','execute') as authenticated,
    has_function_privilege('service_role','public.hub_mentoria_support(text,text,jsonb)','execute') as service`)).rows[0];
  assert.deepEqual(acl,{anon:false,authenticated:false,service:true});

  const aux = randomUUID(), approver = randomUUID();
  const auxSession = randomUUID(), approverSession = randomUUID();
  await db.query(`insert into public.profiles(id,role,acesso_suporte,fixture_ticket_role)
    values ($1,'financeiro',true,'requester'),($2,'mentor',false,'approver')`,[aux,approver]);
  await db.query("insert into auth.sessions values ($1,$2,null),($3,$4,null)",[auxSession,aux,approverSession,approver]);
  function native(name,args) {
    return db.transaction(async tx => {
      await tx.exec("set local role service_role");
      return (await tx.query("select public." + name + "(" + args.map((_,i)=>"$" + (i+1)).join(",") + ") as result",args)).rows[0].result;
    });
  }
  const expiry = new Date(Date.now() + 3600000).toISOString();
  const code = "1".repeat(64), challenge = "2".repeat(64), nativeToken = "3".repeat(64);
  await assert.rejects(native("hub_issue_mentoria_requester_entry",[auxSession,approver,expiry,code,challenge]),{code:"PT401"});
  await native("hub_issue_mentoria_requester_entry",[auxSession,aux,expiry,code,challenge]);
  await assert.rejects(native("hub_exchange_mentoria_requester_entry",[code,"4".repeat(64),nativeToken]),{code:"PT401"});
  await native("hub_exchange_mentoria_requester_entry",[code,challenge,nativeToken]);
  await assert.rejects(native("hub_exchange_mentoria_requester_entry",[code,challenge,"4".repeat(64)]),{code:"PT401"});
  assert.deepEqual(await native("hub_resolve_central_ticket_session",[nativeToken]),
    {userId:aux,role:"requester",canOperateMentoria:true});
  assert.equal((await native("hub_mentoria_legacy_support",[nativeToken,"finance",{}])).canAdjust,false);
  await assert.rejects(native("hub_mentoria_legacy_support",[nativeToken,"finance-adjust",adjustment]),{code:"PT403"});
  const fileKey = "5".repeat(64);
  assert.equal(await native("hub_issue_mentoria_biblioteca_request",[nativeToken,fileKey,"files","GET"]),true);
  assert.equal(await native("hub_consume_biblioteca_request",[fileKey,"files","GET"]),aux);
  await assert.rejects(native("hub_consume_biblioteca_request",[fileKey,"files","GET"]),{code:"PT401"});
  const approverCode = "6".repeat(64), approverToken = "7".repeat(64);
  await native("hub_issue_mentoria_requester_entry",[approverSession,approver,expiry,approverCode,challenge]);
  await native("hub_exchange_mentoria_requester_entry",[approverCode,challenge,approverToken]);
  assert.deepEqual(await native("hub_resolve_mentoria_requester_session",[approverToken]),
    {userId:approver,role:"approver",canOperateMentoria:false});
  await assert.rejects(native("hub_mentoria_legacy_support",[approverToken,"logs",{}]),{code:"PT403"});
  await db.query("delete from auth.sessions where id=$1",[auxSession]);
  await assert.rejects(native("hub_resolve_mentoria_requester_session",[nativeToken]),{code:"PT401"});
});
