import {element} from "../hub-common.js";
import {button, section, status} from "./controls.js";
import {loadMeta, openMeta} from "./lyvra-meta.js";

const unitNames = {sorocaba: "Sorocaba", salto: "Salto de Pirapora"};
const dateTime = new Intl.DateTimeFormat("pt-BR", {dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo"});
const currency = new Intl.NumberFormat("pt-BR", {style: "currency", currency: "BRL"});
const testLabels = {
  preparing: "Preparando a imagem do lembrete.",
  submitting: "Enviando o teste para a Meta.",
  accepted: "Teste aceito pela Meta. Aguardando confirmação de entrega.",
  unconfirmed: "Envio pendente de confirmação. Atualize o status para acompanhar.",
  sent: "WhatsApp confirmou o envio. Aguardando entrega.",
  delivered: "WhatsApp confirmou a entrega no contato interno.",
  read: "WhatsApp confirmou a leitura pelo contato interno.",
  failed: "O teste falhou. Confira a configuração e tente novamente.",
};
const templateLabels = {
  approved: "A Meta aprovou o modelo do lembrete no dia do vencimento.",
  pending: "O modelo do lembrete está em análise na Meta.",
  rejected: "A Meta reprovou o modelo do lembrete.",
  inactive: "O modelo está inativo na Meta.",
  missing: "O modelo configurado não foi encontrado na Meta.",
  not_configured: "Associe um modelo de lembrete a esta unidade.",
  different_content: "O conteúdo do modelo difere da prévia do LYVRA.",
  credentials_missing: "Confira o vínculo protegido da unidade.",
  unavailable: "Não foi possível conferir o modelo na Meta.",
};
const runLabels = {
  payments_auto_sync: "Sincronização automática",
  payments_sync: "Sincronização manual",
  payments_preview: "Leitura de 7 dias",
  payments_bootstrap: "Conciliação do histórico",
};
const runStatuses = {running: "Em execução", completed: "Concluída", partial: "Parcial", failed: "Falhou", cancelled: "Cancelada"};

function date(value) {
  return value && Number.isFinite(Date.parse(value)) ? dateTime.format(new Date(value)) : "—";
}

function actions(...buttons) {
  const row = element("div", "integration-actions");
  row.append(...buttons);
  return row;
}

function resultNotice() {
  const node = element("p", "notice");
  node.hidden = true;
  node.setAttribute("role", "status");
  return node;
}

function historyTable(runs) {
  if (!runs.length) return element("p", "hint", "Nenhuma execução registrada para esta unidade.");
  const wrapper = element("div", "integration-table");
  const table = element("table");
  const caption = element("caption", "", "Últimas 20 execuções");
  const head = table.createTHead().insertRow();
  for (const label of ["Início", "Operação", "Situação", "Lidos", "Atualizados", "Com erro"]) {
    const header = element("th", "", label);
    header.scope = "col";
    head.append(header);
  }
  const body = table.createTBody();
  for (const item of runs) {
    const row = body.insertRow();
    const cells = [date(item.started_at), runLabels[item.entity_type] || item.entity_type,
      runStatuses[item.status] || item.status, item.processed_count, item.created_count + item.updated_count, item.error_count];
    row.append(...cells.map(value => element("td", "", String(value))));
  }
  table.prepend(caption);
  wrapper.append(table);
  return wrapper;
}

function summarizePreview(summary) {
  const values = [
    ["Parcelas lançadas", summary.posted.totalRows],
    ["Recebimentos", summary.received.totalRows],
    ["Pacientes com novos acordos", summary.posted.uniquePatients],
    ["Pacientes com baixas", summary.received.uniquePatients],
    ["Valor recebido", currency.format(summary.received.totalAmount)],
  ];
  const list = element("dl");
  for (const [label, value] of values) list.append(element("dt", "", label), element("dd", "", String(value)));
  return list;
}

function syncMessage(data) {
  const summary = data.sync;
  const changed = summary.createdCount + summary.updatedCount;
  const invoices = (summary.invoices?.createdCount || 0) + (summary.invoices?.updatedCount || 0);
  const skipped = summary.skippedCount ? ` ${summary.skippedCount} movimento(s) aguardam confirmação.` : "";
  const failed = summary.failedCount ? ` ${summary.failedCount} movimento(s) precisam de revisão.` : "";
  const start = data.bootstrap ? "Histórico conciliado." : "Sincronização concluída.";
  return `${start} ${summary.paidInstallments} baixa(s), ${changed} pagamento(s) e ${invoices} nota(s) atualizados.${skipped}${failed}`;
}

function clinicorpCard(model, request, refreshStatus) {
  const card = section(`Clinicorp · ${unitNames[model.unit]}`);
  const details = element("p", "hint");
  const feedback = resultNotice();
  const result = element("div");
  let pending = false;
  function update() {
    const state = model.clinicorp;
    const connection = state.connection;
    const labels = {connected: "Conectado", error: "Atenção necessária"};
    const message = state.ok ? labels[connection?.status] || (state.credentialsConfigured ? "Pronto para validar" : "Aguardando credenciais")
      : state.message || "Não foi possível consultar a conexão.";
    details.textContent = [message, connection?.subscriberId && `Assinante ${connection.subscriberId}`,
      connection?.businessId && `Clínica ${connection.businessId}`,
      connection?.lastSyncAt && `Última execução em ${date(connection.lastSyncAt)}`, connection?.lastError].filter(Boolean).join(" · ");
    validate.disabled = pending || !state.credentialsConfigured;
    preview.disabled = sync.disabled = pending || connection?.status !== "connected";
    history.disabled = pending;
  }
  function run(action, display, reload = false) {
    return async () => {
      if (pending) return;
      pending = true;
      update();
      status(feedback, "Consultando o Clinicorp…");
      try {
        const data = await request(action, {unit: model.unit});
        display(data);
        if (reload) await refreshStatus();
      } catch (error) {
        status(feedback, error.message);
      } finally {
        pending = false;
        update();
      }
    };
  }
  const validate = button("Validar conexão", run("clinicorp-validate", () => status(feedback, "Conexão validada.", true), true));
  const preview = button("Ler últimos 7 dias", run("clinicorp-preview", data => {
    result.replaceChildren(summarizePreview(data.preview));
    status(feedback, "Amostra consultada. Pagamentos e pacientes permanecem como estavam.", true);
  }, true));
  const sync = button("Sincronizar Clinicorp", run("clinicorp-sync", data => status(feedback, syncMessage(data), true), true));
  const history = button("Consultar histórico", run("clinicorp-history", data => {
    status(feedback, "");
    result.replaceChildren(historyTable(data.runs));
  }));
  card.append(details, actions(validate, preview, sync, history), feedback, result);
  update();
  return {card, update};
}

function whatsappCard(model, request, refreshStatus, canTest, state) {
  const card = section(`WhatsApp Business · ${unitNames[model.unit]}`);
  const details = element("p", "hint");
  const feedback = resultNotice();
  const testHeading = element("h3", "", "Teste interno do lembrete");
  const testConfig = element("p", "hint");
  const testFeedback = resultNotice();
  let testState;
  let sendId;
  let pending = false;

  async function runTest(shouldSend) {
    if (pending || !canTest) return;
    pending = true;
    update();
    status(testFeedback, shouldSend ? "Solicitando teste…" : "Consultando status…");
    try {
      if (shouldSend && !sendId) sendId = crypto.randomUUID();
      const data = await request(shouldSend ? "whatsapp-test-send" : "whatsapp-test-status", {
        unit: model.unit, ...(shouldSend ? {requestId: sendId} : {}),
      });
      if (data.ok === false) {
        if (shouldSend) sendId = undefined;
        const message = data.reason === "busy" ? "Há um teste em andamento. Atualize o status para acompanhar."
          : "Confira a imagem, o modelo aprovado e o contato interno antes de testar.";
        status(testFeedback, message);
        return;
      }
      testState = data;
      if (shouldSend || (sendId && data.test?.id === sendId)) sendId = undefined;
      const label = testLabels[data.test?.status];
      status(testFeedback, label || "Nenhum teste registrado.", data.test?.status === "delivered" || data.test?.status === "read");
    } catch (error) {
      status(testFeedback, shouldSend ? "Confirmação indisponível. Use Repetir solicitação para consultar a mesma tentativa." : error.message);
    } finally {
      pending = false;
      update();
    }
  }

  async function connect() {
    if (pending || !state.sdk || state.activeMeta) return;
    pending = true;
    state.activeMeta = new AbortController();
    update();
    status(feedback, "Na janela da Meta, escolha manter o WhatsApp Business no celular.");
    try {
      const data = await openMeta(state.sdk, state.activeMeta.signal);
      status(feedback, "Confirmando o número com a Meta…");
      const linked = await request("whatsapp-connect", {unit: model.unit, ...data});
      status(feedback, linked.message || "Número vinculado para teste interno.", true);
      testState = undefined;
      await refreshStatus();
    } catch (error) {
      status(feedback, error.message);
    } finally {
      pending = false;
      state.activeMeta = null;
      update();
    }
    if (model.whatsapp.phoneConfigured && canTest && !testState && !state.leftPage) await runTest(false);
  }

  async function checkTemplate() {
    if (pending) return;
    pending = true;
    update();
    status(feedback, "Consultando o modelo na Meta…");
    try {
      const data = await request("whatsapp-template", {unit: model.unit});
      status(feedback, templateLabels[data.state] || templateLabels.unavailable, data.state === "approved");
    } catch (error) {
      status(feedback, error.message);
    } finally {
      pending = false;
      update();
    }
  }

  const connectButton = button("Conectar WhatsApp Business", connect, true);
  const templateButton = button("Conferir modelo do lembrete", checkTemplate);
  const send = button("Enviar teste interno", () => runTest(true));
  const checkTest = button("Atualizar status", () => runTest(false));
  const testActions = actions(send, checkTest);
  const mainActions = actions(connectButton, templateButton);
  function update() {
    const info = model.whatsapp;
    const linked = Boolean(info.phoneConfigured);
    details.textContent = [info.message || (linked ? `Vinculado · ${info.phoneDisplay || "número verificado"}` : "Aguardando conexão"),
      info.requiredSetup, state.sdkError].filter(Boolean).join(" · ");
    connectButton.textContent = linked ? "Reconectar pelo Facebook" : "Conectar WhatsApp Business";
    connectButton.disabled = pending || !info.ready || !state.sdk;
    templateButton.hidden = !linked;
    templateButton.disabled = pending;
    testHeading.hidden = testConfig.hidden = testActions.hidden = !linked;
    testConfig.textContent = !canTest ? "O teste interno exige acesso a ambas as unidades."
      : !testState ? "Envio restrito ao contato interno configurado." : [
        testState.recipientEnding ? `Contato interno final ${testState.recipientEnding}.` : "Contato interno pendente.",
        testState.imageReady ? "Imagem disponível." : "Imagem pendente.",
      ].join(" ");
    checkTest.disabled = pending || !canTest;
    send.textContent = sendId ? "Repetir solicitação" : "Enviar teste interno";
    send.disabled = pending || !canTest || !testState?.ready || ["preparing", "submitting"].includes(testState.test?.status);
  }
  card.append(details, mainActions, feedback, testHeading, testConfig, testActions, testFeedback);
  update();
  return {card, update, loadTest: () => model.whatsapp.phoneConfigured && canTest ? runTest(false) : undefined};
}

export async function mountIntegration(container, {request}) {
  const overview = await request("status");
  const state = {activeMeta: null, sdk: null, sdkError: null, leftPage: false};
  const models = overview.units || [];
  const views = [];
  async function refreshStatus() {
    const fresh = await request("status");
    for (const model of models) {
      const updated = fresh.units.find(item => item.unit === model.unit);
      if (updated) Object.assign(model, updated);
    }
    views.forEach(view => view.update());
  }
  for (const model of models) {
    const clinicorp = clinicorpCard(model, request, refreshStatus);
    const whatsapp = whatsappCard(model, request, refreshStatus, overview.internalTestAllowed, state);
    views.push(clinicorp, whatsapp);
    container.append(clinicorp.card, whatsapp.card);
    void whatsapp.loadTest();
  }
  if (!models.length) container.append(section("LYVRA", "Nenhuma unidade disponível."));
  if (models.some(model => model.whatsapp.ready)) {
    loadMeta().then(sdk => { state.sdk = sdk; })
      .catch(error => { state.sdkError = error.message; })
      .finally(() => views.forEach(view => view.update()));
  }
  return () => {
    state.leftPage = true;
    state.activeMeta?.abort();
  };
}
