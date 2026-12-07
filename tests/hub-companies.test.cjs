"use strict";

const assert = require("node:assert/strict");
const { randomUUID, randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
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

test("company onboarding scopes tickets and accounts without exposing private data or implicitly granting apps", async t => {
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

  const pilotCreate = await openTicket(pilot,known.units[0].id,randomUUID(),"acesso","colaborador@ceoclubhub");
  await approved(pilotCreate);
  const member = {app:"re-human",role:"rh",units:["salto"],provision:{kind:"new"}};
  const pilotFields = {...create,username:"colaborador@ceoclubhub",ticketId:pilotCreate,companyId:pilot,branchIds:[known.units[0].id]};
  await assert.rejects(access("create",{...pilotFields,grants:[{...member,units:["sorocaba"]}]}),{code:"PT403",message:/aplicativos/});
  assert.equal((await access("create",{...pilotFields,grants:[member]})).user.grants[0].units[0],"salto");

  const hrLogin = "rh-teste@ceoclubhub";
  const narrow = await openTicket(pilot,known.units[0].id,randomUUID(),"acesso",hrLogin);
  const broad = await openTicket(pilot,null,randomUUID(),"acesso",hrLogin);
  await approved(narrow);
  await approved(broad);
  const hr = {app:"re-human",role:"rh",units:["salto","sorocaba"],subject:randomUUID()};
  const hrFields = {...pilotFields,username:hrLogin,grants:[hr]};
  await assert.rejects(access("create",{...hrFields,ticketId:narrow}),{code:"PT403",message:/aplicativos/});
  await assert.rejects(access("create",{...hrFields,ticketId:broad,grants:[{...hr,units:["outra"]}]}),{code:"PT403",message:/aplicativos/});
  await assert.rejects(access("create",{...hrFields,ticketId:broad,grants:[{
    ...hr,role:"colaborador",units:["sorocaba"],
  }]}),{code:"PT403",message:/aplicativos/});
  const linked = (await access("create",{...hrFields,ticketId:broad})).user;
  assert.deepEqual(linked.branchIds,[known.units[0].id]);
  assert.deepEqual(linked.grants,[{...hr,provision:null}]);

  const narrowCode = await openTicket(pilot,known.units[0].id,randomUUID(),"ativacao_acesso",hrLogin);
  const broadCode = await openTicket(pilot,null,randomUUID(),"ativacao_acesso",hrLogin);
  await approved(narrowCode);
  await approved(broadCode);
  const codeInput = {username:hrLogin,purpose:"activate",identityConfirmed:true,codeHash:hash()};
  await assert.rejects(access("issue-code",{...codeInput,ticketId:narrowCode}),{code:"PT403",message:/aplicativos/});
  assert.equal((await access("issue-code",{...codeInput,ticketId:broadCode})).user.id,linked.id);

  const externalLogin = "rh-externo@ceoclubhub";
  const external = await openTicket(company.id,null,randomUUID(),"acesso",externalLogin);
  await approved(external);
  await assert.rejects(access("create",{...create,username:externalLogin,ticketId:external,
    grants:[{...hr,subject:randomUUID()}]}),{code:"PT403",message:/aplicativos/});

  const verifiedLogin = "rh-verificado@ceoclubhub";
  const verifiedTicket = await openTicket(pilot,known.units[0].id,randomUUID(),"acesso",verifiedLogin);
  await approved(verifiedTicket);
  const nativeRh = {...hr,subject:randomUUID()};
  const verifiedNativeRh = {username:verifiedLogin,subject:nativeRh.subject,units:["SOROCABA","salto","salto"]};
  const verifiedFields = {...pilotFields,username:verifiedLogin,ticketId:verifiedTicket,grants:[nativeRh],verifiedNativeRh};
  const forbidden = {code:"PT403",message:/aplicativos/};
  await assert.rejects(access("create",{...verifiedFields,verifiedNativeRh:undefined}),forbidden);
  await assert.rejects(access("create",{...verifiedFields,verifiedNativeRh:{...verifiedNativeRh,username:hrLogin}}),forbidden);
  await assert.rejects(access("create",{...verifiedFields,verifiedNativeRh:{...verifiedNativeRh,subject:randomUUID()}}),forbidden);
  await assert.rejects(access("create",{...verifiedFields,verifiedNativeRh:{...verifiedNativeRh,units:["salto"]}}),forbidden);
  await assert.rejects(access("create",{...verifiedFields,verifiedNativeRh:{...verifiedNativeRh,units:"sorocaba"}}),forbidden);
  await assert.rejects(access("create",{...verifiedFields,grants:[{...nativeRh,role:"colaborador"}]}),forbidden);
  await assert.rejects(access("create",{...verifiedFields,grants:[{...nativeRh,provision:{kind:"new"}}]}),forbidden);
  const appOutsideHome = {app:"avera",role:"leader",subject:randomUUID(),units:["casal-odonto-sorocaba"]};
  await assert.rejects(access("create",{...verifiedFields,sectors:["RH","CRC / Comercial"],grants:[nativeRh,appOutsideHome]}),forbidden);
  await assert.rejects(access("create",{...verifiedFields,branchIds:[known.units[1].id]}),{code:"PT403",message:/unidades/});
  const externalNativeTicket = await openTicket(company.id,branch.id,randomUUID(),"acesso",verifiedLogin);
  await approved(externalNativeTicket);
  await assert.rejects(access("create",{...verifiedFields,companyId:company.id,branchIds:[branch.id],ticketId:externalNativeTicket}),forbidden);
  const linkedNative = (await access("create",verifiedFields)).user;
  assert.deepEqual(linkedNative.branchIds,[known.units[0].id]);
  assert.deepEqual(linkedNative.grants,[{...nativeRh,provision:null}]);

  const verifiedUpdate = await openTicket(pilot,known.units[0].id,randomUUID(),"troca_perfil",verifiedLogin);
  await approved(verifiedUpdate);
  const updateFields = {...verifiedFields,ticketId:verifiedUpdate,enabled:true};
  await assert.rejects(access("update-access",{...updateFields,verifiedNativeRh:undefined}),forbidden);
  assert.deepEqual((await access("update-access",updateFields)).grants,[{...nativeRh,provision:null}]);

  const verifiedCode = await openTicket(pilot,known.units[0].id,randomUUID(),"ativacao_acesso",verifiedLogin);
  await approved(verifiedCode);
  await assert.rejects(access("issue-code",{...codeInput,username:verifiedLogin,ticketId:verifiedCode,verifiedNativeRh}),forbidden);
  const verifiedDisable = await openTicket(pilot,known.units[0].id,randomUUID(),"desativacao_acesso",verifiedLogin);
  await approved(verifiedDisable);
  await assert.rejects(access("update-access",{...updateFields,ticketId:verifiedDisable,enabled:false}),forbidden);

  const supportLogin = "ti@ceoclubhub";
  const supportEdit = await openTicket(pilot,null,randomUUID(),"troca_perfil",supportLogin);
  await approved(supportEdit);
  const supportGrant = {app:"central",role:"support",subject:support,units:["salto","sorocaba","mentoria","outra"]};
  const update = {username:supportLogin,ticketId:supportEdit,displayName:"TI",sector:"Suporte",enabled:true,companyId:pilot,
    branchIds:known.units.map(x=>x.id)};
  await assert.rejects(access("update-access",{...update,grants:[{...supportGrant,role:"approver"}]}),{code:"PT403"});
  const kept = await access("update-access",{...update,grants:[supportGrant]});
  assert.equal(kept.isSupport,true);
  assert.equal(kept.companyId,pilot);
});
