import {api, applications, element as el, link} from "./hub-common.js";

const zone="America/Sao_Paulo";
const monthNames=["Janeiro","Fevereiro","Março","Abril","Maio","Junho","Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"];
const dateLabel=new Intl.DateTimeFormat("pt-BR",{timeZone:zone,day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});
const fmt=value=>value.toLocaleString("pt-BR",{maximumFractionDigits:1});
const appName=key=>applications[key]?.name || key;
const distinct=values=>[...new Set(values)];
const sorted=values=>distinct(values).sort((a,b)=>a.localeCompare(b,"pt-BR"));
const total=rows=>rows.reduce((n,r)=>n+r.count,0);
const pad=n=>String(n).padStart(2,"0");
function button(text,action,className="secondary") {
  const b=el("button",className,text);
  b.type="button";
  b.onclick=action;
  return b;
}
function options(select,values,none) {
  const before=select.value;
  select.replaceChildren();
  if (none) select.add(new Option(none,""));
  for (const [value,text] of values) select.add(new Option(text,value));
  if ([...select.options].some(o=>o.value===before)) select.value=before;
}
function distribution(headline,groups,select) {
  const chart=el("div","mt-distribution");
  chart.append(el("h3","",headline));
  const max=Math.max(1,...groups.map(item=>item.count||0));
  for (const item of groups.sort((a,b)=>(b.count??-1)-(a.count??-1))) {
    const row=button("",()=>select(item.id),"mt-bar");
    const track=el("span","mt-track");
    const bar=el("span","");
    bar.style.width=(100*(item.count||0)/max)+"%";
    track.append(bar);
    row.append(el("span","",item.label),track,el("strong","",item.count===null?"Indisponível":fmt(item.count)));
    chart.append(row);
  }
  return chart;
}

function table(headings,records) {
  const container=el("div","mt-table-wrap");
  const node=el("table","mt-table");
  const head=node.createTHead().insertRow();
  for (const title of headings) {
    const th=el("th","",title);
    th.scope="col"; head.append(th);
  }
  const body=node.createTBody();
  for (const cells of records) {
    const row=body.insertRow();
    cells.forEach((item,i)=>{
      const cell=row.insertCell();
      cell.dataset.label=headings[i];
      cell.append(item);
    });
  }
  container.append(node);
  return container;
}

export async function showMetrics(panel) {
  const now=new Intl.DateTimeFormat("sv-SE",{timeZone:zone}).format(new Date());
  const year=Number(now.slice(0,4));
  let data=null, request=0, current="team", page=0, expiryTimer, deadline;
  const main=el("section","mt-panel");
  const head=el("div","mt-head");
  const title=el("div");
  const audience=el("p","mt-overline","Equipe");
  title.append(audience,el("h1","","Métricas"));
  const reload=button("Atualizar",load);
  head.append(title,reload);
  const filters=el("div","mt-filters");
  function field(name,label,change=filter) {
    const group=el("label","",label);
    const select=el("select");
    select.name=name;
    select.onchange=change;
    group.append(select); filters.append(group);
    return select;
  }
  const month=field("month","Mês",load), yearSelect=field("year","Ano",load);
  const system=field("app","Sistema"),unit=field("unit","Unidade");
  const account=field("account","Colaboradora"),action=field("action","Tipo de ação");
  options(month,monthNames.map((name,i)=>[pad(i+1),name]));
  options(yearSelect,Array.from({length:year-2019},(_,i)=>[String(year-i),String(year-i)]));
  month.value=now.slice(5,7);
  const clear=button("Limpar filtros",()=>{
    for (const input of [system,unit,account,action]) input.value="";
    filter();
  },"text-btn");
  const selected=el("div","mt-selected");
  const status=el("p","mt-meta");
  status.setAttribute("role","status");
  selected.append(status,clear);
  const results=el("div","mt-results");
  const info=el("details","mt-info");
  info.append(el("summary","","O que entra nesta conta?"),
    el("p","","Cada ação precisa de uma autora identificada e de um registro salvo. Entrar no sistema, abrir uma tela e testar com a conta de suporte ficam de fora. Cada pessoa é contada uma vez, mesmo usando vários sistemas."),
    el("p","","O painel usa os vínculos ativos do Hub e o histórico disponível em cada sistema. Dias com registro são datas distintas com ações, no horário de São Paulo. Uma pessoa sem registros pode ter feito outras tarefas."),
    el("p","","O volume depende do tipo de tarefa. Para comparar períodos, selecione a mesma unidade e o mesmo tipo de ação."));
  main.append(head,filters,selected,results,info);
  panel.replaceChildren(main);

  function stop(message) {
    request++;
    data=null;
    clearTimeout(expiryTimer);
    panel.replaceChildren(el("h2","","Acesso restrito"),el("p","hint",message),link("/espaco/","Área de trabalho","secondary"));
  }
  function expire() {
    if (deadline && (performance.now()>=deadline || Date.now()>=Date.parse(data?.expiresAt))) stop("O acesso temporário às métricas terminou.");
  }
  document.addEventListener("visibilitychange",expire);
  window.addEventListener("focus",expire);

  async function load() {
    const seq=++request,started=performance.now();
    const period=yearSelect.value+"-"+month.value;
    results.replaceChildren();
    status.textContent="Consultando os registros da equipe…";
    data=null;
    reload.disabled=true;
    for (const input of [system,unit,account,action,clear]) input.disabled=true;
    try {
      const response=await api("metrics",{month:period});
      if (seq!==request) return;
      if (response.month!==period || !Array.isArray(response.rows)) throw new Error("Período indisponível.");
      data=response;
      clearTimeout(expiryTimer);
      deadline=null;
      if (data.expiresAt) {
        deadline=started+data.remainingMs;
        const delay=deadline-performance.now();
        if (!(delay>0)) return stop("O acesso temporário às métricas terminou.");
        expiryTimer=setTimeout(expire,Math.min(2147483647,Math.ceil(delay)+10));
      }
      audience.textContent={ceo:"Direção",manager:"Gestão",leader:"Liderança",support:"Suporte · Modo beta · Consulta de dados reais"}[data.access];
      options(system,sorted(data.roster.map(r=>r.app)).map(id=>[id,appName(id)]),"Todos");
      for (const input of [system,unit,account,action,clear]) input.disabled=false;
      filter();
    } catch (error) {
      if (seq!==request) return;
      if ([401,403].includes(error.status)) return stop(error.message);
      status.textContent="Não foi possível atualizar.";
      results.replaceChildren(el("p","notice",error.message),button("Tentar novamente",load));
    } finally { if (seq===request) reload.disabled=false; }
  }
  function filter() {
    if (!data) return;
    page=0;
    const eligible=data.roster.filter(r=>!system.value || r.app===system.value);
    options(unit,[...new Map(eligible.map(r=>[r.unit,r.unitName]))].sort((a,b)=>a[1].localeCompare(b[1],"pt-BR")),"Todas");
    const local=eligible.filter(r=>!unit.value || r.unit===unit.value);
    options(account,[...new Map(local.map(r=>[r.account,r.name]))].sort((a,b)=>a[1].localeCompare(b[1],"pt-BR")),"Todas");
    const choices=data.rows.filter(matches);
    options(action,sorted(choices.map(r=>r.action)).map(v=>[v,v]),"Todos");
    render();
  }
  function matches(r) {
    return (!system.value || system.value===r.app) && (!unit.value || unit.value===r.unit)
      && (!account.value || account.value===r.account);
  }
  function render() {
    if (!data) return;
    const roster=data.roster.filter(matches);
    const entries=data.rows.filter(r=>matches(r) && (!action.value || r.action===action.value))
      .sort((a,b)=>b.lastAt.localeCompare(a.lastAt));
    const people=new Map(roster.map(r=>[r.account,r.name]));
    const units=new Map(roster.map(r=>[r.unit,r.unitName]));
    const missing=data.unavailable.filter(app=>roster.some(r=>r.app===app));
    const days=distinct(entries.map(r=>r.day)).length;
    const active=distinct(entries.map(r=>r.account)).length;
    const allMissing=roster.length>0 && roster.every(r=>missing.includes(r.app));
    const period=monthNames[Number(month.value)-1]+" de "+yearSelect.value;
    status.textContent=period+" · "+(missing.length ? "Consulta incompleta" : "Horário de São Paulo");
    results.replaceChildren();
    if (missing.length) results.append(el("p","notice","Dados indisponíveis de "+missing.map(appName).join(", ")+". Os totais consideram apenas os sistemas que responderam."));
    if (data.expiresAt) results.append(el("p","mt-note","Gestão temporária até "+dateLabel.format(new Date(Date.parse(data.expiresAt)-1))+" (horário de São Paulo)."));
    if (roster.some(r=>r.app==="re-human") && data.month<="2026-12")
      results.append(el("p","mt-note","O registro do RE-HUMAN começou em 23/12/2026. O histórico anterior não está disponível."));
    if (roster.some(r=>r.app==="mentoria"))
      results.append(el("p","mt-note","Na Mentoria, entram as alterações de cobrança feitas pela equipe financeira."));
    if (!roster.length) { results.append(el("p","empty","Nenhuma colaboradora com vínculo ativo para estes filtros.")); return; }
    const stats=el("div","mt-stats");
    for (const [name,value] of [
      ["Ações registradas",fmt(total(entries))],["Pessoas com registro",active+" de "+people.size],
      ["Dias com registro",fmt(days)],["Ações por dia ativo",days?fmt(total(entries)/days):"—"]
    ]) {
      const item=el("div");
      item.append(el("span","",name),el("strong","",allMissing?"—":value)); stats.append(item);
    }
    results.append(stats);
    const content=el("section","mt-content");
    const nav=el("div","mt-nav");
    for (const [id,label] of [["team","Equipe"],["breakdown","Distribuição"],["log","Registro de ações"]]) {
      const tab=button(label,()=>{current=id;page=0;render();},"mt-tab");
      tab.setAttribute("aria-pressed",String(current===id));
      nav.append(tab);
    }
    content.append(nav);
    if (!entries.length && !allMissing) content.append(el("p","mt-note","Nenhuma ação encontrada nos registros disponíveis para estes filtros."));
    if (current==="team") {
      const records=[...people].map(([id,name])=>{
        const own=entries.filter(r=>r.account===id);
        const apps=distinct(roster.filter(r=>r.account===id).map(r=>r.app));
        const partial=apps.some(app=>missing.includes(app));
        const none=apps.every(app=>missing.includes(app));
        const n=distinct(own.map(r=>r.day)).length;
        const person=el("div","mt-name");
        person.append(button(name,()=>{account.value=id;current="log";filter();},"mt-person"),
          el("small","",apps.map(appName).join(" · ")));
        const count=el("strong","",none?"—":fmt(total(own)));
        if (partial) count.append(el("small","",none?"Indisponível":"Parcial"));
        return [person,count,none?"—":fmt(n),n?fmt(total(own)/n):"—",own.length?dateLabel.format(new Date(own[0].lastAt)):"—"];
      });
      content.append(table(["Colaboradora","Ações","Dias ativos","Ações/dia","Última ação"],records));
    } else if (current==="breakdown") {
      const apps=sorted(roster.map(r=>r.app)).map(id=>({id,label:appName(id),
        count:missing.includes(id)?null:total(entries.filter(r=>r.app===id))}));
      const actions=sorted(entries.map(r=>r.action)).map(id=>({id,label:id,count:total(entries.filter(r=>r.action===id))}));
      content.append(distribution("Ações por sistema",apps,id=>{system.value=id;current="team";filter();}));
      if (actions.length) content.append(distribution("Ações por tipo",actions,id=>{action.value=id;current="log";filter();}));
    } else {
      const pager=el("div","mt-pager");
      pager.append(el("span","","Por dia, tipo e colaboradora"));
      const pages=Math.ceil(entries.length/30);
      if (pages>1) {
        const back=button("Anterior",()=>{page--;render();});
        const next=button("Próxima",()=>{page++;render();});
        back.disabled=page===0; next.disabled=page+1===pages;
        pager.append(back,el("span","",(page+1)+" de "+pages),next);
      }
      content.append(pager);
      if (entries.length) content.append(table(["Último registro","Colaboradora","Sistema","Unidade","Ação","Qtd."],
        entries.slice(page*30,(page+1)*30).map(r=>[dateLabel.format(new Date(r.lastAt)),people.get(r.account),appName(r.app),
          units.get(r.unit),r.action,fmt(r.count)])));
    }
    results.append(content);
  }
  await load();
}
