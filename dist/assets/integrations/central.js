import {element, notice} from "../hub-common.js";

const whatsappStatuses = {
  disabled: "Desativado",
  incomplete: "Configuração incompleta",
  ready: "Ativo e configurado"
};

export async function mountIntegration(container, {system, request}) {
  const whatsapp = system === "central";
  const card = element("section", "admin-box");
  const provider = whatsapp ? "WhatsApp da Central" : "Supabase da Mentoria";
  const purpose = whatsapp ? "Avisos de novos chamados enviados ao suporte." : "Autenticação e banco de dados da Mentoria.";
  const details = element("div");
  const status = element("p", "hint", "Consultando conexão…");
  status.setAttribute("role", "status");
  const feedback = element("p", "notice");
  feedback.hidden = true;
  feedback.setAttribute("role", "status");
  const actions = element("div", "tool-links");
  const refresh = element("button", "secondary", "Atualizar status");
  refresh.type = "button";
  const process = element("button", "primary", "Processar avisos pendentes");
  process.type = "button";
  process.disabled = true;
  actions.append(refresh);
  if (whatsapp) actions.append(process);
  details.append(status);
  card.append(element("h2", "", provider), element("p", "", purpose), details, actions, feedback);
  container.append(card);

  let current;
  async function load(processed = null) {
    refresh.disabled = process.disabled = true;
    try {
      current = await request("status");
      if (whatsapp) {
        const state = whatsappStatuses[current.status] || "Indisponível";
        const queued = Number.isInteger(current.queued) ? current.queued : 0;
        status.textContent = state + " · " + (queued === 1 ? "1 aviso na fila" : queued + " avisos na fila");
      } else {
        status.textContent = current.status === "ready" ? "Conectado" : "Indisponível";
      }
      if (processed !== null) {
        notice(feedback, processed === 0 ? "Nenhum aviso estava pronto para envio." :
          processed === 1 ? "1 aviso processado. Confira o resultado no histórico do chamado." :
            processed + " avisos processados. Confira o resultado no histórico dos chamados.", true);
      }
    } catch (error) {
      current = null;
      status.textContent = "Status indisponível";
      notice(feedback, processed === null ? error.message :
        "Processamento concluído. Não foi possível atualizar a fila de avisos.");
    } finally {
      refresh.disabled = false;
      process.disabled = current?.status !== "ready" || !current.queued;
    }
  }

  refresh.addEventListener("click", () => {
    notice(feedback, "");
    void load();
  });
  process.addEventListener("click", async () => {
    refresh.disabled = process.disabled = true;
    status.textContent = "Processando avisos pendentes…";
    notice(feedback, "");
    try {
      const result = await request("whatsapp-process");
      await load(result.processed);
    } catch (error) {
      await load();
      notice(feedback, error.message);
    }
  });
  await load();
}
