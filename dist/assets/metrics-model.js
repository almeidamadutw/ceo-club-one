export const labels = {
  step: {jornada_1:"1º passo",jornada_2:"2º passo",jornada_3:"3º passo",jornada_4:"4º passo",
    jornada_5:"5º passo",jornada_6:"6º passo",jornada_7:"7º passo",jornada_8:"8º passo",
    dia_1:"D+1",dia_3:"D+3",dia_7:"D+7",dia_15:"D+15",dia_30:"D+30",continuo:"Relacionamento contínuo"},
  procedure: {protocolo:"Protocolo",ortodontia:"Ortodontia",limpeza:"Limpeza",outros:"Outros"},
  outcome: {sem_resposta:"Sem resposta",conversa_realizada:"Conversa realizada",
    retorno_solicitado:"Retorno solicitado",agendado:"Agendado",desmarcado:"Desmarcado",carta_ar:"Carta de AR",
    manutencao_realizada:"Manutenção realizada",mensagem_enviada:"Mensagem enviada",outro:"Outro",
    promessa:"Promessa de pagamento",negociacao:"Negociação",renegociado:"Renegociação concluída",
    pagamento:"Pagamento registrado",pagamento_informado:"Pagamento informado",visualizado:"Mensagem visualizada",sem_contato:"Sem contato",
    parcial:"Recebimento parcial",completo:"Recebimento completo",normal:"Prioridade normal",alta:"Prioridade alta",urgente:"Prioridade urgente",
    em_producao:"Em produção",em_revisao:"Em revisão",entregue:"Entregue",cancelada:"Cancelamento",despachada:"Despachado",recebida:"Recebido",
    aprovado:"Aprovação",recusado:"Recusa",reaberto:"Reabertura",encerrado:"Encerramento",em_analise:"Em análise",entrevista:"Entrevista",
    conferido:"Conferência",correcao:"Correção solicitada",pendente:"Pendente",atrasado:"Em atraso"},
  channel: {ligacao:"Ligação",ligacao_whatsapp:"Ligação e WhatsApp",whatsapp:"WhatsApp",presencial:"Presencial",carta_ar:"Carta de AR",email:"E-mail",outro:"Outro"}
};
export const pad=n=>String(n).padStart(2,"0");
export const total=rows=>rows.reduce((sum,row)=>sum+row.count,0);
export const distinct=values=>[...new Set(values)];
export const today=()=>new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Sao_Paulo"}).format(new Date());
const iso=date=>date.toISOString().slice(0,10);
const dayMs=86400000;

// Dates are São Paulo calendar days. Once resolved, advance the calendar independently
// of the browser's timezone. The server authorizes one complete month per request.
export function period(mode,now,month,from,to) {
  if (mode==="today") from=to=now;
  if (mode==="week") {
    from=iso(new Date(Date.parse(now)-((new Date(now).getUTCDay()+6)%7)*dayMs));
    to=now;
  }
  if (mode==="month") {
    from=month+"-01";
    const [year,m]=month.split("-").map(Number);
    to=month===now.slice(0,7)?now:iso(new Date(Date.UTC(year,m,0)));
  }
  const valid=s=>/^20[2-9]\d-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && iso(new Date(s))===s;
  if (!valid(from)||!valid(to)||from>to||Date.parse(to)-Date.parse(from)>366*dayMs)
    throw new Error("Escolha datas válidas em ordem, com até 367 dias.");
  const months=[];
  const cursor=new Date(from.slice(0,7)+"-01");
  while (iso(cursor)<=to) {
    months.push(iso(cursor).slice(0,7));
    cursor.setUTCMonth(cursor.getUTCMonth()+1);
  }
  return {from,to,months};
}

export function combine(parts,range) {
  const key=r=>JSON.stringify([r.app,r.unit,r.account]);
  const last=parts.at(-1);
  const membership=JSON.stringify(last.roster.map(key).sort());
  if (parts.length!==range.months.length||parts.some((part,i)=>
    part.month!==range.months[i]||part.access!==last.access||part.expiresAt!==last.expiresAt||
    JSON.stringify(part.roster.map(key).sort())!==membership))
    throw new Error("O acesso ou o período mudou durante a consulta. Atualize para consultar novamente.");
  // If a system failed during one month, don't compare an incomplete system
  // against complete ones or draw missing days as real zeros for that system.
  const unavailable=distinct(parts.flatMap(part=>part.unavailable));
  const rows=parts.flatMap(part=>part.rows).filter(row=>row.day>=range.from && row.day<=range.to &&
    !unavailable.includes(row.app)).sort((a,b)=>b.lastAt.localeCompare(a.lastAt));
  return {...last,range,rows,unavailable};
}

export function daily(rows,{from,to}) {
  const counts=new Map();
  for (const r of rows) counts.set(r.day,(counts.get(r.day)||0)+r.count);
  return Array.from({length:1+(Date.parse(to)-Date.parse(from))/dayMs},(_,i)=>{
    const day=iso(new Date(Date.parse(from)+i*dayMs));
    return {day,count:counts.get(day)||0};
  });
}

export function byGroup(rows,field) {
  const counts=new Map();
  for (const row of rows) {
    const key=row[field];
    if (key) counts.set(key,(counts.get(key)||0)+row.count);
  }
  return [...counts].map(([id,count])=>({id,count})).sort((a,b)=>b.count-a.count||a.id.localeCompare(b.id,"pt-BR"));
}

export function team(roster,rows,missing) {
  const people=new Map(roster.map(r=>[r.account,r.name]));
  return [...people].map(([id,label])=>{
    const apps=distinct(roster.filter(r=>r.account===id).map(r=>r.app));
    const partial=apps.some(app=>missing.includes(app));
    const none=apps.every(app=>missing.includes(app));
    const own=rows.filter(r=>r.account===id);
    const days=distinct(own.map(r=>r.day)).length;
    return {id,label,apps,partial,count:none?null:total(own),days,last:own[0]?.lastAt,top:byGroup(own,"action")[0]};
  }).sort((a,b)=>(b.count??-1)-(a.count??-1)||a.label.localeCompare(b.label,"pt-BR"));
}

export const metricLabel=(key,value)=>key==="area"?value:labels[key]?.[value]||value;
const contactTypes=new Set(["Contato de retorno","Tentativa de contato","Contato de campanha"]);
const collectionTypes=new Set(["Contato de cobrança registrado","Tentativa sem contato","Negociação registrada","Promessa registrada"]);
export function isContact(row) {
  return contactTypes.has(row.action)||(row.app==="lyvra"&&collectionTypes.has(row.action.split(" · ")[0]));
}

export function systems(roster,entries,unavailable,areas={}) {
  return distinct(roster.map(r=>r.app)).map(app=>{
    const own=entries.filter(r=>r.app===app);
    const failed=unavailable.includes(app);
    const counts=new Map(byGroup(own,"area").map(r=>[r.id,r.count]));
    return {app,count:failed?null:total(own),last:own[0]?.lastAt,people:distinct(own.map(r=>r.account)).length,
      areas:distinct([...(areas[app]||[]),...counts.keys()]).map(id=>({id,count:failed?null:counts.get(id)||0}))
        .sort((a,b)=>b.count-a.count||a.id.localeCompare(b.id,"pt-BR"))};
  }).sort((a,b)=>(b.count??-1)-(a.count??-1));
}
