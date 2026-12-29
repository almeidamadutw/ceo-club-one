import {api, applications, element as el, link} from "./hub-common.js";
import {labels, isContact, metricLabel, systems, pad, today, period, combine, total, distinct, byGroup, team} from "./metrics-model.js";
import {button, bars, timeline, fmt, icon, dayLabel} from "./metrics-charts.js";

const zone="America/Sao_Paulo";
const monthNames=["Janeiro","Fevereiro","Março","Abril","Maio","Junho","Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"];
const dateLabel=new Intl.DateTimeFormat("pt-BR",{timeZone:zone,day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});
const appName=key=>applications[key]?.name || key;
const sorted=values=>distinct(values).sort((a,b)=>a.localeCompare(b,"pt-BR"));
function options(select,values,none) {
  const before=select.value;
  select.replaceChildren();
  if (none) select.add(new Option(none,""));
  for (const [value,text] of values) select.add(new Option(text,value));
  if ([...select.options].some(o=>o.value===before)) select.value=before;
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

const clock=new Intl.DateTimeFormat("pt-BR",{timeZone:zone,timeStyle:"medium"});
const emptyError="O acesso temporário às métricas terminou.";
const accessTitle={self:"Visão individual",ceo:"Direção",manager:"Gestão",leader:"Liderança",support:"Suporte · Modo beta · Dados reais"};
const planningActions=["Planejamento marcado como feito","Planejamento finalizado","Planejamento editado","Rascunho salvo",
  "Marcação de planejamento desfeita","Planejamento excluído","Revisão de planejamento registrada","Correção de planejamento solicitada"];
const isPlanning=r=>r.app==="nezva"&&planningActions.includes(r.action);
const categories=new Map([["@contacts",["Contatos e tentativas",isContact]],["@plans",["Ações de planejamento",isPlanning]]]);
function matchesAction(r,choice) {
  return !choice || (categories.has(choice)?categories.get(choice)[1](r):r.action===choice);
}
function stacked(main,detail) {
  const wrapper=el("div","mt-name");
  wrapper.append(main);
  if (detail) wrapper.append(el("small","",detail));
  return wrapper;
}

export async function showMetrics(panel,viewer) {
  const now=today(),year=Number(now.slice(0,4));
  let mode="month",data=null,request=0,current="team",page=0,expiryTimer,deadline,until,refreshTimer;
  let selectedDay="",lastSync=0,closed=false,loading=false,personal=false;
  const main=el("section","mt-panel");
  const head=el("div","mt-head");
  const title=el("div","mt-title");
  const logo=el("img");
  logo.src="/assets/apps/metricas.png";logo.alt="";
  const audience=el("span","mt-overline");
  const brand=el("div","mt-logo");
  brand.append(logo);
  const copy=el("div");
  const heading=el("h1","","Métricas");
  copy.append(audience,heading);
  title.append(brand,copy);
  const update=el("div","mt-update");
  const status=el("span","mt-meta");
  status.setAttribute("role","status");
  const reload=button("Atualizar",()=>load());
  reload.prepend(icon("reload"));
  update.append(status,reload);
  head.append(title,update);

  const controls=el("div","mt-controls");
  const periods=el("div","mt-periods");
  const toggle=el("div","mt-toggle");
  const monthly=el("div","mt-calendar");
  const custom=el("form","mt-calendar");
  const fields=el("div","mt-fields");
  const extra=el("div","mt-fields mt-extra");
  extra.id="mt-extra";extra.hidden=true;
  const more=button("Mais filtros",()=>{extra.hidden=!extra.hidden;updateExtra();},"secondary mt-more");
  more.prepend(icon("filters"));
  more.setAttribute("aria-controls",extra.id);
  function field(group,name,label,change) {
    const wrapper=el("label","",label);
    const select=el("select");
    select.name=name;
    select.onchange=change||(()=>{
      if (name==="app") {
        action.value="";
        for (const input of Object.values(dimensions)) input.value="";
      }
      filter();
    });
    wrapper.append(select); group.append(wrapper);
    return select;
  }
  const month=field(monthly,"month","Mês",()=>load()), yearSelect=field(monthly,"year","Ano",()=>load());
  options(month,monthNames.map((name,i)=>[pad(i+1),name]));
  options(yearSelect,Array.from({length:year-2019},(_,i)=>[String(year-i),String(year-i)]));
  month.value=now.slice(5,7);
  function dateInput(label,name,value) {
    const wrapper=el("label","",label);
    const input=el("input");
    input.type="date";input.name=name;input.value=value;input.required=true;input.min="2020-01-01";input.max=now;
    wrapper.append(input);custom.append(wrapper);return input;
  }
  const from=dateInput("De","from",now.slice(0,8)+"01"),to=dateInput("Até","to",now);
  const apply=el("button","primary","Aplicar");
  apply.type="submit";
  custom.append(apply);
  custom.onsubmit=event=>{event.preventDefault();load();};
  const rangeText=el("span","mt-meta");
  function showPeriod(next) {
    mode=next;
    for(const item of toggle.children) item.setAttribute("aria-pressed",String(item.value===mode));
    monthly.hidden=mode!=="month";custom.hidden=mode!=="custom";
    rangeText.hidden=!monthly.hidden||!custom.hidden;
  }
  for(const [id,label] of [["today","Hoje"],["week","Semana"],["month","Mês"],["custom","Personalizado"]]) {
    const item=button(label,()=>{
      if (mode===id) return;
      if (id==="custom" && data) {
        from.value=data.range.from;
        to.value=data.range.to;
      }
      if (id==="month") {month.value=today().slice(5,7);yearSelect.value=today().slice(0,4);}
      showPeriod(id);load();
    },"mt-mode");
    item.value=id; toggle.append(item);
  }
  showPeriod(mode);
  const app=field(fields,"app","Sistema"),unit=field(fields,"unit","Unidade");
  const account=field(fields,"account","Colaboradora"),action=field(fields,"action","Tipo de ação");
  account.parentElement.hidden=true;
  const area=field(extra,"area","Área de atividade");
  const procedure=field(extra,"procedure","Procedimento do NEZVA"),outcome=field(extra,"outcome","Resultado");
  const step=field(extra,"step","Passo do AVERA");
  const channel=field(extra,"channel","Canal");
  const dimensions={area,procedure,step,outcome,channel};
  const filters={app,unit,account,action,...dimensions};
  const clear=button("Limpar filtros",()=>{
    for (const input of Object.values(filters)) input.value="";
    selectedDay="";current=personal?"systems":"team";filter();
  },"text-btn");
  const chips=el("div","mt-chips");
  function updateExtra() {
    more.setAttribute("aria-expanded",String(!extra.hidden));
    more.lastChild.textContent=extra.hidden?"Mais filtros":"Menos filtros";
  }
  updateExtra();
  periods.append(toggle,monthly,custom,rangeText,clear);
  fields.append(more);
  controls.append(periods,fields,extra,chips);
  const results=el("div","mt-results");
  const info=el("details","mt-info");
  info.append(el("summary","","Como as ações são contadas?"),
    el("p","","Cada ação salva precisa de uma autora identificada e de um vínculo ativo na unidade. Testes do suporte e importações automáticas ficam de fora."),
    el("p","","O NEZVA e o AVERA separam as tentativas de contato dos resultados. Mudar a etapa para “Em contato” não comprova uma conversa. O mesmo contato pode ter um canal e um resultado, mas só soma uma ação. No NEZVA, marcar um planejamento como feito é diferente de finalizar um documento."),
    el("p","","Os períodos seguem o horário de São Paulo e a semana começa na segunda-feira. Dias ativos são os dias com registro e não medem frequência. A ausência de registros não significa que a pessoa não trabalhou."),
    el("p","","Com a tela visível, os períodos que incluem hoje são atualizados a cada minuto. Em Sistemas, cada área mostra o total para os filtros atuais. O RE-HUMAN começou a registrar ações em 23/12/2026. Novos detalhes de alterações do catálogo, etapas comerciais, tarefas e decisões só aparecem quando há histórico de autoria."));
  main.append(head,controls,results,info);
  panel.replaceChildren(main);

  function stop(message) {
    closed=true;request++;data=null;
    clearTimeout(expiryTimer);clearTimeout(refreshTimer);
    window.removeEventListener("focus",resume);
    document.removeEventListener("visibilitychange",visibility);
    window.removeEventListener("pagehide",conceal);
    panel.replaceChildren(el("h2","","Acesso restrito"),el("p","hint",message),link("/espaco/","Área de trabalho","secondary"));
  }
  function expired() {
    if (deadline!=null && (performance.now()>=deadline || Date.now()>=until)) {stop(emptyError);return true;}
    return closed;
  }
  function scheduleExpiry() {
    if (expired()||deadline==null) return;
    expiryTimer=setTimeout(scheduleExpiry,Math.min(2147483647,Math.ceil(deadline-performance.now())+10));
  }
  function resume() {
    if (expired() || document.hidden || loading || main.hidden || !main.isConnected) return;
    if (Date.now()-lastSync>5000) load(true);
  }
  // On shared computers revalidate the signed-in account before displaying a
  // background tab again, including previous months and cached history entries.
  function conceal() {
    main.hidden=true;
    request++;
    clearTimeout(refreshTimer);
    loading=false;
  }
  function visibility() {
    if (document.hidden) return conceal();
    if (main.hidden && !expired()) load(true);
  }
  window.addEventListener("focus",resume);
  document.addEventListener("visibilitychange",visibility);
  window.addEventListener("pagehide",conceal);
  async function load(quiet=false) {
    if (expired()) return;
    clearTimeout(refreshTimer);
    const seq=++request;
    loading=true;
    reload.disabled=true;
    if (!quiet) {
      data=null;page=0;selectedDay="";
      results.replaceChildren();
      for(const input of [...Object.values(filters),clear]) input.disabled=true;
      status.textContent="Consultando registros…";
    }
    try {
      const range=quiet&&data&&mode==="custom"?data.range:period(mode,today(),yearSelect.value+"-"+month.value,from.value,to.value);
      const parts=[];
      // At most two concurrent requests, even for a full year. Always recheck
      // authorization and the earliest expiry before rendering the combined data.
      for(let i=0;i<range.months.length;i+=2) {
        const batch=await Promise.all(range.months.slice(i,i+2).map(async key=>{
          const started=performance.now();
          const response=await api("metrics",{month:key});
          if (response.viewer!==viewer || (response.access==="self" && (!viewer ||
            response.roster.some(r=>r.account!==viewer) || response.rows.some(r=>r.account!==viewer)))) {
            throw Object.assign(new Error("A conta mudou. Abra o Métricas novamente pelo Hub."),{status:403});
          }
          if (!Array.isArray(response.rows)) throw new Error("Período indisponível.");
          if (response.expiresAt) response.deadline=started+response.remainingMs;
          return response;
        }));
        if (seq!==request || expired()) return;
        parts.push(...batch);
      }
      const next=combine(parts,range);
      clearTimeout(expiryTimer);
      deadline=null;
      if (next.expiresAt) {
        deadline=Math.min(...parts.map(part=>part.deadline));
        until=Date.parse(next.expiresAt);
        if (!Number.isFinite(deadline)||!Number.isFinite(until)) return stop(emptyError);
        scheduleExpiry();if (closed) return;
      }
      const changed=!data || JSON.stringify([data.range,data.rows,data.roster,data.unavailable,data.access,data.expiresAt])!==
        JSON.stringify([range,next.rows,next.roster,next.unavailable,next.access,next.expiresAt]);
      if (personal!==(next.access==="self")) {
        personal=next.access==="self";
        current=personal?"systems":"team";
        page=0;
      }
      data=next;
      heading.textContent=personal?"Minhas métricas":"Métricas da equipe";
      account.parentElement.hidden=personal;
      fields.classList.toggle("mt-personal",personal);
      lastSync=Date.now();
      status.textContent="Atualizado às "+clock.format(lastSync);
      audience.textContent=accessTitle[data.access];
      rangeText.textContent=dayLabel(range.from)+(range.from===range.to?"":" a "+dayLabel(range.to));
      if (changed) {
        if (selectedDay && (selectedDay<range.from||selectedDay>range.to)) selectedDay="";
        options(app,sorted(data.roster.map(r=>r.app)).map(id=>[id,appName(id)]),"Todos");
        for(const input of [...Object.values(filters),clear]) input.disabled=false;
        filter(quiet);
      }
    } catch(error) {
      if(seq!==request) return;
      if([401,403].includes(error.status)) return stop(error.message);
      if (main.hidden) return stop("Entre novamente para confirmar sua conta.");
      data=null;
      status.textContent="Consulta indisponível";
      results.replaceChildren(el("p","notice",error.message),button("Tentar novamente",()=>load()));
    } finally {
      if (seq===request && !closed) {
        loading=false;reload.disabled=false;main.hidden=false;
        if (data?.range.to>=today() || (quiet&&!data)) refreshTimer=setTimeout(resume,60000);
      }
    }
  }
  function matches(r) {
    return (!app.value||app.value===r.app)&&(!unit.value||unit.value===r.unit)&&(!account.value||account.value===r.account);
  }
  function filter(keepPage=false) {
    if (!data || expired()) return;
    if(!keepPage) page=0;
    const eligible=data.roster.filter(r=>!app.value || r.app===app.value);
    const names=(rows,key,title)=>[...new Map(rows.map(r=>[r[key],r[title]]))].sort((a,b)=>a[1].localeCompare(b[1],"pt-BR"));
    options(unit,names(eligible,"unit","unitName"),"Todas");
    const local=eligible.filter(r=>!unit.value || r.unit===unit.value);
    if (personal) account.replaceChildren();
    else options(account,names(local,"account","name"),"Todas");
    // Keep the chosen activity across periods, even on days with no such activity.
    const rows=data.rows.filter(matches);
    const available=distinct(data.roster.filter(matches).map(r=>r.app));
    const groupedAreas=available.flatMap(id=>data.areas?.[id]||[]);
    for(const [key,input] of Object.entries(dimensions)) {
      const values=new Set(rows.map(r=>r[key]).filter(Boolean));
      if (key==="area") for (const id of groupedAreas) values.add(id);
      if (input.value) values.add(input.value);
      const entries=key==="step"?Object.keys(labels.step).filter(id=>values.has(id)):
        [...values].sort((a,b)=>metricLabel(key,a).localeCompare(metricLabel(key,b),"pt-BR"));
      options(input,entries.map(value=>[value,metricLabel(key,value)]),key==="area"?"Todas":"Todos");
      input.parentElement.hidden=entries.length===0;
    }
    more.hidden=Object.values(dimensions).every(input=>input.parentElement.hidden);
    const choices=sorted(rows.map(r=>r.action));
    if (action.value&&!categories.has(action.value)&&!choices.includes(action.value)) choices.push(action.value);
    const groups=[...categories].filter(([key,[,test]])=>key===action.value||rows.some(test));
    options(action,[...groups.map(([id,[text]])=>[id,text]),...choices.map(v=>[v,v])],"Todos");
    chips.replaceChildren();
    for (const [key,input] of Object.entries(dimensions)) {
      if (input.value) chips.append(button(metricLabel(key,input.value)+" ×",()=>{input.value="";filter();},"mt-chip"));
    }
    if (selectedDay) chips.append(button("Dia "+dayLabel(selectedDay)+" ×",()=>{selectedDay="";filter();},"mt-chip"));
    render();
  }

  function inspect(field,id) {
    if (field==="day") selectedDay=id;
    else filters[field].value=id;
    current="log";
    filter();
    results.querySelector(".mt-content")?.scrollIntoView({block:"nearest"});
  }

  function render() {
    if (!data || expired()) return;
    const roster=data.roster.filter(matches);
    const entries=data.rows.filter(r=>matches(r)&&(!selectedDay||r.day===selectedDay)&&
      matchesAction(r,action.value)&&Object.entries(dimensions).every(([key,input])=>!input.value||input.value===r[key]));
    const people=new Map(roster.map(r=>[r.account,r.name]));
    const units=new Map(roster.map(r=>[r.unit,r.unitName]));
    const missing=data.unavailable.filter(key=>roster.some(r=>r.app===key));
    const allMissing=roster.length>0&&roster.every(r=>missing.includes(r.app));
    const everyone=team(roster,entries,missing);
    const days=distinct(entries.map(r=>r.day)).length;
    const active=everyone.filter(p=>p.count>0);
    const n=total(entries);
    const detailOpen=results.querySelector(".mt-days")?.open;
    results.replaceChildren();
    if (missing.length) results.append(el("p","notice","Consulta incompleta. Sem dados de "+missing.map(appName).join(", ")+
      ". Os totais consideram apenas os sistemas disponíveis no período inteiro."));
    if (data.expiresAt) results.append(el("p","mt-note","Gestão temporária até "+dateLabel.format(new Date(Date.parse(data.expiresAt)-1))+" (horário de São Paulo)."));
    if (!roster.length) {results.append(el("p","empty","Nenhuma colaboradora com vínculo ativo para estes filtros."));return;}
    const stats=el("div","mt-stats");
    for (const [key,name,value] of [
      ["activity","Ações registradas",fmt(n)],personal
        ? ["systems","Sistemas com ações",fmt(distinct(entries.map(r=>r.app)).length)]
        : ["people","Pessoas com registro",active.length+" de "+people.size],
      ["calendar","Dias ativos",fmt(days)],["chart","Ações por dia ativo",days?fmt(n/days):"—"]
    ]) {
      const item=el("div");
      const caption=el("span","",name);
      caption.prepend(icon(key));
      item.append(caption,el("strong","",allMissing?"—":value));stats.append(item);
    }
    results.append(stats);
    const group=(key,title,source=entries)=>{
      const grouped=byGroup(source,key).map(row=>({...row,label:
        key==="app"?appName(row.id):key==="unit"?units.get(row.id):metricLabel(key,row.id)}));
      return grouped.length?bars(title,grouped,id=>inspect(key,id)):null;
    };
    if (entries.length) {
      const charts=el("div","mt-charts");
      const progress=timeline(entries,selectedDay?{from:selectedDay,to:selectedDay}:data.range,id=>inspect("day",id));
      if (detailOpen) progress.querySelector("details").open=true;
      charts.append(progress,personal?group("action","Minhas ações por tipo"):account.value?group("action","Ações da colaboradora"):
        bars("Ações por colaboradora",active,id=>inspect("account",id),active.length>5?"Role para ver todas":""));
      results.append(charts);
      const highlights=el("div","mt-highlights");
      const withCount=(label,rows,field,id,showZero=false)=>{
        if (!rows.length && !showZero) return;
        const item=field&&rows.length?button(label,()=>inspect(field,id),"mt-highlight"):el("span","mt-highlight",label);
        item.prepend(el("strong","",fmt(total(rows))));
        highlights.append(item);
      };
      const contacts=entries.filter(isContact);
      const clinical=roster.some(r=>r.app==="nezva")&&!missing.includes("nezva");
      const commercial=roster.some(r=>r.app==="avera")&&!missing.includes("avera");
      withCount("Contatos e tentativas",contacts,"action","@contacts",clinical||commercial);
      withCount("Agendados por contato",contacts.filter(r=>r.outcome==="agendado"),"outcome","agendado",contacts.some(r=>r.app==="nezva"||r.app==="avera"));
      withCount("Sem resposta",contacts.filter(r=>r.outcome==="sem_resposta"),"outcome","sem_resposta");
      withCount("Agendamentos",entries.filter(r=>r.action==="Agendamento registrado"),"action","Agendamento registrado");
      withCount("Ações de planejamento",entries.filter(isPlanning),"action","@plans");
      withCount("Tratamentos finalizados",entries.filter(r=>r.action==="Tratamento marcado como finalizado"),"action","Tratamento marcado como finalizado");
      withCount("Etapas concluídas",entries.filter(r=>r.action==="Etapa de follow-up concluída"),"action","Etapa de follow-up concluída");
      withCount("Promessas de pagamento",entries.filter(r=>r.outcome==="promessa"),"outcome","promessa");
      if (app.value&& !["nezva","avera"].includes(app.value)) {
        for (const item of byGroup(entries,"area").slice(0,4)) {
          withCount(item.id,entries.filter(r=>r.area===item.id),"area",item.id);
        }
      }
      if (highlights.children.length) results.append(highlights);
    }
    const content=el("section","mt-content");
    const nav=el("div","mt-nav");
    for (const [id,label] of [["team","Equipe"],["systems","Sistemas"],["breakdown","Distribuição"],["log","Registro de ações"]]) {
      if (personal && id==="team") continue;
      const tab=button(label,()=>{current=id;page=0;render();results.querySelector('.mt-tab[aria-pressed="true"]').focus({preventScroll:true});},"mt-tab");
      tab.setAttribute("aria-pressed",String(current===id));nav.append(tab);
    }
    content.append(nav);
    if (!entries.length && !allMissing) content.append(el("p","mt-note","Nenhuma ação encontrada nos registros disponíveis para estes filtros."));
    if (current==="team" && !personal) {
      const records=everyone.map(person=>{
        const name=stacked(button(person.label,()=>inspect("account",person.id),"mt-person"),person.apps.map(appName).join(" · "));
        const count=el("strong","",person.count===null?"—":fmt(person.count));
        if (person.partial) count.append(el("small","",person.count===null?"Indisponível":"Parcial"));
        return [name,count,person.count===null?"—":fmt(person.days),person.days?fmt(person.count/person.days):"—",
          person.top?person.top.id+" ("+fmt(person.top.count)+")":"—",person.last?dateLabel.format(new Date(person.last)):"—"];
      });
      content.append(table(["Colaboradora","Ações","Dias ativos","Ações/dia","Ação mais frequente","Última ação"],records));
    } else if (current==="systems") {
      const cards=el("div","mt-sources");
      for (const source of systems(roster,entries,missing,data.areas)) {
        const card=el("section","mt-source");
        const header=el("div","mt-source-head");
        const summary=el("div");
        const name=el("h3","",appName(source.app));
        const detail=source.count===null?"Consulta indisponível":source.count===0?"Sem registros nos filtros atuais":
          (personal?"":(source.people===1?"1 pessoa":fmt(source.people)+" pessoas")+" · ")+"Última ação em "+dateLabel.format(new Date(source.last));
        summary.append(name,el("p","mt-meta",detail));
        if (applications[source.app]?.logo) {
          const logo=el("img");logo.alt="";logo.src="/assets/apps/"+applications[source.app].logo;
          header.append(logo);
        }
        header.append(summary,el("strong","",source.count===null?"—":fmt(source.count)));
        card.append(header);
        const activity=el("div","mt-source-areas");
        for (const item of source.areas) {
          const choose=button(item.id,()=>{
            app.value=source.app;
            area.value=item.id;
            inspect("area",item.id);
          },"mt-source-pick");
          choose.append(el("strong","",item.count===null?"—":fmt(item.count)));
          choose.disabled=!item.count;
          activity.append(choose);
        }
        card.append(activity);
        cards.append(card);
      }
      content.append(el("p","mt-note",personal?"Escolha uma área para ver suas ações no período.":
        "Ações por área nos filtros atuais. Selecione uma área com registros para ver quem fez cada ação."),cards);
    } else if (current==="breakdown") {
      const groups=el("div","mt-groups");
      const apps=sorted(roster.map(r=>r.app)).map(id=>({id,label:appName(id),
        count:missing.includes(id)?null:total(entries.filter(r=>r.app===id))})).sort((a,b)=>(b.count??-1)-(a.count??-1));
      groups.append(bars("Ações por sistema",apps,id=>inspect("app",id)));
      for (const [key,title] of [["area","Áreas de atividade"],["action","Ações por tipo"],["step","Passos do AVERA"],["procedure","Procedimentos"],["unit","Ações por unidade"],
        ["outcome","Resultados"],["channel","Canais de contato"]]) {
        const chart=group(key,title);
        if (chart) groups.append(chart);
      }
      content.append(groups);
    } else {
      const pager=el("div","mt-pager");
      pager.append(el("span","",(personal?"Por dia e atividade":"Por dia, colaboradora e atividade")+" · "+fmt(n)+" ações"));
      const pages=Math.ceil(entries.length/30);
      page=Math.min(page,Math.max(pages-1,0));
      if (pages>1) {
        const back=button("Anterior",()=>{page--;render();});
        const next=button("Próxima",()=>{page++;render();});
        back.disabled=page===0;next.disabled=page+1===pages;
        pager.append(back,el("span","",(page+1)+" de "+pages),next);
      }
      content.append(pager);
      if (entries.length) content.append(table(["Último registro",...(personal?[]:["Colaboradora"]),"Sistema","Unidade","Ação e detalhes","Qtd."],
        entries.slice(page*30,(page+1)*30).map(r=>[dateLabel.format(new Date(r.lastAt)),...(personal?[]:[people.get(r.account)]),appName(r.app),
          units.get(r.unit),stacked(r.action,distinct([r.area,labels.procedure[r.procedure],labels.step[r.step],labels.outcome[r.outcome],labels.channel[r.channel]].filter(Boolean)).join(" · ")),fmt(r.count)])));
    }
    results.append(content);
  }
  await load();
}
