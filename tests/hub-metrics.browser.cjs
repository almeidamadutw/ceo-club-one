// Runs the shipped Hub entry points offline with fictitious accounts and activity.
const {chromium}=require(process.env.PLAYWRIGHT_PATH || "playwright");
const fs=require("fs");
const path=require("path");
const assert=require("node:assert/strict");
const root=path.resolve(__dirname,"../dist");
const employee="00000000-0000-4000-8000-000000000011",colleague="00000000-0000-4000-8000-000000000022",manager="00000000-0000-4000-8000-000000000033";
const fakeHost="https://preview.example.test";
const teamName="Colega de exemplo",ownName="Perfil de exemplo";
const day="2026-12-29";
const base={app:'nezva',unit:'salto',unitName:"Salto de Pirapora"};
const own={...base,account:employee,name:ownName},other={...base,account:colleague,name:teamName};
const actions=[
 {...base,account:employee,day:'2026-12-28',lastAt:'2026-12-28T13:00:00Z',count:2,area:'Planejamentos',action:"Rascunho salvo"},
 {...base,account:employee,day,lastAt:day+'T13:15:00Z',count:3,area:'Planejamentos',action:"Planejamento finalizado"},
 {...base,account:employee,day,lastAt:day+'T15:00:00Z',count:1,area:'Protocolo',action:"Agendamento registrado"},
 {...base,account:colleague,day,lastAt:day+'T15:15:00Z',count:31,area:'Planejamentos',action:"Planejamento editado"}
];
const rowForMonth=(month,r)=>({...r,day:month+r.day.slice(7),lastAt:month+r.lastAt.slice(7)});
async function run(browser,width,role,scenario='standard') {
 const page=await browser.newPage({viewport:{width,height:width>700?900:844},timezoneId:"America/Sao_Paulo",locale:"pt-BR"});
 page.setDefaultTimeout(10000);
 const errors=[];const calls=[];
 page.on("pageerror",err=>errors.push(String(err)));
 await page.clock.setFixedTime(new Date(day+'T17:00:00Z'));
 const isSelf=role==='self', id=isSelf?employee:manager;
 const user={id,displayName:isSelf?ownName:'Gestão de exemplo',sector:'Administrativo / Clínico',grants:[{app:'nezva',role:isSelf?'operator':'admin',embedded:true,ready:true}]};
 let changed=false, mixed=false, hold=false;
 await page.route('**/*',async route=>{
  const req=route.request();const u=new URL(req.url());
  if (u.origin!==fakeHost) return route.abort();
  if (u.pathname==="/api/central-support") return route.fulfill({json:{role:"approver"}});
  if(u.pathname==="/api/hub") {
   const action=u.searchParams.get('action');
   if(action==='workspace-session'||action==='session')return route.fulfill({json:{user}});
   if(action!=='metrics'){errors.push("unexpected "+action);return route.fulfill({status:403,json:{error:'unexpected'}})}
   const body=req.postDataJSON();
   if(Object.keys(body).join(',')!=='month')errors.push("invalid filters: "+Object.keys(body).join());
   const {month}=body;
   calls.push(month);
   const viewer=changed?colleague:id;
   if(!month)return route.fulfill({json:{access:role}});
   const roster=isSelf ? [changed ? other : own]:[own,other];
   if(mixed && scenario==='mixedRoster')roster.push(other);
   if(hold)await new Promise(done=>setTimeout(done,200));
   const rows=actions.filter(row=>!isSelf||row.account===viewer||mixed&&scenario==='mixedRows').map(row=>rowForMonth(month,row));
   return route.fulfill({json:{access:role,viewer,month,roster,areas:{nezva:['Planejamentos','Protocolo']},rows,unavailable:[]}});
  }
  const file=path.join(root,u.pathname.endsWith("/")?u.pathname+"index.html":u.pathname);
  if(file.startsWith(root+'/')&&fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
  if(!/\.(png|webp|svg|ico|woff2)$/.test(u.pathname))errors.push('unmapped file '+u.pathname);
  return route.fulfill({status:204});
 });
 const btn=name=>page.getByRole("button",{name,exact:true});
 const count=async n=>{
   await page.waitForFunction(num=>document.querySelector('.mt-stats strong')?.textContent===String(num),n);
 };
 const minWidth=async label=>{
   const dims=await page.evaluate(()=>({viewport:innerWidth,scroll:document.documentElement.scrollWidth,body:document.body.scrollWidth,panel:document.querySelector('#panel').getBoundingClientRect().width}));
   assert.ok(dims.scroll<=dims.viewport+1,JSON.stringify({width,role,label,dims}));
 };
 try {
  const url=fakeHost+(scenario==="central"?"/suporte/?aba=metricas":"/espaco/?app=metricas");
  if(scenario==="standard") {
    await page.goto(fakeHost+"/espaco/");
    const shortcut=page.locator('.app-grid [href="/espaco/?app=metricas"]');
    await shortcut.waitFor();
    assert.equal(await page.locator('#rail-apps [aria-label=Métricas]').count(),1);
    assert.equal(await page.locator('#menu [href="/espaco/?app=metricas"]').count(),1);
    assert.ok((await shortcut.innerText()).includes(isSelf?"Minhas ações e resultados":"Ações e produtividade da equipe"));
    await minWidth('menu');
    await shortcut.click();
  } else await page.goto(url);
  await page.getByRole("heading",{name:isSelf?"Minhas métricas":"Métricas da equipe",exact:true}).waitFor();
  await page.locator('#rail-apps [aria-label=Métricas][aria-current=page]').waitFor({state:"attached"});
  assert.equal(page.url(),url);
  await count(isSelf?6:37);
  const account=page.locator('select[name=account]');
  assert.equal(await account.isVisible(),!isSelf);
  assert.equal(await btn('Equipe').count(),isSelf?0:1);
  await minWidth('main');
  if (isSelf){
    assert.equal(await account.locator("option").count(),0);
    assert.ok(!(await page.locator('#panel').textContent()).includes(teamName));
    assert.equal(await page.getByRole('heading',{name:'Minhas ações por tipo'}).count(),1);
    assert.equal(await page.locator('.mt-charts .mt-bar').count(),3);
    assert.equal(await page.getByRole('heading',{name:'Ações por colaboradora'}).count(),0);
  } else {
    assert.equal(await page.locator('.mt-content .mt-person').count(),2);
    assert.equal(await account.locator("option").count(),3);
    await account.selectOption({value:colleague}); await count(31);
    await btn("Limpar filtros").click(); await count(37);
  }
  if(scenario==='standard') {
    await btn('Hoje').click();await count(isSelf?4:35);
    await btn('Semana').click();await count(isSelf?6:37);
    await btn("Personalizado").click();await count(isSelf?6:37);
    await page.locator("[name=from]").fill("2026-11-28");
    await page.locator("[name=to]").fill("2026-12-29");
    await btn("Aplicar").click();await count(isSelf?12:74);
    assert.ok(calls.includes('2026-11'));
    await minWidth('custom range');
    await btn("Mês").click(); await count(isSelf?6:37);
    await page.locator("select[name=month]").selectOption({value:"11"});
    await page.waitForFunction(()=>document.querySelector('.mt-update button')?.disabled===false);
    await count(isSelf?6:37);
    await btn("Registro de ações").click();await page.locator(".mt-table").waitFor();
    assert.equal(await page.locator(".mt-table tbody tr").count(),isSelf?3:4);
    assert.equal((await page.locator(".mt-table thead").textContent()).includes("Colaboradora"),!isSelf);
    assert.equal((await page.locator(".mt-content").textContent()).includes(teamName),!isSelf);
    await minWidth("log");
    await page.locator('select[name=action]').selectOption({value:'Rascunho salvo'});
    await count(2);
    assert.equal(await page.locator(".mt-table tbody tr").count(),1);
    await btn("Limpar filtros").click();
    await count(isSelf?6:37);
    await btn("Distribuição").click();
    await minWidth('breakdown');
    assert.ok(await page.locator('.mt-groups .mt-bar').count()>1);
    if(isSelf){
     await page.locator('.mt-charts .mt-bar').filter({hasText:"Planejamento finalizado"}).click();
     await count(3);
     assert.equal(await page.locator(".mt-table tbody tr").count(),1);
    }
  }
  if(scenario==='mixedRows'||scenario==='mixedRoster')mixed=true;
  else changed=true;
  if(scenario==='background'){
    hold=true;
    await page.evaluate(()=>{Object.defineProperty(document,"hidden",{value:true,configurable:true});document.dispatchEvent(new Event("visibilitychange"))});
    assert.ok(await page.locator('.mt-panel').isHidden(),'content visible in background');
    await page.evaluate(()=>{Object.defineProperty(document,"hidden",{value:false,configurable:true});document.dispatchEvent(new Event("visibilitychange"))});
    assert.ok(await page.locator('.mt-panel').isHidden(),'content appeared before validated');
  } else await btn('Atualizar').click();
  await page.getByRole('heading',{name:'Acesso restrito'}).waitFor();
  assert.equal(await page.locator('.mt-panel').count(),0);
  assert.ok(!(await page.locator('#panel').textContent()).includes(teamName));
  assert.deepEqual(errors,[]);
  console.log('ok',width,role,scenario);
 } catch(e){
  console.error('FAIL',width,role,scenario,e.message,errors,calls, (await page.locator('#panel').innerText()).slice(0,600));
  throw e;
 } finally {await page.close()}
}
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true});
 const cases=[[1366,'self'],[390,'self'],[1366,'manager'],[390,'manager'],[1366,'self','mixedRows'],[1366,'self','mixedRoster'],[1366,'self','background'],[390,'manager','background'],[1366,'self','central']];
 try{for (const args of cases) await run(b,...args)}finally{await b.close()}
})().catch(error=>{console.error(error);process.exitCode=1;});
