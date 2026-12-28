"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { randomUUID, createHash } = require("node:crypto");
const { PGlite } = require("@electric-sql/pglite");
const api = require("../api/hub");
const { codeHash, newCode, digest, opaque } = require("../lib/hub-auth");

test("approved provisioning, one-time codes, scoped SSO and cascading revocation", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  const support = randomUUID();
  const staff = randomUUID();
  const approverTicket = () => randomUUID();
  const secret = opaque();
  const domain = "https://hub.example.test";
  const employee = "alice@ceoclubhub";
  const manager = "ti@ceoclubhub";
  const grant = { app: "re-human", role: "rh", subject: staff, units: ["salto"] };
  const apps = {
    "re-human": { startUrl: "https://rh.example.test/api/hub/start", callbackUrl: "https://rh.example.test/cb", secret, embedded: true },
    lyvra: { startUrl: "https://finance.example.test/start", callbackUrl: "https://finance.example.test/cb", secret: opaque() }
  };
  const oldEnv = { ...process.env };
  Object.assign(process.env, { HUB_ORIGIN: domain, HUB_SUPABASE_URL: "https://db.example.test", HUB_SUPABASE_SERVICE_ROLE_KEY: "server-only-test", HUB_APPS: JSON.stringify(apps) });
  t.after(() => { for (const key of ["HUB_ORIGIN","HUB_SUPABASE_URL","HUB_SUPABASE_SERVICE_ROLE_KEY","HUB_APPS"]) {
    if (oldEnv[key] === undefined) delete process.env[key]; else process.env[key] = oldEnv[key];
  } });
  await db.exec("create role anon; create role authenticated; create role service_role bypassrls; create table public.test_support(id uuid primary key); create function public.central_suporte_role(uuid) returns text language sql as $$ select 'support'::text from public.test_support where id=$1 $$; grant select on public.test_support to service_role;");
  await db.query("insert into public.test_support values ($1)", [support]);
  await db.exec(readFileSync(require.resolve("../supabase/migrations/20261203144500_hub_access.sql"), "utf8"));
  await db.exec(readFileSync(require.resolve("../supabase/migrations/20261203180312_hub_native_provisioning.sql"), "utf8"));
  // This isolated test supplies approval decisions in place of the existing Central ticket module.
  await db.exec(`create table hub_private.test_approved(id text primary key, target text, action text);
    grant select,delete on hub_private.test_approved to service_role;
    create function hub_private.consume_ticket(ticket text, actor uuid, action text, target text, receipt jsonb)
    returns void language plpgsql as $$ begin
      delete from hub_private.test_approved a where (a.id=$1 or 'CC-' || upper(left(a.id,8))=$1) and a.target=$4 and a.action=$3;
      if not found then raise exception using errcode='PT403',message='Aprovação obrigatória.'; end if;
    end $$;`);
  const approve = async (target, action) => {
    const id = approverTicket();
    await db.query("insert into hub_private.test_approved values ($1,$2,$3)", [id, target, action]);
    return id;
  };
  const initial = newCode();
  await db.query("insert into hub_private.accounts(id,username,display_name,sector,is_support) values ($1,$2,'Suporte','Suporte',true)", [support,manager]);
  await db.query("insert into hub_private.grants values ($1,'central',$1,'support',array['salto','sorocaba','mentoria','outra'])", [support]);
  await db.query("insert into hub_private.codes values ($1,'activate',$2,now()+interval '15 minutes')", [support,codeHash(initial)]);
  const perms = await db.query("select has_function_privilege('anon','public.hub_auth_operation(text,jsonb)','execute') as anon, has_function_privilege('authenticated','public.hub_auth_operation(text,jsonb)','execute') as staff");
  assert.deepEqual(perms.rows[0], { anon:false, staff:false });

  const oldFetch = global.fetch;
  t.after(() => { global.fetch = oldFetch; });
  global.fetch = async (url, opts) => {
    assert.equal(String(url), "https://db.example.test/rest/v1/rpc/hub_auth_operation");
    assert.equal(opts.headers.apikey, "server-only-test");
    const { operation, input } = JSON.parse(opts.body);
    try {
      const result = await db.transaction(async tx => {
        await tx.exec("set local role service_role");
        return tx.query("select public.hub_auth_operation($1,$2) as value", [operation, JSON.stringify(input)]);
      });
      return Response.json(result.rows[0].value);
    } catch (e) { return Response.json({code:e.code, message:e.message}, {status:400}); }
  };
  async function request(action, body, cookie, headers = {}) {
    const status = { statusCode:200, headers:{}, json(data) { this.data = data; return this; }, end() { return this; },
      setHeader(k,v) { this.headers[k] = v; }, status(n) { this.statusCode = n; return this; } };
    const req = { method:body ? "POST" : "GET", url:"/api/hub?action="+action,
      headers:{ origin:domain, "content-type":"application/json", cookie, ...headers }, body };
    await api(req, status);
    return status;
  }
  const cookieOf = r => [].concat(r.headers["Set-Cookie"])[0].split(";")[0];
  const success = r => assert.equal(r.statusCode, 200, JSON.stringify(r.data));
  const password = "uma-senha-de-teste";
  assert.equal((await request("session")).statusCode,401);
  assert.equal((await request("login",{username:manager,password},null,{origin:"https://other.example.test"})).statusCode,403);
  assert.equal((await request("login",{username:manager,password})).statusCode,401);
  assert.equal((await request("reset",{username:manager,password,code:initial})).statusCode,401);
  success(await request("activate",{username:manager,password,code:initial}));
  assert.equal((await request("activate",{username:manager,password,code:initial})).statusCode,401);
  const managerLogin = await request("login",{username:manager,password});
  success(managerLogin);
  const adminCookie = cookieOf(managerLogin);
  assert.equal(managerLogin.data.user.isSupport,true);
  const data = { username:employee, displayName:"Alice", sector:"RH", grants:[grant], identityConfirmed:true };
  assert.equal((await request("create",{...data,ticketId:randomUUID()},adminCookie)).statusCode,403);
  const createTicket = await approve(employee,"create");
  assert.equal((await request("create",{...data,ticketId:createTicket,identityConfirmed:false},adminCookie)).statusCode,400);
  assert.equal((await request("create",{...data,ticketId:createTicket,grants:[{...grant,app:"lyvra"}]},adminCookie)).statusCode,400);
  // An unapproved/incompatible mutation rolled back both its receipt and its insert.
  assert.equal((await request("create",{...data,ticketId:"CC-123"},adminCookie)).statusCode,400);
  const create = await request("create",{...data,ticketId:" cc"+createTicket.slice(0,8)+" "},adminCookie);
  success(create);
  const code = create.data.code;
  assert.equal(create.data.user.activated,false);
  assert.equal((await request("create",{...data,ticketId:createTicket},adminCookie)).statusCode,403);
  const employeePassword = "074638";
  const tooShort = "07463";
  assert.equal((await request("activate",{username:employee,password:tooShort,code})).statusCode,400);
  success(await request("activate",{username:employee,password:employeePassword,code}));
  const login = await request("login",{username:employee,password:employeePassword});
  success(login);
  const employeeCookie = cookieOf(login);
  assert.equal((await request("users",undefined,employeeCookie)).statusCode,403);
  assert.equal(login.data.user.grants[0].ready,true);
  assert.equal(login.data.user.grants[0].embedded,true);
  assert.equal((await request("launch&app=lyvra",undefined,employeeCookie)).statusCode,403);
  const start = await request("launch&app=re-human",undefined,employeeCookie);
  assert.equal(start.headers.Location,domain+"/espaco/?app=re-human");
  assert.equal((await request("launch&app=re-human&embed=1",undefined,employeeCookie)).headers.Location,apps["re-human"].startUrl+"?embed=1");
  assert.equal((await request("launch&app=re-human&embed=1")).statusCode,401);
  const verifier = opaque();
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = opaque();
  const embed = { app:"re-human", challenge, state };
  assert.equal((await request("authorize-embed",embed,employeeCookie,{origin:"https://other.example.test"})).statusCode,403);
  assert.equal((await request("authorize-embed",embed,adminCookie)).statusCode,403);
  assert.equal((await request("authorize-embed",embed)).statusCode,401);
  assert.equal((await request("authorize-embed",{...embed,state:[state]},employeeCookie)).statusCode,400);
  const embedded = await request("authorize-embed",embed,employeeCookie);
  success(embedded);
  const embeddedCallback = new URL(embedded.data.callback);
  assert.equal(embeddedCallback.origin+embeddedCallback.pathname,apps["re-human"].callbackUrl);
  assert.equal(embeddedCallback.searchParams.get("embed"),"1");
  assert.equal(embeddedCallback.searchParams.get("state"),state);
  const appAuth = { authorization:"Bearer "+secret };
  const embeddedExchange = { app:"re-human", code:embeddedCallback.searchParams.get("code"), verifier };
  success(await request("exchange",embeddedExchange,undefined,appAuth));
  assert.equal((await request("exchange",embeddedExchange,undefined,appAuth)).statusCode,401);
  const authorized = await request("authorize&app=re-human&state="+state+"&challenge="+challenge,undefined,employeeCookie);
  assert.equal(authorized.statusCode,303);
  const callback = new URL(authorized.headers.Location);
  assert.equal(callback.origin,"https://rh.example.test");
  assert.equal(callback.searchParams.get("state"),state);
  const exchange = { app:"re-human", code:callback.searchParams.get("code"), verifier };
  const auth = appAuth;
  assert.equal((await request("exchange",exchange)).statusCode,401);
  assert.equal((await request("exchange",{...exchange,verifier:opaque()},undefined,auth)).statusCode,401);
  const issued = await request("exchange",exchange,undefined,auth);
  success(issued);
  assert.deepEqual(issued.data.grant,{...grant,provision:null});
  assert.equal((await request("exchange",exchange,undefined,auth)).statusCode,401);
  const inspect = { app:"re-human", token:issued.data.token };
  success(await request("introspect",inspect,undefined,auth));
  assert.equal((await request("introspect",{...inspect,app:"lyvra"},undefined,{authorization:"Bearer "+apps.lyvra.secret})).statusCode,401);
  // Even if sector data is changed outside of the administration endpoint,
  // an existing application token cannot retain access to the previous sector.
  await db.query("update hub_private.accounts set sector='Financeiro' where username=$1", [employee]);
  assert.equal((await request("introspect",inspect,undefined,auth)).statusCode,401);
  assert.equal((await request("launch&app=re-human",undefined,employeeCookie)).statusCode,403);
  await db.query("update hub_private.accounts set sector='RH' where username=$1", [employee]);
  const issue = async () => (await request("issue-code",{username:employee,purpose:"reset",identityConfirmed:true,ticketId:await approve(employee,"issue-code")},adminCookie)).data.code;
  const expired = await issue();
  await db.query("update hub_private.codes set expires_at=now()-interval '1 second' where code_hash=$1", [codeHash(expired)]);
  assert.equal((await request("reset",{username:employee,password,code:expired})).statusCode,401);
  const first = await issue();
  const second = await issue();
  assert.notEqual(first, second);
  assert.equal((await request("reset",{username:employee,password,code:first})).statusCode,401);
  const replacement = "082619";
  assert.equal((await request("reset",{username:employee,password:tooShort,code:second})).statusCode,400);
  success(await request("reset",{username:employee,password:replacement,code:second}));
  assert.equal((await request("introspect",inspect,undefined,auth)).statusCode,401);
  assert.equal((await request("session",undefined,employeeCookie)).statusCode,401);
  assert.equal((await request("reset",{username:employee,password,code:second})).statusCode,401);
  assert.equal((await request("login",{username:employee,password:employeePassword})).statusCode,401);
  const newLogin = await request("login",{username:employee,password:replacement});
  success(newLogin);
  const author2 = await request("authorize&app=re-human&state="+state+"&challenge="+challenge,undefined,cookieOf(newLogin));
  const appTicket = new URL(author2.headers.Location).searchParams.get("code");
  await db.query("update hub_private.launch_codes set expires_at=now()-interval '1 second' where code_hash=$1", [digest(appTicket)]);
  assert.equal((await request("exchange",{...exchange,code:appTicket},undefined,auth)).statusCode,401);
  const disabled = await request("update-access",{...data,ticketId:await approve(employee,"update-access"),enabled:false},adminCookie);
  success(disabled);
  assert.equal((await request("session",undefined,cookieOf(newLogin))).statusCode,401);
  assert.equal((await request("login",{username:employee,password:replacement})).statusCode,401);
  // A user cannot grant support to themself by choosing a new label or form field.
  const ordinary = "colega@ceoclubhub";
  const noGrants = await request("create", {username:ordinary, displayName:"Colega", sector:"Suporte", grants:[],
    isSupport:true, identityConfirmed:true, ticketId:await approve(ordinary,"create")},adminCookie);
  success(noGrants);
  assert.equal(noGrants.data.user.isSupport, false);
  const person = "novo@ceoclubhub";
  const clinic = randomUUID();
  const newGrant = (app,role,units,extra={}) => ({app,role,units,provision:{kind:"new",...extra}});
  const assigned = [
    newGrant("avera","member",["salto"]), newGrant("nezva","operator",["salto"]),
    newGrant("mentoria","mentorado",["mentoria"]), newGrant("central","requester",["mentoria"]),
    newGrant("sterya","equipe",["salto"],{tenantId:clinic}), newGrant("lyvra","membro",["salto"],{area:"invoices"})
  ];
  const newUser = {username:person,displayName:"Pessoa nova",sector:"Direção",grants:assigned,identityConfirmed:true,
    ticketId:await approve(person,"create")};
  for (const invalid of [
    {...assigned[0],subject:randomUUID()}, newGrant("central","approver",["mentoria"]), newGrant("mentoria","suporte",["mentoria"]),
    newGrant("lyvra","membro",["salto"],{area:"management"}), newGrant("sterya","laboratorio",["salto"],{tenantId:clinic}),
    newGrant("re-human","colaborador",["salto","sorocaba"]), newGrant("avera","member",["salto","sorocaba"]),
    newGrant("central","requester",["salto"],{mentoriaRole:"mentor"}),
    newGrant("lyvra","gestora",["salto"],{area:"invoices"}), newGrant("nezva","operator",["salto"],{nativeUserId:randomUUID()})
  ]) assert.equal((await request("create",{...newUser,grants:[invalid]},adminCookie)).statusCode,400);
  const provisioned = await request("create",newUser,adminCookie);
  success(provisioned);
  let destinations = Object.fromEntries(provisioned.data.user.grants.map(g=>[g.app,g]));
  const ids = Object.fromEntries(Object.entries(destinations).map(([app,g])=>[app,g.subject]));
  assert.equal(ids.avera,ids.nezva);
  assert.equal(ids.mentoria,ids.central);
  assert.equal(new Set([ids.avera,ids.mentoria,ids.lyvra,ids.sterya]).size,4);
  assert.deepEqual(destinations.sterya.provision,{kind:"new",tenantId:clinic});
  assert.deepEqual(destinations.lyvra.provision,{kind:"new",area:"invoices"});
  const update = async grants => request("update-access",{...newUser,enabled:true,grants,ticketId:await approve(person,"update-access")},adminCookie);
  success(await update([]));
  const relink = await update(assigned.toReversed());
  success(relink);
  assert.deepEqual(Object.fromEntries(relink.data.user.grants.map(g=>[g.app,g.subject])),ids);
  // Supplying an arbitrary native UUID can't overwrite an already reserved shared identity.
  assert.equal((await update([{...grant,app:"avera",subject:randomUUID()}])).statusCode,409);
  // An explicit existing sibling takes precedence and cannot be marked for first-time creation.
  const existing = randomUUID();
  const linked = await request("create",{...newUser,username:"vinculo@ceoclubhub",ticketId:await approve("vinculo@ceoclubhub","create"),
    grants:[newGrant("avera","member",["salto"]),{app:"nezva",role:"operator",units:["salto"],subject:existing}]},adminCookie);
  success(linked);
  assert.ok(linked.data.user.grants.every(g=>g.subject===existing && g.provision===null));
  const collision = await request("create",{...newUser,username:"outrapessoa@ceoclubhub",ticketId:await approve("outrapessoa@ceoclubhub","create"),
    grants:[{app:"avera",role:"member",units:["salto"],subject:existing}]},adminCookie);
  assert.equal(collision.statusCode,409);
  // The broker adds a companion role only for the requesting Central audience and only from its actual Mentoria grant.
  const externalToken = opaque();
  const appSession = opaque();
  const newUserId = provisioned.data.user.id;
  await db.query("insert into hub_private.sessions values ($1,$2,now()+interval '5 minutes')", [digest(externalToken),newUserId]);
  await db.query("insert into hub_private.app_sessions values ($1,$2,'central',$3)",[digest(appSession),digest(externalToken),ids.central]);
  const identity = (await db.query("select hub_private.app_identity('central',$1) as identity", [digest(appSession)])).rows[0].identity;
  assert.deepEqual(identity.grant.provision,{kind:"new",mentoriaRole:"mentorado"});
  assert.equal(identity.user.username,person);
  const rlimit = [];
  for (let i=0; i<16; i++) rlimit.push((await db.query("select public.hub_auth_operation('rate',$1) as ok",
    [JSON.stringify({ip:digest("test ip"), account:digest("test account")})])).rows[0].ok);
  assert.equal(rlimit.at(-2),true);
  assert.equal(rlimit.at(-1),false);
  success(await request("logout",{},adminCookie));
  assert.equal((await request("users",undefined,adminCookie)).statusCode,401);
  const hashes = await db.query("select password_hash from hub_private.accounts where password_hash is not null");
  assert.ok(hashes.rows.every(r => /^s1\$/.test(r.password_hash)));
  assert.notEqual(digest(initial),codeHash(initial));
});

test("native identity migration preserves linked users and rejects ambiguous legacy mappings", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create role service_role bypassrls; create function public.central_suporte_role(uuid) returns text language sql as $$ select 'requester'::text $$;");
  await db.exec(readFileSync(require.resolve("../supabase/migrations/20261203144500_hub_access.sql"), "utf8"));
  const person = randomUUID();
  const legacy = randomUUID();
  const other = randomUUID();
  await db.query("insert into hub_private.accounts(id,username,display_name,sector) values ($1,'antigo@ceoclubhub','Legado','Direção')", [person]);
  await db.query("insert into hub_private.grants values ($1,'avera',$2,'member',array['salto']),($1,'nezva',$3,'operator',array['salto'])", [person,legacy,other]);
  const sql = readFileSync(require.resolve("../supabase/migrations/20261203180312_hub_native_provisioning.sql"), "utf8");
  await assert.rejects(db.transaction(tx => tx.exec(sql)), /vínculos existentes/);
  await db.query("update hub_private.grants set subject=$1 where app='nezva'",[legacy]);
  await db.transaction(tx => tx.exec(sql));
  await db.transaction(tx => tx.exec(sql));
  assert.deepEqual((await db.query("select subject,reserved_by_hub from hub_private.native_identities")).rows,
    [{subject:legacy,reserved_by_hub:false}]);
  const existing = (await db.query("select hub_private.profile($1) as profile",[person])).rows[0].profile.grants;
  assert.equal(existing.length,2);
  assert.ok(existing.every(g=>g.provision===null && g.subject===legacy));
});
