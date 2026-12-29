"use strict";
const { databaseRpc, reject, sessionHash, uuidPattern } = require("./hub-auth");
const { legacyIdentity } = require("./mentoria-session");
const { nativeProjects, directoryHeaders, directoryRequest } = require("./hub-directory");

const calendar = new Intl.DateTimeFormat("sv-SE", {timeZone:"America/Sao_Paulo"});
const unique = values => [...new Set(values)];
const scopeKey = (subject, unit) => JSON.stringify([subject, unit]);
// These are codes from the aggregate RPC. Never forward notes, patient data
// or uncontrolled values when the source adds a dimension.
const areas={
  avera:["Follow-up","Campanhas internas","Funil comercial","Transferências","Plantão de implantes","Marketing","Entrada programada","Metas CRC","Cadastros"],
  nezva:["Planejamentos","Tratamentos","Ficha do paciente","Protocolo","Ortodontia","Limpeza","Acompanhamentos","Metas CRC"],
  lyvra:["Cobrança","Renegociações","Cartas de AR","Protestos","Checkouts","Contratos","Distratos","Notas fiscais","Lembretes",
    "Diárias","Cadastros","Baixas","Tarefas","Rotinas financeiras","Fechamento mensal","Contas a pagar"],
  sterya:["Catálogo","Estoque","Pedidos","Compras","Peças","Laboratório","Entregas"],
  "re-human":["Cadastros","Solicitações","Ponto","Escalas","Férias","Recrutamento","Ocorrências","Comissões","Documentos","Admissão"],
  mentoria:["Cobranças","Agenda","Biblioteca","Conteúdo","Acompanhamento","Simulados"],
  central:["Chamados"]
};
const dimensions = {
  step: new Set(["jornada_1","jornada_2","jornada_3","jornada_4","jornada_5","jornada_6","jornada_7","jornada_8",
    "dia_1","dia_3","dia_7","dia_15","dia_30","continuo"]),
  procedure: new Set(["protocolo","ortodontia","limpeza","outros"]),
  outcome: new Set(["sem_resposta","conversa_realizada","retorno_solicitado","agendado","desmarcado",
    "carta_ar","manutencao_realizada","mensagem_enviada","outro","promessa","negociacao","renegociado","pagamento","pagamento_informado",
    "visualizado","sem_contato","parcial","completo","normal","alta","urgente","em_producao","em_revisao","entregue","cancelada",
    "despachada","recebida","aprovado","recusado","reaberto","encerrado","em_analise","entrevista","conferido","correcao","pendente","atrasado"]),
  channel: new Set(["ligacao","ligacao_whatsapp","whatsapp","presencial","carta_ar","email","outro"])
};
const collectionChannels=new Map([["Ligação","ligacao"],["WhatsApp","whatsapp"],["E-mail","email"],["Presencial","presencial"]]);

function period(month) {
  if (typeof month !== "string" || !/^20[2-9]\d-(0[1-9]|1[0-2])$/.test(month)) reject(400,"Mês inválido.");
  const [year, n] = month.split("-").map(Number);
  return {p_from:month+"-01",p_until:new Date(Date.UTC(year,n,1)).toISOString().slice(0,10)};
}

async function context(req, firstDay) {
  // A signed-in Hub account always wins. Do not combine its grants with a
  // second, possibly stale, Central identity in the same browser.
  if ((req.headers.cookie||"").split(/;\s*/).some(item=>item.startsWith("__Host-hub="))) {
    // An expired Hub session must not inherit an approver's other login.
    return databaseRpc("hub_metrics_context",{p_session_hash:sessionHash(req),p_native_hash:null,p_month:firstDay});
  }
  const actor=await legacyIdentity(req);
  if (actor.role!=="approver") reject(403,"Sua conta não tem acesso às métricas.");
  return databaseRpc("hub_metrics_context",{p_session_hash:null,p_native_hash:actor.tokenHash,p_month:firstDay});
}

async function source(app, bindings, plan, range) {
  if (app==="central" || app==="mentoria") return plan.events.filter(row=>row.app===app);
  const config=plan.connections[app];
  if (!Object.hasOwn(nativeProjects,app) || !/^[\w-]{43}$/.test(config?.token||"")) throw new Error("Conector indisponível");
  const project=nativeProjects[app];
  return directoryRequest("https://"+project+".supabase.co/rest/v1/rpc/hub_team_metrics",
    directoryHeaders(config.apiKey, project), { p_app:app, p_token:config.token, ...range,
      p_units:unique(bindings.map(item=>item.nativeUnit)),p_subjects:unique(bindings.map(item=>item.subject)) });
}

function normalizedRows(app, bindings, range, rows) {
  if (!Array.isArray(rows)) throw new Error("Resposta inválida");
  const pairs=new Map(bindings.map(item=>[scopeKey(item.subject,item.nativeUnit),item]));
  const seen=new Set();
  const results=[];
  for (const row of rows) {
    // Even when querying multiple units together, re-check each subject/unit pair.
    const binding=pairs.get(scopeKey(row?.subject,row?.unit));
    if (!binding) continue;
    if (typeof row.day!=="string" || row.day<range.p_from || row.day>=range.p_until ||
        typeof row.lastAt!=="string" || calendar.format(new Date(row.lastAt))!==row.day ||
        typeof row.action!=="string" || !row.action.trim() || row.action.length>100 ||
        !Number.isSafeInteger(row.count) || row.count<1) throw new Error("Totais inválidos");
    const detail={};
    if (row.area!=null) {
      if (!areas[app]?.includes(row.area)) throw new Error("Área inválida");
      detail.area=row.area;
    }
    if (row.step!=null && app!=="avera") throw new Error("Passo inválido");
    // LYVRA only appends this suffix for contacts after its channel cutoff.
    // Earlier rows have no reliable channel, even when the form default was a call.
    const suffix=app==="lyvra" && /^(?:Tentativa sem contato|Contato de cobrança registrado) · (.+)$/.exec(row.action);
    if (suffix && collectionChannels.has(suffix[1])) detail.channel=collectionChannels.get(suffix[1]);
    for (const [name,allowed] of Object.entries(dimensions)) {
      if (row[name]==null) continue;
      if (!allowed.has(row[name])) throw new Error("Classificação inválida");
      detail[name]=row[name];
    }
    const key=JSON.stringify([binding.account,binding.unit,row.day,row.action,detail]);
    if (seen.has(key)) throw new Error("Totais duplicados");
    seen.add(key);
    results.push({account:binding.account,app,unit:binding.unit,day:row.day,action:row.action,...detail,
      count:row.count,lastAt:new Date(row.lastAt).toISOString()});
  }
  return results;
}

function accessInfo(plan) {
  const access={access:plan.access};
  if (plan.expiresAt) {
    const until=Date.parse(plan.expiresAt);
    if (!(until > Date.now())) reject(403,"O acesso temporário às métricas terminou.");
    access.expiresAt=new Date(until).toISOString();
    access.remainingMs=until-Date.now();
  }
  return access;
}

async function teamMetrics(req, body) {
  if (Object.keys(body).some(k=>k!=="month")) reject(400,"Filtro inválido.");
  const range=body.month===null ? null : period(body.month);
  const plan=await context(req,range?.p_from||null);
  if (!["self","manager","leader","ceo","support"].includes(plan?.access)) reject(403,"Acesso restrito.");
  if (!range) return accessInfo(plan);
  if (!Array.isArray(plan.roster) || !plan.roster.every(item=>item && uuidPattern.test(item.account) &&
      uuidPattern.test(item.subject) && typeof item.name==="string" && typeof item.unitName==="string"))
    reject(503,"Não foi possível confirmar os vínculos da equipe.");
  // Reject the whole plan before any connector call if the personal scope is inconsistent.
  if (plan.access==="self" && (!uuidPattern.test(plan.actor) || !plan.roster.length ||
      plan.roster.some(item=>item.account!==plan.actor))) reject(403,"Não foi possível confirmar sua conta.");
  const roster=plan.roster.map(({account,name,app,unit,unitName})=>({account,name,app,unit,unitName}));
  const apps=unique(roster.map(item=>item.app));
  const results=await Promise.allSettled(apps.map(async app=>{
    const bindings=plan.roster.filter(item=>item.app===app);
    return normalizedRows(app,bindings,range,await source(app,bindings,plan,range));
  }));
  return {...accessInfo(plan),viewer:plan.actor??null,month:body.month,roster,
    areas:Object.fromEntries(apps.filter(app=>Object.hasOwn(areas,app)).map(app=>[app,areas[app]])),
    rows:results.flatMap(result=>result.status==="fulfilled" ? result.value : []),
    unavailable:apps.filter((_,i)=>results[i].status==="rejected")};
}
module.exports={ teamMetrics, period };
