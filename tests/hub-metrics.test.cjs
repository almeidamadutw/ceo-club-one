"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {period}=require("../lib/hub-metrics");
const hub=require("../api/hub");
const {digest}=require("../lib/hub-auth");

test("Reports • boundary across years, invalid month and leap February",()=>{
  assert.deepEqual(period("2026-12"),{p_from:"2026-12-01",p_until:"2027-01-01"});
  assert.equal(period("2028-02").p_until,"2028-03-01");
  for (const month of ["2026-00","2026-13","202610","2026-12-01",[],undefined]) assert.throws(()=>period(month),{status:400});
});
test("Only the OIDC gateway may ask the database for a metrics plan",async()=>{
  const {createRpcGateway}=await import("../supabase/functions/ceo-hub-rpc/gateway.ts");
  const call=createRpcGateway({serviceKey:"fixture",verify:async token=>token==="valid",send:async()=>Response.json({ok:true})});
  const run=(args,bearer="valid")=>call(new Request("https://example.org",{method:"POST",
    headers:{Authorization:"Bearer "+bearer,"Content-Type":"application/json"},
    body:JSON.stringify({functionName:"hub_metrics_context",args})}));
  const args={p_session_hash:"x",p_native_hash:null,p_month:"2026-12-01"};
  assert.equal((await run(args)).status,200);
  assert.equal((await run({...args,actor:"manager"})).status,400);
  assert.equal((await run(args,"other")).status,401);
});
function metricsFixture(t) {
  const origin="https://hub.test";
  const env={HUB_ORIGIN:origin,HUB_SUPABASE_URL:"https://db.test",HUB_SUPABASE_SERVICE_ROLE_KEY:"fake-key"};
  const saved={...process.env};
  Object.assign(process.env,env);
  t.after(()=>{for(const k of Object.keys(env)) if (saved[k]===undefined) delete process.env[k]; else process.env[k]=saved[k];});
  const a=randomUUID(),b=randomUUID(),subject=randomUUID(),other=randomUUID(),cookie="A".repeat(43);
  const roster=[{account:a,name:"A",app:"lyvra",subject,unit:"salto",unitName:"Salto",nativeUnit:"salto"},
    {account:b,name:"B",app:"lyvra",subject:other,unit:"sorocaba",unitName:"Sorocaba",nativeUnit:"sorocaba"},
    {account:b,name:"B",app:"nezva",subject:randomUUID(),unit:"sorocaba",unitName:"Sorocaba",nativeUnit:"casal-odonto-sorocaba"}];
  const connection={apiKey:"sb_publishable_fixture",token:"T".repeat(43)};
  const row={day:"2026-12-31",unit:"salto",subject,count:3,lastAt:"2027-01-01T02:55:00Z",action:"Cobrança",private:"ignore"};
  const plan={access:"manager",roster,connections:{lyvra:connection,nezva:connection},events:[]};
  const fixture={plan,connection,calls:0,denied:false,lyvra:[row,{...row,subject:other},{...row,subject:randomUUID()}],
    nezva:()=>new Response("",{status:503})};
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    fixture.calls++;
    const body=JSON.parse(init.body);
    if (new URL(url).host==="db.test"){
      assert.equal(body.p_session_hash,digest(cookie));
      return fixture.denied ? Response.json({code:"PT403",message:"Acesso restrito"},{status:403}):Response.json(plan);
    }
    if (body.p_app==="nezva") return fixture.nezva(body);
    assert.deepEqual(body,{p_app:"lyvra",p_units:["salto","sorocaba"],p_subjects:[subject,other],
      p_token:connection.token,p_from:"2026-12-01",p_until:"2027-01-01"});
    return Response.json(fixture.lyvra);
  });
  fixture.call=async (body={month:"2026-12"},headers={})=>{
    const res={code:200,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;}};
    await hub({method:"POST",url:"/api/hub?action=metrics",headers:{"content-type":"application/json",origin,
      host:"hub.test",cookie:"__Host-hub="+cookie,...headers},body},res);
    return res;
  };
  return fixture;
}
test("Reports • no cross-account or credential leaks, failure and revocation are explicit", async t=>{
  const fixture=metricsFixture(t);
  const {call,connection,plan:{roster}}=fixture;
  assert.equal((await call(undefined,{cookie:""})).code,401);
  assert.equal((await call(undefined,{origin:"https://else.test"})).code,403);
  assert.equal((await call({month:"2026-12",role:"support"})).code,400);
  assert.equal(fixture.calls,0);
  assert.deepEqual((await call({month:null})).body,{access:"manager"});
  assert.equal(fixture.calls,1);
  const result=await call();
  assert.deepEqual(result.body.unavailable,["nezva"]);
  assert.equal(result.body.rows.length,1);
  assert.equal(result.body.rows[0].count,3);
  assert.equal(result.body.roster.length,3);
  for (const secret of [...roster.map(r=>r.subject),connection.token,"fixture","private","nativeUnit"]) assert.ok(!JSON.stringify(result.body).includes(secret));
  fixture.lyvra.push(fixture.lyvra[0]);
  assert.deepEqual((await call()).body.unavailable,["lyvra","nezva"]);
  fixture.denied=true;
  const count=fixture.calls;
  assert.equal((await call()).code,403);
  assert.equal(fixture.calls,count+1);
});

test("Métricas individuais • autor da sessão, unidade e recusa de totais de terceiros",async t=>{
  const f=metricsFixture(t);
  const [other,,own]=f.plan.roster;
  f.plan.access="self";
  f.plan.actor=own.account;
  f.plan.roster=[own];
  const event={subject:own.subject,unit:own.nativeUnit,day:"2026-12-04",lastAt:"2026-12-04T15:00:00Z",action:"Planejamento finalizado",count:2};
  let sent;
  f.nezva=body=>{
    sent=body;
    return Response.json([event,{...event,subject:other.subject,count:150},{...event,unit:"casal-odonto-salto",count:300}]);
  };
  for(const key of ["account","subject","role","app","unit","access","viewer","actor"]) {
    assert.equal((await f.call({month:"2026-12",[key]:other.account})).code,400);
  }
  assert.equal(f.calls,0);
  assert.deepEqual((await f.call({month:null})).body,{access:"self"});
  assert.equal(f.calls,1);
  const res=await f.call();
  assert.equal(res.code,200);
  assert.deepEqual(sent.p_subjects,[own.subject]);
  assert.deepEqual(sent.p_units,[own.nativeUnit]);
  assert.equal(res.body.viewer,own.account);
  assert.deepEqual(res.body.roster.map(r=>r.account),[own.account]);
  assert.deepEqual(res.body.rows.map(r=>[r.account,r.count]),[[own.account,2]]);
  assert.deepEqual(Object.keys(res.body.areas),["nezva"]);
  for(const value of [other.account,other.subject,own.subject,f.connection.token]) assert.ok(!JSON.stringify(res.body).includes(value));
  for (const roster of [[],[other],[own,other]]) {
    const calls=f.calls;
    f.plan.roster=roster;
    assert.equal((await f.call()).code,403);
    assert.equal(f.calls,calls+1);
  }
  f.plan.roster=[own];
  delete f.plan.actor;
  assert.equal((await f.call()).code,403);
});

test("Métricas • sessão expirada não assume a identidade da Central",async t=>{
  const f=metricsFixture(t);
  let calls=0;
  t.mock.method(globalThis,"fetch",async()=>{
    calls++;
    return Response.json({code:"PT401",message:"Sessão expirada"},{status:401});
  });
  const stale="__Host-hub="+"A".repeat(43)+"; __Host-hub-mentoria="+"B".repeat(43);
  assert.equal((await f.call(undefined,{cookie:stale})).code,401);
  assert.equal(calls,1);
});

function nezvaFixture(t) {
  const fixture=metricsFixture(t);
  const {subject,nativeUnit}=fixture.plan.roster[2];
  fixture.row={subject,unit:nativeUnit,day:"2026-12-31",lastAt:"2027-01-01T02:59:59Z",
    action:"Contato registrado",count:2,procedure:"protocolo",channel:"ligacao",outcome:"sem_resposta"};
  fixture.rows=[fixture.row];
  fixture.nezva=()=>Response.json(fixture.rows);
  return fixture;
}

test("Reports • procedure, channel and outcome distinguish otherwise equal NEZVA groups",async t=>{
  const fixture=nezvaFixture(t);
  const {row,plan:{roster}}=fixture;
  const variants=[{}, {procedure:"ortodontia"}, {channel:"whatsapp"}, {channel:"ligacao_whatsapp"}, {outcome:"agendado"}];
  fixture.rows=variants.map(change=>({...row,...change,patient:"sensitive",notes:"sensitive",
    account:roster[0].account,app:"lyvra",role:"support"}));
  // Discard out-of-scope pairs before inspecting their classifications.
  fixture.rows.push({...row,subject:roster[0].subject,procedure:"sensitive"},
    {...row,unit:"casal-odonto-salto",channel:"sensitive"});
  const result=await fixture.call();
  assert.equal(result.code,200);
  assert.deepEqual(result.body.unavailable,[]);
  assert.equal(result.body.access,"manager");
  assert.deepEqual(result.body.rows.filter(r=>r.app==="nezva"),variants.map(change=>({
    account:roster[2].account,app:"nezva",unit:"sorocaba",day:"2026-12-31",lastAt:"2027-01-01T02:59:59.000Z",
    action:"Contato registrado",count:2,procedure:"protocolo",channel:"ligacao",outcome:"sem_resposta",...change
  })));
  assert.doesNotMatch(JSON.stringify(result.body),/sensitive|patient|notes|nativeUnit|subject|role/);
});

test("Reports • duplicate or invalid NEZVA groups fail only that source",async t=>{
  const fixture=nezvaFixture(t);
  const {row}=fixture;
  // Invalid data has a distinct action so duplicate checks cannot hide missing validation.
  for (const change of [
    {action:row.action}, {action:row.action,count:7}, {procedure:"sensitive"}, {channel:["whatsapp"]},
    {outcome:"sensitive"}, {count:1.5}, {count:0}, {lastAt:"not a date"},
    {lastAt:"2027-01-01T03:00:00Z"}, {day:"2027-01-01",lastAt:"2027-01-01T03:00:00Z"}
  ]) {
    fixture.rows=[row,{...row,action:"Agendamento",...change}];
    const {code,body}=await fixture.call();
    assert.equal(code,200);
    assert.deepEqual(body.unavailable,["nezva"],JSON.stringify(change));
    assert.deepEqual(body.rows.map(r=>[r.app,r.count]),[["lyvra",3]]);
    assert.doesNotMatch(JSON.stringify(body),/sensitive/);
  }
});

test("Reports • unrecognized access and invalid bindings cannot request source data",async t=>{
  const fixture=nezvaFixture(t);
  fixture.plan.access="operator";
  assert.equal((await fixture.call()).code,403);
  fixture.plan.access="manager";
  fixture.plan.roster[2].subject="sensitive";
  const result=await fixture.call();
  assert.equal(result.code,503);
  assert.doesNotMatch(JSON.stringify(result.body),/sensitive|roster|rows/);
  assert.equal(fixture.calls,2);
});

test("Reports • a temporary grant expiring during refresh cannot return metrics",async t=>{
  const fixture=nezvaFixture(t);
  let now=Date.parse("2026-12-31T20:00:00Z");
  t.mock.method(Date,"now",()=>now);
  fixture.plan.expiresAt=new Date(now+1000).toISOString();
  const before=await fixture.call();
  assert.equal(before.body.remainingMs,1000);
  assert.equal(before.body.rows.length,2);
  fixture.nezva=()=>{
    now+=1000;
    return Response.json(fixture.rows);
  };
  const result=await fixture.call();
  assert.equal(result.code,403);
  assert.deepEqual(result.body,{error:"O acesso temporário às métricas terminou."});
  assert.equal((await fixture.call({month:null})).code,403);
});

test("LYVRA • apenas canais explícitos entram nos filtros de contato",async t=>{
  const f=metricsFixture(t);
  const row=f.lyvra[0];
  f.lyvra=["Contato de cobrança registrado","Contato de cobrança registrado · WhatsApp",
    "Tentativa sem contato · Ligação","Contato de cobrança registrado · E-mail","Promessa registrada"].map(action=>({...row,action}));
  const {body}=await f.call();
  assert.deepEqual(body.rows.map(r=>r.channel),[undefined,"whatsapp","ligacao","email",undefined]);
});

test("Métricas • áreas e passos só no sistema autorizado e sem texto livre",async t=>{
  const f=nezvaFixture(t);
  const profile=f.plan.roster[2];
  profile.app="avera";
  f.plan.connections.avera=f.plan.connections.nezva;
  const first={...f.row,action:"Tentativa de contato",area:"Follow-up",step:"jornada_1"};
  const fixture=await import("../dist/assets/metrics-model.js");
  assert.equal(fixture.labels.step[first.step],"1º passo");
  const original=globalThis.fetch;
  let rows=[first,{...first,step:"jornada_2"}];
  t.mock.method(globalThis,"fetch",async(url,init)=>JSON.parse(init.body).p_app==="avera"?
    Response.json(rows):original(url,init));
  const res=await f.call();
  assert.deepEqual(res.body.unavailable,[]);
  assert.deepEqual(res.body.rows.filter(r=>r.app==="avera").map(r=>r.step),["jornada_1","jornada_2"]);
  assert.ok(res.body.areas.avera.includes("Follow-up"));
  assert.ok(!Object.hasOwn(res.body.areas,"nezva"));
  for (const extra of [{area:"texto livre"},{step:"texto livre"},{area:"Planejamentos"}]) {
    rows=[{...first,...extra}];
    const {body}=await f.call();
    assert.deepEqual(body.unavailable,["avera"]);
    assert.doesNotMatch(JSON.stringify(body),/texto livre/);
  }
});
