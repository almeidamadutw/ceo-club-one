"use strict";

const assert = require("node:assert/strict");
const { randomUUID, randomBytes } = require("node:crypto");
const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const hub = require("../api/hub");
const { digest, codeHash: activationHash } = require("../lib/hub-auth");
const { PGlite } = require("@electric-sql/pglite");

const pilot = "f66543ea-8f46-4a91-a2dc-f85df7b24f94";
const migration = name => readFileSync(require.resolve("../supabase/migrations/" + name + ".sql"), "utf8");
const hash = () => randomBytes(32).toString("hex");
const owner = {name:"Nome da Pessoa",taxId:"123.456.789-00",phone:"11999999999",role:"Sócia"};
const fields = {
  legalName:"Empresa Simulada",tradingName:"Nome da Rede",taxId:"AB.C12.DE3/AB45-99",
  address:{street:"Rua da Testagem",city:"São Paulo",state:"SP"},owners:[owner,{name:"Empresa Sócia",taxId:"12345678900000"}],
  units:[{name:"Unidade Centro",address:{city:"São Paulo",state:"SP"},manager:{name:"Gestora Simulada",email:"gerencia@example.com"}}],
};

test("company onboarding scopes tickets and accounts without exposing private data or granting disconnected apps", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  const support = randomUUID(), approver = randomUUID(), forwarder = randomUUID(), session = hash();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public.support_ids(id uuid primary key);
    create table public.profiles(id uuid primary key,nome text,email text);
    create function public.central_suporte_role(uuid) returns text language sql as
      $$ select 'support'::text from public.support_ids where id=$1 $$;
    grant select on public.support_ids to service_role;
    create table public.suporte_tickets(id uuid primary key default gen_random_uuid(),sistema text,unidade text,categoria text,etapa text,
      encaminhado_por_id uuid,encaminhado_para_id uuid,encaminhado_em timestamptz,aprovador_id uuid,decidido_em timestamptz,
      central_idempotencia uuid unique);
    create table public.central_suporte_events(ticket_id uuid,action text,actor_id uuid,from_stage text,to_stage text,created_at timestamptz);
    create schema private;
    create table private.central_support_admin_operations(
      id uuid primary key,ticket_id uuid not null,actor_id uuid not null,action text not null,resource text not null,status text not null default 'pending'
    );
    create function public.central_support_admin_claim(p_id uuid,p_ticket_id uuid,p_actor_id uuid,p_system text,p_unit text,p_action text,p_resource text)
    returns void language plpgsql security definer set search_path='' as $$
    declare
      locked public.suporte_tickets%rowtype;
      allowed text[] := case p_action
        when 'account.create' then array['acesso','ativacao_acesso']
        when 'account.update' then array['acesso','ativacao_acesso','desativacao_acesso','troca_perfil']
        when 'account.code' then array['codigo','alteracao_senha','ativacao_acesso','acesso']
      end;
    begin
      if public.central_suporte_role(p_actor_id) is distinct from 'support' then raise exception using errcode='PT403'; end if;
      if allowed is null or p_resource is null or length(p_resource)>180 then raise exception using errcode='PT400'; end if;
      select * into locked from public.suporte_tickets where id=p_ticket_id for update;
      if not found or locked.sistema is distinct from p_system or locked.unidade is distinct from p_unit
        or locked.etapa is distinct from 'em_execucao' or locked.aprovador_id is null or locked.decidido_em is null
        or not coalesce(locked.categoria=any(allowed),false)
      then raise exception using errcode='PT403'; end if;
      insert into private.central_support_admin_operations (id,ticket_id,actor_id,action,resource)
        values (p_id,p_ticket_id,p_actor_id,p_action,p_resource);
    end;
    $$;
    create function public.central_support_admin_finish(p_id uuid,p_actor_id uuid,p_status text)
    returns boolean language plpgsql security definer set search_path='' as $$
    begin
      update private.central_support_admin_operations set status=p_status where id=p_id and actor_id=p_actor_id and status='pending';
      return found;
    end;
    $$;
    create function public.central_suporte_create(uuid,text,text,text,text,text,text,text,text,uuid,text) returns uuid
      language sql as $$ insert into public.suporte_tickets(sistema,unidade,categoria,etapa,central_idempotencia)
        values ($2,$3,$4,'novo',$10)
        on conflict (central_idempotencia) do update set central_idempotencia=excluded.central_idempotencia returning id $$;
  `);
  for (const name of ["20261203144500_hub_access","20261203174947_hub_ticket_access","20261203180312_hub_native_provisioning",
    "20261203180654_hub_ticket_unit_scope","20261204132203_hub_multiple_sectors","20261204141500_hub_short_ticket_protocol",
    "20261204175032_hub_direct_ticket_approval","20261207144305_hub_company_directory"]) await db.exec(migration(name));
  await db.query("insert into public.support_ids values ($1)",[support]);
  await db.query("insert into hub_private.accounts(id,username,display_name,sector,is_support,password_hash) values ($1,'ti@ceoclubhub','TI','Suporte',true,'fixture')",[support]);
  await db.query("insert into hub_private.grants(account_id,app,subject,role,units) values ($1,'central',$1,'support',array['salto','sorocaba','mentoria','outra'])",[support]);
  await db.query("insert into hub_private.sessions values ($1,$2,now()+interval '8 hours')",[session,support]);

  const rpc = async (name, values) => db.transaction(async tx => {
    await tx.exec("set local role service_role");
    return (await tx.query(`select public.${name}(${values.map((_,index)=>"$"+(index+1)).join(",")}) as result`,values)).rows[0].result;
  });
  const directory = (session=null,id=null) => rpc("hub_company_directory",[session,id]);
  const admin = (action,payload) => rpc("hub_company_admin",[session,action,JSON.stringify(payload)]);
  const access = (action,params) => rpc("hub_auth_operation",[action,JSON.stringify({sessionHash:session,...params})]);
  // Keep a planned call to the old routine on this connection while switching scopes.
  assert.equal((await access("users",{}))[0].username,"ti@ceoclubhub");
  await db.exec(migration("20261207144431_hub_company_access_scope"));
  await db.exec(migration("20261207144305_hub_company_directory"));
  await db.exec(migration("20261207144431_hub_company_access_scope"));
  await db.exec(migration("20261207172408_hub_rh_assignment_scope"));
  await db.exec(migration("20261207173301_hub_verified_native_rh_scope"));
  await db.exec(migration("20261207175459_hub_company_application_scope"));
  const migrations = join(__dirname,"../supabase/migrations");
  const unifiedFinance = readdirSync(migrations).filter(name => /^\d+_hub_unified_finance\.sql$/.test(name));
  assert.equal(unifiedFinance.length,1,"Confira a migração hub_unified_finance");
  await db.exec(readFileSync(join(migrations,unifiedFinance[0]),"utf8"));
  const training = readdirSync(migrations).filter(name => /^\d+_hub_nezva_training_tips\.sql$/.test(name));
  assert.equal(training.length,1);
  const trainingSQL = readFileSync(join(migrations,training[0]),"utf8");
  await db.exec(trainingSQL);
  await db.exec(trainingSQL);

  const [known] = await directory();
  assert.equal(known.id,pilot);
  assert.deepEqual(known.units.map(x=>[x.name,x.legacyUnit]),[["Salto de Pirapora","salto"],["Sorocaba","sorocaba"]]);
  const sparse = (await admin("list",{}))[0];
  assert.equal((await admin("update",sparse)).id,pilot);
  await assert.rejects(rpc("hub_company_admin",[hash(),"list", "{}"]),{code:"PT401"});
  const empty = await admin("create",{...fields,legalName:"Rede sem Filiais",taxId:null,units:[]});
  assert.deepEqual(empty.units,[]);
  const company = await admin("create",fields);
  assert.equal(company.taxId,"ABC12DE3AB4599");
  assert.equal(company.owners.length,2);
  assert.equal(company.units[0].manager.email,"gerencia@example.com");
  const [branch] = company.units;
  assert.equal((await directory()).length,1);
  const shared = await directory(null,company.id);
  assert.deepEqual(shared,[{id:company.id,name:"Nome da Rede",units:[{id:branch.id,name:branch.name,legacyUnit:null}]}]);
  const staffDirectory = await directory(session);
  assert.equal(staffDirectory.length,3);
  const staffPilot = staffDirectory.find(entry=>entry.id===pilot);
  assert.equal(staffPilot.appTenants.sterya,"7720cc57-97b3-4a02-b2c6-7f4eb00af305");
  assert.equal(staffPilot.units[0].appUnits.lyvra[0],"2");
  assert.equal(known.appTenants,undefined);
  assert.equal(known.units[0].appUnits,undefined);
  assert.equal(await db.transaction(async tx => {
    await tx.exec("set local role service_role");
    return (await tx.query("select has_function_privilege(current_user,'hub_private.manage_access_before_company(text,jsonb)','execute') as can_bypass")).rows[0].can_bypass;
  }),false);
  await assert.rejects(admin("update",{...company,owners:[company.owners[0]]}),{code:"PT400"});
  await assert.rejects(admin("update",{...company,units:[{...branch,id:known.units[0].id}]}),{code:"PT400"});
  assert.equal(await db.transaction(async tx=>{
    await tx.exec("set local role anon");
    return (await tx.query("select has_function_privilege(current_user,'public.hub_company_directory(text,uuid)','execute') as allowed")).rows[0].allowed;
  }),false);

  const username = "empresa@ceoclubhub";
  const openTicket = async (companyId,branchId,receipt=randomUUID(),category="acesso",login=username) => rpc("hub_create_company_ticket",
    [null,"cc-one",companyId,branchId,category,"Acesso da nova equipe","Solicitar acesso ao Hub","Pessoa Simulada","equipe@example.com",hash(),receipt,login]);
  await assert.rejects(openTicket(company.id,known.units[0].id),{code:"PT400"});
  await assert.rejects(openTicket(empty.id,null),{code:"PT400"});
  const receipt = randomUUID();
  const ticket = await openTicket(company.id,branch.id,receipt);
  assert.equal(await openTicket(company.id,branch.id,receipt),ticket);
  await assert.rejects(openTicket(company.id,null,receipt),{code:"PT409"});
  const stored = (await db.query("select hub_company_name,hub_branch_name,unidade from public.suporte_tickets where id=$1",[ticket])).rows[0];
  assert.deepEqual(stored,{hub_company_name:"Nome da Rede",hub_branch_name:branch.name,unidade:"outra"});
  const approved = async id => db.query("update public.suporte_tickets set etapa='em_execucao', encaminhado_por_id=$2, encaminhado_para_id=$3, aprovador_id=$3, decidido_em=now() where id=$1",
    [id,forwarder,approver]);
  const create = {username,ticketId:ticket,displayName:"Pessoa Simulada",sector:"RH",grants:[],purpose:"activate",identityConfirmed:true,codeHash:hash(),companyId:company.id,branchIds:[branch.id]};
  await assert.rejects(access("create",create),{code:"PT403",message:/aprovado/});
  await approved(ticket);
  await assert.rejects(access("create",{...create,companyId:pilot,branchIds:[known.units[0].id]}),{code:"PT403",message:/empresa/});
  await assert.rejects(access("create",{...create,grants:[{app:"re-human",role:"rh",units:["salto"],provision:{kind:"new"}}]}),{code:"PT403",message:/aplicativos/});
  const account = (await access("create",create)).user;
  assert.equal(account.companyId,company.id);
  assert.deepEqual(account.branchIds,[branch.id]);
  assert.deepEqual(account.grants,[]);
  assert.equal((await db.query("select status from private.central_support_admin_operations where ticket_id=$1",[ticket])).rows[0].status,"succeeded");
  const oldPilotTicket = await openTicket(pilot,known.units[0].id,randomUUID(),"ativacao_acesso");
  await approved(oldPilotTicket);
  await assert.rejects(access("issue-code",{username,ticketId:oldPilotTicket,purpose:"activate",identityConfirmed:true,codeHash:hash()}),{code:"PT403",message:/empresa/});
  const newCodeTicket = await openTicket(company.id,null,randomUUID(),"ativacao_acesso");
  await approved(newCodeTicket);
  assert.equal((await access("issue-code",{username,ticketId:newCodeTicket,purpose:"activate",identityConfirmed:true,codeHash:hash()})).user.id,account.id);

  const [home, other] = known.units;
  const forbidden = {code:"PT403",message:/aplicativos/};
  const pilotCreate = await openTicket(pilot,home.id,randomUUID(),"acesso","colaborador@ceoclubhub");
  await approved(pilotCreate);
  const newRh = {app:"re-human",role:"rh",units:["sorocaba"],provision:{kind:"new"}};
  const pilotFields = {...create,username:"colaborador@ceoclubhub",ticketId:pilotCreate,companyId:pilot,branchIds:[home.id]};
  await assert.rejects(access("create",{...pilotFields,grants:[{
    ...newRh,role:"colaborador",units:["salto","sorocaba"]
  }]}),{code:"PT400"});
  const provisioned = (await access("create",{...pilotFields,grants:[newRh]})).user;
  assert.deepEqual(provisioned.branchIds,[home.id]);
  assert.deepEqual(provisioned.grants[0].units,["sorocaba"]);

  const operator = "operador-teste@ceoclubhub";
  const narrow = await openTicket(pilot,home.id,randomUUID(),"acesso",operator);
  await approved(narrow);
  const hr = {app:"re-human",role:"rh",units:["salto","sorocaba"],subject:randomUUID()};
  const avera = {app:"avera",role:"member",units:["casal-odonto-sorocaba"],subject:randomUUID()};
  const lyvra = {app:"lyvra",role:"gestora",units:["2"],provision:{kind:"new"}};
  const mentoria = {app:"mentoria",role:"mentor",units:["mentoria"],subject:randomUUID()};
  const mixedFields = {...pilotFields,username:operator,ticketId:narrow,
    sectors:["RH","CRC / Comercial","Financeiro","Mentoria"],grants:[hr,avera,lyvra,mentoria]};
  await assert.rejects(access("create",{...mixedFields,branchIds:[other.id]}),{code:"PT403",message:/unidades/});
  await assert.rejects(access("create",{...mixedFields,username:"outro@ceoclubhub"}),{code:"PT403",message:/usuário/});
  await assert.rejects(access("create",{...mixedFields,grants:[{...hr,units:["outra"]}]}),forbidden);
  await assert.rejects(access("create",{...mixedFields,grants:[{...mentoria,role:"suporte"}]}),forbidden);
  await assert.rejects(access("create",{...mixedFields,grants:[{app:"sterya",role:"gestor",
    units:staffPilot.units[1].appUnits.sterya,provision:{kind:"new",tenantId:randomUUID()},
  }],sectors:["RH","Esterilização / Protético"]}),forbidden);
  const linked = (await access("create",mixedFields)).user;
  assert.deepEqual(linked.branchIds,[home.id]);
  assert.deepEqual(Object.fromEntries(linked.grants.map(grant=>[grant.app,grant.units])),
    {"re-human":["salto","sorocaba"],avera:["casal-odonto-sorocaba"],lyvra:["2"],mentoria:["mentoria"]});
  await assert.rejects(access("create",mixedFields),{code:"PT409"});

  const change = await openTicket(pilot,home.id,randomUUID(),"troca_perfil",operator);
  await approved(change);
  const updated = await access("update-access",{...mixedFields,ticketId:change,enabled:true,
    grants:[{...hr,units:["sorocaba"]},avera,lyvra,mentoria]});
  assert.deepEqual(updated.branchIds,[home.id]);
  assert.deepEqual(updated.grants.find(grant=>grant.app==="re-human").units,["sorocaba"]);

  const wrongCode = await openTicket(pilot,other.id,randomUUID(),"ativacao_acesso",operator);
  const narrowCode = await openTicket(pilot,home.id,randomUUID(),"ativacao_acesso",operator);
  await approved(wrongCode);
  await approved(narrowCode);
  const codeInput = {username:operator,purpose:"activate",identityConfirmed:true,codeHash:hash()};
  await assert.rejects(access("issue-code",{...codeInput,ticketId:wrongCode}),{code:"PT403",message:/unidades/});
  assert.equal((await access("issue-code",{...codeInput,ticketId:narrowCode})).user.id,linked.id);

  const externalLogin = "rh-externo@ceoclubhub";
  const external = await openTicket(company.id,null,randomUUID(),"acesso",externalLogin);
  await approved(external);
  await assert.rejects(access("create",{...create,username:externalLogin,ticketId:external,
    grants:[{...hr,subject:randomUUID()}]}),forbidden);

  await t.test("Hub aplica os vínculos do setor na criação aprovada e preserva escolhas explícitas", async t => {
    // Exercise the API and the actual approval, provisioning and exchange routines together.
    const origin = "https://hub.example";
    const cookie = randomBytes(32).toString("base64url");
    await db.query("insert into hub_private.sessions values ($1,$2,now()+interval '8 hours')",[digest(cookie),support]);
    const env = { HUB_ORIGIN:origin, HUB_SUPABASE_URL:"https://database.example", HUB_SUPABASE_SERVICE_ROLE_KEY:"fixture" };
    for (const [key,value] of Object.entries(env)) {
      const old = process.env[key];
      process.env[key] = value;
      t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    }
    t.mock.method(globalThis,"fetch",async (url,options) => {
      const body = JSON.parse(options.body);
      const name = url.pathname.split("/").at(-1);
      assert.ok(["hub_company_directory","hub_auth_operation"].includes(name));
      const args = name === "hub_company_directory" ? [body.p_session_hash,body.p_company_id] :
        [body.operation,JSON.stringify(body.input)];
      try { return Response.json(await rpc(name,args)); }
      catch (e) { return Response.json({code:e.code,message:e.message},{status:400}); }
    });
    const submit = async (action,body) => {
      const res = { statusCode:200, setHeader(){}, status(code){this.statusCode=code;return this;}, json(data){this.body=data;} };
      await hub({method:"POST",url:"/api/hub?action="+action,headers:{origin,host:"hub.example",
        cookie:"__Host-hub="+cookie,"content-type":"application/json"},body},res);
      return res;
    };
    const sector = "Administrativo / Clínico";
    const login = "adm-teste@ceoclubhub";
    const ticketId = await openTicket(pilot,home.id,randomUUID(),"acesso",login);
    const data = {username:login,displayName:"Pessoa de Teste",sector,grants:[],ticketId,
      companyId:pilot,branchIds:[home.id],identityConfirmed:true};
    assert.equal((await submit("create",data)).statusCode,403);
    await approved(ticketId);
    assert.equal((await submit("create",{...data,branchIds:[other.id]})).statusCode,403);
    const existingAvera = {app:"avera",subject:randomUUID(),role:"member",units:["casal-odonto-salto"]};
    const newNezva = {app:"nezva",role:"operator",units:["casal-odonto-salto"],provision:{kind:"new"}};
    const existingNezva = {app:"nezva",subject:randomUUID(),role:"operator",units:["casal-odonto-salto"]};
    const multi = {...data,sectors:[sector,"CRC / Comercial"]};
    for (const grants of [[existingAvera],[existingAvera,newNezva],[existingNezva],[existingAvera,existingNezva]]) {
      assert.equal((await submit("create",{...multi,grants})).statusCode,400);
    }
    const created = await submit("create",data);
    assert.equal(created.statusCode,200,created.body.error);
    const {user,code} = created.body;
    assert.equal(user.grants.length,1);
    const subject = user.grants[0].subject;
    assert.deepEqual(user.grants[0],{...newNezva,subject,trainingTips:false});
    await access("set-password",{username:login,purpose:"activate",codeHash:activationHash(code),passwordHash:"fixture"});
    const tokenHash=hash(), challenge="B".repeat(43), codeHash=hash();
    await access("login",{username:login,expectedHash:"fixture",tokenHash});
    await assert.rejects(access("authorize",{sessionHash:tokenHash,app:"avera",challenge,codeHash}),{code:"PT403"});
    await access("authorize",{sessionHash:tokenHash,app:"nezva",challenge,codeHash});
    const identity = await access("exchange",{app:"nezva",challenge,codeHash,tokenHash:hash()});
    assert.equal(identity.user.id,user.id);
    assert.deepEqual(identity.grant,user.grants[0]);

    await t.test("dicas por vínculo na criação, edição, sessão e formulário anterior", async () => {
      const username = "treinamento@ceoclubhub";
      const ticketId = await openTicket(pilot,home.id,randomUUID(),"acesso",username);
      await approved(ticketId);
      const grant = {...newNezva,trainingTips:true};
      const request = {...data,username,ticketId,grants:[grant]};
      for (const invalid of [{...grant,trainingTips:"false"},{...existingAvera,trainingTips:true}]) {
        assert.equal((await submit("create",{...request,grants:[invalid]})).statusCode,400);
      }
      const saved = await submit("create",request);
      assert.equal(saved.statusCode,200,saved.body.error);
      const who = saved.body.user;
      const expected = {...grant,subject:who.grants[0].subject};
      assert.deepEqual(who.grants,[expected]);
      await access("set-password",{username,purpose:"activate",codeHash:activationHash(saved.body.code),passwordHash:"fixture"});
      async function readGrant() {
        const sessionHash=hash(), codeHash=hash();
        await access("login",{username,expectedHash:"fixture",tokenHash:sessionHash});
        await access("authorize",{sessionHash,app:"nezva",challenge,codeHash});
        return (await access("exchange",{app:"nezva",challenge,codeHash,tokenHash:hash()})).grant;
      }
      assert.deepEqual(await readGrant(),expected);
      const ticket = async () => {
        const id = await openTicket(pilot,home.id,randomUUID(),"troca_perfil",username);
        await approved(id);
        return id;
      };
      for (const [input,value] of [[newNezva,true],[{...newNezva,trainingTips:false},false],[grant,true]]) {
        const result = await submit("update-access",{...request,enabled:true,ticketId:await ticket(),grants:[input]});
        assert.equal(result.statusCode,200,result.body.error);
        assert.deepEqual(result.body.user.grants,[{...expected,trainingTips:value}]);
        assert.deepEqual(await readGrant(),{...expected,trainingTips:value});
      }
    });
    await t.test("o banco restringe as dicas ao NEZVA e a alteração ao suporte", async () => {
      const {rows:[permissions]} = await db.query(`select
        has_function_privilege('authenticated','hub_private.replace_grants(uuid,jsonb)','EXECUTE') as can_replace,
        has_table_privilege('authenticated','hub_private.grants','UPDATE') as can_edit`);
      assert.deepEqual(permissions,{can_replace:false,can_edit:false});
      await assert.rejects(db.query("update hub_private.grants set training_tips=true where app='central'"),{code:"23514"});
    });

    const revoke = await openTicket(pilot,home.id,randomUUID(),"troca_perfil",login);
    await approved(revoke);
    const edited = await submit("update-access",{...data,enabled:true,ticketId:revoke});
    assert.deepEqual(edited.body.user.grants,[]);
    const cpe = "Esterilização / Protético";
    const crc = "CRC / Comercial";
    const saltoRh = {app:"re-human",role:"rh",units:["salto"],provision:{kind:"new"}};
    const saltoCrc = {app:"avera",role:"member",units:["casal-odonto-salto"],provision:{kind:"new"}};
    const saltoCpe = {app:"sterya",role:"equipe",units:staffPilot.units.find(unit=>unit.id===home.id).appUnits.sterya,
      provision:{kind:"new",tenantId:staffPilot.appTenants.sterya}};
    assert.equal(saltoCpe.units.length,1);
    for (const [i,extra,expected] of [
      [1,{skipNezva:true},[]],
      [2,{sector:"RH",sectors:["RH",sector]},[{...newNezva,trainingTips:false},saltoRh]],
      [3,{grants:[{...newNezva,units:["casal-odonto-sorocaba"]}]},[{...newNezva,trainingTips:false,units:["casal-odonto-sorocaba"]}]],
      [4,{sector:"RH"},[saltoRh]],
      [5,{sector:cpe},[saltoCpe]],
      [6,{sector:cpe,sectors:[cpe,crc]},[saltoCrc,saltoCpe]],
      [7,{sector:cpe,sectors:[cpe,crc,"RH"],skippedApps:["sterya","re-human"]},[saltoCrc]],
      [8,{sector:"Financeiro",skippedApps:["lyvra"]},[]],
      [9,{sector:"RH",sectors:["RH",crc],grants:[newRh]},[saltoCrc,newRh]],
      [10,{sector:"Direção"},[]],
      [11,{sector:"Suporte"},[]],
    ]) {
      const username="adm-caso-"+i+"@ceoclubhub";
      const ticketId=await openTicket(pilot,home.id,randomUUID(),"acesso",username);
      await approved(ticketId);
      const response = await submit("create",{...data,...extra,username,ticketId});
      assert.equal(response.statusCode,200,response.body.error);
      assert.deepEqual(response.body.user.grants.map(({subject,...grant})=>grant),expected);
    }

    const financeMember = {app:"lyvra",role:"membro",units:["salto"],provision:{kind:"new",area:"financeiro"}};
    await t.test("Financeiro abre o LYVRA unificado em Salto sem escolha de área", async () => {
      const username="financeiro-teste@ceoclubhub";
      const ticketId=await openTicket(pilot,home.id,randomUUID(),"acesso",username);
      await approved(ticketId);
      const finance = {...data,username,ticketId,sector:"Financeiro"};
      const invalid = {...financeMember,provision:{kind:"new",area:"desconhecida"}};
      assert.equal((await submit("create",{...finance,grants:[invalid]})).statusCode,400);
      assert.equal((await db.query("select 1 from hub_private.ticket_executions where ticket_id=$1",[ticketId])).rows.length,0);
      const saved = await submit("create",finance);
      assert.equal(saved.statusCode,200,saved.body.error);
      assert.deepEqual(saved.body.user.grants.map(({subject,...grant})=>grant),[financeMember]);
      await access("set-password",{username,purpose:"activate",codeHash:activationHash(saved.body.code),passwordHash:"fixture"});
      const tokenHash=hash(), challenge="C".repeat(43), codeHash=hash();
      await access("login",{username,expectedHash:"fixture",tokenHash});
      await assert.rejects(access("authorize",{sessionHash:tokenHash,app:"re-human",challenge,codeHash}),{code:"PT403"});
      await access("authorize",{sessionHash:tokenHash,app:"lyvra",challenge,codeHash});
      const identity = await access("exchange",{app:"lyvra",challenge,codeHash,tokenHash:hash()});
      assert.deepEqual(identity.grant,saved.body.user.grants[0]);
    });

    await t.test("Financeiro pode cobrir duas unidades, sozinho ou com RH e escopos distintos", async () => {
      const units=["salto","sorocaba"];
      const both={...financeMember,units};
      for (const [suffix,extra,expected] of [
        ["duplo",{},[both]],
        ["sem-area",{grants:[{...both,provision:{kind:"new"}}]},[both]],
        ["rh",{sectors:["Financeiro","RH"]},[both,{...saltoRh,units}]],
        ["restrito",{sector:"RH",sectors:["RH","Financeiro"],grants:[financeMember]},[financeMember,{...saltoRh,units}]],
      ]) {
        const username="financeiro-"+suffix+"@ceoclubhub";
        const ticketId=await openTicket(pilot,null,randomUUID(),"acesso",username);
        await approved(ticketId);
        const saved=await submit("create",{...data,username,ticketId,sector:"Financeiro",branchIds:[home.id,other.id],...extra});
        assert.equal(saved.statusCode,200,saved.body.error);
        assert.deepEqual(saved.body.user.grants.map(({subject,...grant})=>grant),expected);
      }
    });

    await t.test("os três códigos de área anteriores continuam aceitos para membros do LYVRA", async () => {
      for (const area of ["invoices","collections","reminders"]) {
        const username="legado-"+area+"@ceoclubhub";
        const ticketId=await openTicket(pilot,home.id,randomUUID(),"acesso",username);
        await approved(ticketId);
        const legacy={...financeMember,provision:{kind:"new",area}};
        const saved=await submit("create",{...data,username,ticketId,sector:"Financeiro",grants:[legacy]});
        assert.equal(saved.statusCode,200,saved.body.error);
        assert.deepEqual(saved.body.user.grants.map(({subject,...grant})=>grant),[legacy]);
      }
    });

    await t.test("CRC com duas lotações exige uma unidade explícita e mantém RH nas duas", async () => {
      const username="multiplas-unidades@ceoclubhub";
      const ticketId=await openTicket(pilot,null,randomUUID(),"acesso",username);
      await approved(ticketId);
      const multiUnit = {...data,username,ticketId,sector:crc,sectors:[crc,"RH"],branchIds:[home.id,other.id]};
      const noUnit = await submit("create",multiUnit);
      assert.equal(noUnit.statusCode,400);
      assert.match(noUnit.body.error,/unidade.*AVERA/i);
      const saved = await submit("create",{...multiUnit,grants:[saltoCrc]});
      assert.equal(saved.statusCode,200,saved.body.error);
      assert.deepEqual(saved.body.user.grants.map(({subject,...grant})=>grant),
        [saltoCrc,{...saltoRh,units:["salto","sorocaba"]}]);
    });

    await t.test("Mentoria aguarda a escolha de um perfil existente", async () => {
      const username="mentoria-teste@ceoclubhub";
      const ticketId=await openTicket(pilot,home.id,randomUUID(),"acesso",username);
      await approved(ticketId);
      const payload = {...data,username,ticketId,sector:"Mentoria"};
      const newProfile = {app:"mentoria",role:"mentor",units:["mentoria"],provision:{kind:"new"}};
      for (const grants of [[],[newProfile]]) {
        const incomplete = await submit("create",{...payload,grants});
        assert.equal(incomplete.statusCode,400);
        assert.match(incomplete.body.error,/perfil existente.*Mentoria/i);
      }
      const noNative = await submit("create",{...payload,grants:[
        {app:"mentoria",role:"mentorado",units:["mentoria"],provision:{kind:"new"}}]});
      assert.equal(noNative.statusCode,400);
      assert.match(noNative.body.error,/perfil existente.*Mentoria/i);
      const existing = {app:"mentoria",role:"mentorado",units:["mentoria"],subject:randomUUID()};
      const saved = await submit("create",{...payload,grants:[existing]});
      assert.equal(saved.statusCode,200,saved.body.error);
      assert.deepEqual(saved.body.user.grants,[{...existing,provision:null}]);
    });
  });

  const supportLogin = "ti@ceoclubhub";
  const supportEdit = await openTicket(pilot,null,randomUUID(),"troca_perfil",supportLogin);
  await approved(supportEdit);
  const narrowSupportEdit = await openTicket(pilot,home.id,randomUUID(),"troca_perfil",supportLogin);
  await approved(narrowSupportEdit);
  const supportGrant = {app:"central",role:"support",subject:support,units:["salto","sorocaba","mentoria","outra"]};
  const update = {username:supportLogin,ticketId:supportEdit,displayName:"TI",sector:"Suporte",enabled:true,companyId:pilot,
    branchIds:known.units.map(x=>x.id)};
  await assert.rejects(access("update-access",{...update,grants:[{...supportGrant,role:"approver"}]}),{code:"PT403"});
  await assert.rejects(access("update-access",{...update,ticketId:narrowSupportEdit,branchIds:[home.id],grants:[supportGrant]}),forbidden);
  const kept = await access("update-access",{...update,grants:[supportGrant]});
  assert.equal(kept.isSupport,true);
  assert.equal(kept.companyId,pilot);
});
