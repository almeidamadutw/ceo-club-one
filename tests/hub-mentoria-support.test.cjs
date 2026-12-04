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
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table hub_private.accounts(id uuid primary key, session text, is_support boolean);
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
      role text, can_adjust boolean);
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
});
