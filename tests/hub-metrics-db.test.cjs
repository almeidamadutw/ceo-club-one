const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {PGlite} = require("@electric-sql/pglite");

test("Métricas • liderança, gestão, identidade única da CEO, suporte e isolamento de empresa", async t => {
  const db=await PGlite.create();
  t.after(()=>db.close());
  const migration=readFileSync(require.resolve("../supabase/migrations/20261223142314_hub_team_metrics.sql"),"utf8");
  await db.exec(`
    create role service_role bypassrls; create role anon; create role authenticated;
    create schema hub_private; create schema vault;
    create table vault.decrypted_secrets(id uuid, decrypted_secret text);
    create table public.profiles(id uuid primary key);
    create table public.central_suporte_approvers(singleton boolean primary key,profile_id uuid);
    create table public.central_suporte_events(actor_id uuid,ticket_id uuid,created_at timestamptz,action text);
    create table public.suporte_tickets(id uuid,unidade text,hub_branch_id uuid,hub_company_id uuid);
    create table public.financeiro_cobrancas_historico(alterado_por uuid,created_at timestamptz,acao text,origem text);
    create table hub_private.accounts(id uuid primary key,company_id uuid,display_name text,sectors text[],enabled boolean,is_support boolean);
    create table hub_private.grants(account_id uuid,app text,role text,subject uuid,units text[]);
    create table hub_private.company_branches(id uuid,name text,legacy_unit text,company_id uuid);
    create table hub_private.company_branch_app_units(branch_id uuid,app text,unit_alias text);
    create table hub_private.legacy_directory_connections(app text,api_key text,secret_id uuid);
    create function public.uid(i int) returns uuid language sql as $$select md5(i::text)::uuid$$;
    insert into public.profiles values(uid(50)),(uid(51));
    insert into public.central_suporte_approvers values(true,uid(50));
    create function public.central_suporte_role(uuid) returns text language sql as $$
      select 'approver'::text from public.central_suporte_approvers where profile_id=$1 $$;
    create function hub_private.current_account(text) returns uuid language sql as $$select public.uid($1::int)$$;
    create function hub_private.profile(uuid) returns jsonb language sql as $$select jsonb_build_object('isSupport',$1=public.uid(1))$$;
    create function hub_private.mentoria_actor_for_token(text) returns table(subject uuid,role text) language sql as
      $$select public.uid($1::int), public.central_suporte_role(public.uid($1::int))$$;
    create function hub_private.sector_allows(text[],text) returns boolean language sql as $$select $2=any($1)$$;
    create function hub_private.ticket_unit(text,text) returns text language sql as $$select replace($2,'casal-odonto-','')$$;
    insert into hub_private.company_branches values(uid(20),'Salto','salto',uid(30)),(uid(21),'Sorocaba','sorocaba',uid(30));
    insert into hub_private.company_branch_app_units values(uid(20),'sterya','lab-uuid');
    insert into hub_private.accounts select uid(i),uid(case when i=9 then 31 else 30 end),'Pessoa '||i,
      array['avera','lyvra','sterya','mentoria','central','nezva'],i<>8,i=1 from generate_series(1,11) i;
    insert into hub_private.grants values
      (uid(1),'lyvra','membro',uid(1),'{salto}'),(uid(2),'avera','leader',uid(2),'{casal-odonto-salto}'),
      (uid(3),'lyvra','gestora',uid(3),'{salto}'),(uid(3),'mentoria','financeiro',uid(3),'{mentoria}'),
      (uid(4),'lyvra','membro',uid(4),'{salto}'),(uid(4),'central','requester',uid(4),'{salto}'),
      (uid(5),'avera','member',uid(5),'{casal-odonto-sorocaba}'),(uid(6),'avera','member',uid(6),'{casal-odonto-salto}'),
      (uid(7),'lyvra','ceo',uid(7),'{sorocaba}'),(uid(8),'lyvra','gestora',uid(8),'{salto}'),
      (uid(9),'lyvra','gestora',uid(9),'{salto}'),(uid(10),'sterya','equipe',uid(10),'{lab-uuid}'),
      (uid(11),'nezva','admin',uid(11),'{casal-odonto-salto}');
    insert into public.financeiro_cobrancas_historico values
      (uid(3),'2027-01-01T02:59Z','atualizado','gestao'),(uid(3),'2027-01-01T03:00Z','criado','gestao'),
      (uid(3),'2026-12-05T12:00Z','criado','robot');
    insert into public.suporte_tickets values(uid(44),'salto',null,uid(30));
    insert into public.central_suporte_events values(uid(4),uid(44),'2026-12-13T12:00Z','created');
  `);
  await db.exec(migration); await db.exec(migration);
  const interim=readFileSync(require.resolve("../supabase/migrations/20261223142431_hub_interim_manager.sql"),"utf8");
  await db.exec(interim); await db.exec(interim);
  const plan=async (actor=null,native=null,role='service_role')=>db.transaction(async tx=>{
    await tx.exec("set local role "+role);
    return (await tx.query("select public.hub_metrics_context($1,$2,'2026-12-01') as plan",[actor,native])).rows[0].plan;
  });
  const names=plan=>[...new Set(plan.roster.map(row=>row.name))].sort();
  for(const account of ['4','7','8','9']) await assert.rejects(plan(account),{code:'PT403'});
  for(const role of ['anon','authenticated']) await assert.rejects(plan('1',null,role),{code:'42501'});
  await assert.rejects(plan(null,null),{code:'PT401'});
  await assert.rejects(plan('4','50'),{code:'PT401'});
  assert.deepEqual(names(await plan('2')),['Pessoa 2','Pessoa 6']);
  const manager=await plan('3');
  assert.equal(manager.access,'manager');
  assert.deepEqual(names(manager),['Pessoa 10','Pessoa 11','Pessoa 2','Pessoa 3','Pessoa 4','Pessoa 6']);
  assert.deepEqual(manager.events.map(e=>e.day).sort(),['2026-12-13','2026-12-31']);
  await assert.rejects(plan('11'),{code:'PT403'});
  await db.exec("insert into hub_private.metric_interim_managers values(uid(11),uid(11),now()+interval '1 day')");
  const temporary=await plan('11');
  assert.equal(temporary.access,'manager');
  assert.ok(Date.parse(temporary.expiresAt)>Date.parse(temporary.checkedAt));
  assert.ok(names(temporary).includes('Pessoa 4') && !names(temporary).includes('Pessoa 5'));
  await db.exec("update hub_private.grants set role='operator' where account_id=uid(11)");
  await assert.rejects(plan('11'),{code:'PT403'});
  await db.exec("update hub_private.grants set role='admin' where account_id=uid(11); update hub_private.metric_interim_managers set expires_at=now()");
  await assert.rejects(plan('11'),{code:'PT403'});
  const support=await plan('1');
  assert.equal(support.access,'support');
  assert.equal(names(support).length,8);
  assert.equal((await plan(null,'50')).access,'ceo');
  await db.exec("update public.central_suporte_approvers set profile_id=uid(51)");
  await assert.rejects(plan(null,'50'),{code:'PT403'});
  await assert.rejects(plan(null,'51'),{code:'PT403'});
  await db.exec("delete from hub_private.grants where role='gestora'");
  await assert.rejects(plan('3'),{code:'PT403'});
});
