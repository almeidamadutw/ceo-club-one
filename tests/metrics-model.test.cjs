const test=require("node:test");
const assert=require("node:assert/strict");
const model=import("../dist/assets/metrics-model.js");

test("Calendário de São Paulo, segunda-feira, meses incompletos e virada do ano",async()=>{
  const {period,daily}=await model;
  assert.deepEqual(period("week","2027-01-03"),{from:"2026-12-28",to:"2027-01-03",months:["2026-12","2027-01"]});
  assert.equal(period("month","2026-12-28","2026-12").to,"2026-12-28");
  assert.equal(period("month","2029-05-23","2028-02").to,"2028-02-29");
  const custom=(from,to)=>period("custom","2027-01-01",null,from,to);
  assert.throws(()=>custom("2026-02-29","2026-03-02"));
  assert.throws(()=>custom("2026-03-02","2026-03-01"));
  assert.throws(()=>custom("2025-01-01","2026-01-03"));
  assert.equal(custom("2026-01-01","2027-01-02").months.length,13);
  assert.deepEqual(daily([{day:"2026-12-31",count:3},{day:"2026-12-31",count:4}],
    custom("2026-12-30","2027-01-01")).map(r=>r.count),[0,7,0]);
});

test("Período personalizado não soma duas vezes, nem mistura perfis ou fontes parciais",async()=>{
  const {period,combine,team,total,byGroup}=await model;
  const range=period("week","2027-01-01");
  const roster=[{account:"a",app:"nezva",name:"A",unit:"salto"},
    {account:"a",app:"avera",name:"A",unit:"salto"},{account:"b",app:"avera",name:"B",unit:"salto"}];
  const row=(day,count,i=0)=>({...roster[i],day,lastAt:day+"T15:40:00.000Z",count,action:"Contato",outcome:"agendado"});
  const a={access:"manager",month:"2026-12",roster,rows:[row("2026-12-27",21),row("2026-12-30",2),row("2026-12-31",9,2)],unavailable:[]};
  const b={access:"manager",month:"2027-01",roster:roster.slice().reverse(),rows:[row("2027-01-01",5),row("2027-01-02",15)],unavailable:["avera"]};
  const {rows,unavailable}=combine([a,b],range);
  assert.equal(total(rows),7);
  assert.deepEqual(byGroup(rows,"outcome"),[{id:"agendado",count:7}]);
  const [one,two]=team(roster,rows,unavailable);
  assert.equal(one.last,rows[0].lastAt);
  assert.equal(one.days,2);
  assert.equal(one.partial,true);
  assert.equal(one.count,7);
  assert.equal(two.count,null);
  assert.throws(()=>combine([a,{...b,roster:roster.slice(1)}],range));
  assert.throws(()=>combine([a,{...b,access:"support"}],range));
  assert.throws(()=>combine([a,a],range));
});

test("Sistemas • diferencia zero, indisponível e atribuição única por área",async()=>{
  const {systems,isContact,metricLabel}=await model;
  const roster=[{app:"lyvra",account:1},{app:"lyvra",account:1},{app:"sterya",account:2},{app:"re-human",account:3}];
  const rows=["Promessa registrada","Negociação registrada","Contato de cobrança registrado · WhatsApp","Análise de boleto registrada"]
    .map(action=>({app:"lyvra",area:"Cobrança",action,account:1,count:1}));
  const [finance,materials,hr]=systems(roster,rows,["re-human"],{lyvra:["Cobrança","Notas fiscais"],sterya:["Peças"],"re-human":["Ponto"]});
  assert.equal(finance.people,1);
  assert.equal(finance.count,4);
  assert.equal(finance.areas[0].count,4);
  assert.equal(finance.areas[1].count,0);
  assert.equal(materials.count,0);
  assert.equal(hr.count,null);
  assert.equal(hr.areas[0].count,null);
  assert.equal(rows.filter(isContact).length,3);
  assert.equal(metricLabel("area","Follow-up"),"Follow-up");
  assert.equal(metricLabel("outcome","parcial"),"Recebimento parcial");
});
