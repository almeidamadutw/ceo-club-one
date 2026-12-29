const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {PGlite} = require("@electric-sql/pglite");

test("Métricas • visão individual, liderança, gestão, CEO, suporte e isolamento de empresa", async t => {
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
  const detail=readFileSync(require.resolve("../supabase/migrations/20261228135500_hub_activity_areas.sql"),"utf8");
  await db.exec(`
    create schema auth;
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.actor',true),'')::uuid$$;
    alter table public.profiles add column role text,add column status text default 'Ativo',add column excluido_em timestamptz;
    insert into public.profiles (id,role) values(uid(3),'financeiro'),(uid(5),'mentorado'),(uid(8),'mentor'),(uid(1),'suporte');
    alter table public.financeiro_cobrancas_historico add column status_novo text;
    update public.financeiro_cobrancas_historico set status_novo='Pago';
    create table public.agenda_eventos(criado_por uuid,created_at timestamptz,data date,horario time,status text,observacao text);
    create table public.biblioteca_arquivos(criado_por uuid,created_at timestamptz);
    create table public.biblioteca_pastas(criada_por uuid,created_at timestamptz);
    create table public.modulos(criado_por uuid,created_at timestamptz);
    create table public.simulados(criado_por uuid,created_at timestamptz);
    create table public.simulado_respostas(feedback_mentor text);
    create table public.simulado_tentativas(corrigido_em timestamptz);
    create table public.modulo_liberacoes_mentorados(liberado boolean);
    create table public.modulo_atividades_mentorados(atividade text);
    create table public.aulas(titulo text);
    create table public.materiais_aula(nome text);
    insert into public.biblioteca_pastas values(uid(3),'2026-12-10T11:00Z'),(uid(8),'2026-12-10T11:00Z'),(uid(1),'2026-12-10T11:00Z');
  `);
  await db.exec(detail);
  await db.exec(detail);
  assert.equal((await db.query("select * from hub_private.mentoria_activity")).rows.length,2);
  await db.exec(`
    select set_config('test.actor',uid(5)::text,false);
    insert into public.aulas values('Aluno');
    select set_config('test.actor',uid(1)::text,false);
    insert into public.aulas values('Teste');
    select set_config('test.actor',uid(3)::text,false);
    insert into public.agenda_eventos values(uid(3),now(),'2026-12-10','13:00','aberto','Texto reservado');
    update public.agenda_eventos set horario='16:00';
    update public.agenda_eventos set horario=horario;
    insert into public.modulo_liberacoes_mentorados values(true),(true),(true);
    update hub_private.mentoria_activity set created_at='2026-12-22T16:00Z' where transaction_id is not null;
    reset test.actor;
  `);
  assert.equal((await db.query("select * from hub_private.mentoria_activity")).rows.length,5);
  await assert.rejects(db.exec("set role authenticated; select * from hub_private.mentoria_activity"));
  await db.exec("reset role");
  await db.exec(`
    create table observed_metrics(actor text, app text);
    create function hub_private.audit_touch(text,jsonb,text) returns void language sql as $$
      insert into public.observed_metrics values ($1,$3)
    $$;
  `);
  await db.exec(readFileSync(require.resolve("../supabase/migrations/20261228150100_hub_audit_metrics.sql"),"utf8"));
  const personal=readFileSync(require.resolve("../supabase/migrations/20261229132000_hub_personal_metrics.sql"),"utf8");
  await db.exec(personal);
  await db.exec(personal);
  await db.query("select public.hub_metrics_context('1',null,null)");
  const menu=async actor=>(await db.query("select public.hub_metrics_context($1,null,null) as result",[actor])).rows[0].result;
  const shortcut=await menu('4');
  assert.equal(shortcut.access,'self');
  assert.deepEqual(Object.keys(shortcut).sort(),['access','checkedAt','expiresAt']);
  assert.equal((await db.query("select * from observed_metrics")).rows.length,0);
  const plan=async (actor=null,native=null,role='service_role')=>db.transaction(async tx=>{
    await tx.exec("set local role "+role);
    return (await tx.query("select public.hub_metrics_context($1,$2,'2026-12-01') as plan",[actor,native])).rows[0].plan;
  });
  const names=plan=>[...new Set(plan.roster.map(row=>row.name))].sort();
  for(const account of ['8','9','12']) await assert.rejects(plan(account),{code:'PT403'});
  for(const role of ['anon','authenticated']) await assert.rejects(plan('1',null,role),{code:'42501'});
  await assert.rejects(plan(null,null),{code:'PT401'});
  await assert.rejects(plan('4','50'),{code:'PT401'});
  assert.deepEqual(names(await plan('2')),['Pessoa 2','Pessoa 6']);
  assert.deepEqual((await db.query("select * from observed_metrics")).rows,[{actor:"2",app:"metricas"}]);
  async function own(id) {
    const result=await plan(id);
    assert.equal(result.access,'self');
    assert.deepEqual(names(result),['Pessoa '+id]);
    assert.ok(result.roster.every(item=>item.account===result.actor));
    assert.equal(result.expiresAt,null);
    return result;
  }
  const individual=await own('4');
  assert.deepEqual(individual.roster.map(m=>m.app),['central','lyvra']);
  assert.deepEqual(individual.events.map(m=>m.action),['Chamado aberto']);
  assert.deepEqual((await own('6')).events,[]);
  await own('7'); // A local title does not imply the verified CEO identity.
  await own('10');
  const manager=await plan('3');
  assert.equal(manager.access,'manager');
  assert.deepEqual(names(manager),['Pessoa 10','Pessoa 11','Pessoa 2','Pessoa 3','Pessoa 4','Pessoa 6']);
  assert.equal(manager.events.length,6);
  assert.deepEqual(manager.events.filter(e=>e.area==='Agenda').map(e=>e.action).sort(),['Compromisso criado','Compromisso reagendado']);
  assert.equal(manager.events.find(e=>e.area==='Cobranças').outcome,'pagamento');
  assert.equal(manager.events.find(e=>e.area==='Cobranças').day,'2026-12-31');
  assert.equal(manager.events.find(e=>e.area==='Biblioteca').count,1);
  assert.equal(manager.events.find(e=>e.area==='Chamados').day,'2026-12-13');
  assert.equal(manager.events.find(e=>e.area==='Acompanhamento').count,1);
  assert.doesNotMatch(JSON.stringify(manager.events),/reservado|Aluno|Teste/);
  assert.deepEqual((await plan('2')).events,[]);
  await own('11');
  await db.exec("insert into hub_private.metric_interim_managers values(uid(11),uid(11),now()+interval '1 day')");
  const temporary=await plan('11');
  assert.equal(temporary.access,'manager');
  assert.ok(Date.parse(temporary.expiresAt)>Date.parse(temporary.checkedAt));
  assert.ok(names(temporary).includes('Pessoa 4') && !names(temporary).includes('Pessoa 5'));
  await db.exec("update hub_private.grants set role='operator' where account_id=uid(11)");
  await own('11');
  await db.exec("update hub_private.grants set role='admin' where account_id=uid(11); update hub_private.metric_interim_managers set expires_at=now()");
  await own('11');
  const support=await plan('1');
  assert.equal(support.access,'support');
  assert.equal(names(support).length,8);
  assert.equal((await plan(null,'50')).access,'ceo');
  await db.exec("update public.central_suporte_approvers set profile_id=uid(51)");
  await assert.rejects(plan(null,'50'),{code:'PT403'});
  await assert.rejects(plan(null,'51'),{code:'PT403'});
  await db.exec("delete from hub_private.grants where role='gestora'");
  assert.deepEqual((await own('3')).roster.map(m=>m.app),['mentoria']);
  await db.exec(`
    insert into hub_private.grants values
      (uid(6),'nezva','operator',uid(66),'{casal-odonto-salto,casal-odonto-sorocaba}'),
      (uid(5),'nezva','operator',uid(55),'{casal-odonto-salto}'),
      (uid(5),'central','requester',uid(55),'{salto}');
    update hub_private.accounts set display_name='Pessoa 6' where id=uid(5);
    insert into public.central_suporte_events values (uid(55),uid(44),'2026-12-13T12:00Z','reply');
  `);
  const multiple=await own('6');
  assert.deepEqual(multiple.roster.map(m=>m.app+'-'+m.unit),['avera-salto','nezva-salto','nezva-sorocaba']);
  assert.notEqual(multiple.roster[0].subject,multiple.roster[1].subject);
  assert.equal(multiple.events.length,0);
  assert.deepEqual((await own('4')).events.map(m=>m.action),['Chamado aberto']);
  await db.exec("delete from hub_private.grants where account_id=uid(6)");
  await assert.rejects(plan('6'),{code:'PT403'});
  await assert.rejects(menu('6'),{code:'PT403'});
});
