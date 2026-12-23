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
test("Reports • no cross-account or credential leaks, failure and revocation are explicit", async t=>{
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
  let denied=false, calls=0,invalid=false;
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    calls++;
    const body=JSON.parse(init.body);
    if (new URL(url).host==="db.test"){
      assert.equal(body.p_session_hash,digest(cookie));
      return denied ? Response.json({code:"PT403",message:"Acesso restrito"},{status:403}):
        Response.json({access:"manager",roster,connections:{lyvra:connection,nezva:connection},events:[]});
    }
    if (body.p_app==="nezva") return new Response("",{status:503});
    assert.deepEqual(body,{p_app:"lyvra",p_units:["salto","sorocaba"],p_subjects:[subject,other],
      p_token:connection.token,p_from:"2026-12-01",p_until:"2027-01-01"});
    return Response.json(invalid?[row,row]:[row,{...row,subject:other},{...row,subject:randomUUID()}]);
  });
  const call=async (body={month:"2026-12"},headers={})=>{
    const res={code:200,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;}};
    await hub({method:"POST",url:"/api/hub?action=metrics",headers:{"content-type":"application/json",origin,
      host:"hub.test",cookie:"__Host-hub="+cookie,...headers},body},res);
    return res;
  };
  assert.equal((await call(undefined,{cookie:""})).code,401);
  assert.equal((await call(undefined,{origin:"https://else.test"})).code,403);
  assert.equal((await call({month:"2026-12",role:"support"})).code,400);
  assert.equal(calls,0);
  assert.deepEqual((await call({month:null})).body,{access:"manager"});
  assert.equal(calls,1);
  const result=await call();
  assert.deepEqual(result.body.unavailable,["nezva"]);
  assert.equal(result.body.rows.length,1);
  assert.equal(result.body.rows[0].count,3);
  assert.equal(result.body.roster.length,3);
  for (const secret of [subject,other,connection.token,"fixture","private","nativeUnit"]) assert.ok(!JSON.stringify(result.body).includes(secret));
  invalid=true;
  assert.deepEqual((await call()).body.unavailable,["lyvra","nezva"]);
  denied=true;
  const count=calls;
  assert.equal((await call()).code,403);
  assert.equal(calls,count+1);
});
