"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const api = require("../api/hub");
const {digest,opaque} = require("../lib/hub-auth");
const {auditContext} = require("../lib/hub-audit");

test("Identificador persistente separado das credenciais e sem IP ou navegador vindos do corpo",()=>{
  const headers={"user-agent":"Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36 Edg/120.0",
    "x-forwarded-for":"192.0.2.8","x-vercel-forwarded-for":"2001:db8::2"};
  const initial = auditContext({headers});
  assert.match(initial.cookie,/^__Host-hub-browser=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000$/);
  assert.equal(initial.audit.browser,"Edge · Windows");
  assert.equal(initial.audit.ip,"2001:db8::2");
  assert.equal(initial.exists,false);
  const shared={"cookie":"__Host-hub="+opaque()+"; "+initial.cookie.split(";")[0],"x-forwarded-for":"192.0.2.9"};
  const next=auditContext({headers:shared});
  assert.equal(next.exists,true);
  assert.equal(next.audit.deviceHash,initial.audit.deviceHash);
  assert.equal(next.audit.ip,null);
  assert.notEqual(auditContext({headers}).audit.deviceHash,initial.audit.deviceHash);
  assert.notEqual(auditContext({headers:{cookie:"__Host-hub-browser=bad"}}).audit.deviceHash,initial.audit.deviceHash);
});

test("Auditoria • API exige sessão e origem, restringe payload e usa somente o vínculo confirmado no banco",async t=>{
  const origin="https://hub.test", secret=opaque(), cookie="__Host-hub="+secret, id=randomUUID();
  const old=process.env, originalFetch=global.fetch;
  process.env={...old,HUB_ORIGIN:origin,HUB_SUPABASE_URL:"https://db.test",HUB_SUPABASE_SERVICE_ROLE_KEY:"test-only"};
  t.after(()=>{process.env=old;global.fetch=originalFetch;});
  const sent=[];
  global.fetch=async (url,opt)=>{
    const body=JSON.parse(opt.body);
    sent.push([url.pathname,body]);
    if(body.operation==="session") return Response.json({grants:[]});
    return Response.json({code:"PT403",message:"Restrito."},{status:403});
  };
  const run=async(action,body={},overrides={})=>{
    const res={headers:{},statusCode:200,setHeader(name,val){this.headers[name]=val;},
      status(n){this.statusCode=n;return this;},json(data){this.data=data;return this;}};
    return api({method:body===null?"GET":"POST",url:"/api/hub?action="+action,body,
      headers:{"content-type":"application/json",origin,cookie,...overrides}},res);
  };
  assert.equal((await run("access-audit",null)).statusCode,405);
  assert.equal((await run("access-audit",{},{cookie:""})).statusCode,401);
  assert.equal((await run("access-audit",{},{origin:"https://other.test"})).statusCode,403);
  assert.equal((await run("access-audit",{isSupport:true})).statusCode,400);
  assert.equal((await run("review-access-alert",{id,username:"outsider"})).statusCode,400);
  assert.equal((await run("review-access-alert",{id:"bad"})).statusCode,400);
  assert.deepEqual(sent,[]);
  assert.equal((await run("access-audit")).statusCode,403);
  assert.equal((await run("review-access-alert",{id})).statusCode,403);
  assert.deepEqual(sent,[null,id].map(p_review_id=>["/rest/v1/rpc/hub_access_audit",{p_session_hash:digest(secret),p_review_id}]));
  const page = await run("central-session",null);
  assert.equal(sent.at(-1)[1].input.audit.area,"central");
  assert.match(page.headers["Set-Cookie"],/^__Host-hub-browser=/);
  assert.doesNotMatch(JSON.stringify(page.data),/deviceHash|browser|tokenHash/);
  assert.match(page.headers["Cache-Control"],/no-store/);
});

test("Ponte do HUB aceita somente os parâmetros de auditoria verificados",async()=>{
  const {createRpcGateway}=await import("../supabase/functions/ceo-hub-rpc/gateway.ts");
  const gateway=createRpcGateway({serviceKey:"fake-test",verify:async b=>b==="ok",send:async()=>Response.json({sessions:[],alerts:[]})});
  const call=async(args,b="ok")=>(await gateway(new Request("https://example.org",{method:"POST",
    headers:{Authorization:"Bearer "+b,"Content-Type":"application/json"},
    body:JSON.stringify({functionName:"hub_access_audit",args})}))).status;
  const args={p_session_hash:digest(opaque()),p_review_id:null};
  assert.equal(await call(args),200);
  assert.equal(await call({...args,p_review_id:randomUUID()}),200);
  assert.equal(await call({...args,p_review_id:"invalid"}),400);
  assert.equal(await call({...args,companyId:randomUUID()}),400);
  assert.equal(await call(args,"invalid"),401);
});
