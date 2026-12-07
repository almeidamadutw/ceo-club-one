import { useId, useRef, useState, type FormEvent } from "react";
import {
  centralCategories,
  centralStages,
  centralSystems,
  isAccessCategory,
  parseCategory,
  ticketReference,
  ticketUnitLabel,
  type CentralAction,
  type CentralEvent,
  type CentralMessage,
  type CentralRole,
  type CentralTicket,
} from "./definitions";
import { nomeCategoriaTicket, nomePrioridadeTicket } from "./definitions";
import styles from "./ticket-detail.module.css";

const eventos: Record<string, string> = {
  created: "Ticket aberto",
  triage: "Triagem iniciada",
  forward: "Encaminhado à Dra. Luciana",
  approve: "Solicitação aprovada",
  deny: "Solicitação negada",
  start: "Execução iniciada",
  complete: "Execução concluída",
  cancel: "Chamado cancelado",
  reply: "Mensagem enviada",
  legacy_import: "Histórico anterior à Central",
  identity_verified: "Identidade confirmada",
  access_code_issued: "Código de acesso emitido",
  admin_executed: "Operação de suporte registrada",
  admin_rejected: "Operação recusada pelo sistema",
  admin_uncertain: "Operação aguardando confirmação",
  whatsapp_sent: "Aviso aceito pelo WhatsApp",
  whatsapp_failed: "Falha no envio do WhatsApp",
};

const dataHora = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Sao_Paulo",
});

function formatarData(data: string | null | undefined) {
  if (!data) return "";
  const valor = new Date(data);
  return Number.isNaN(valor.valueOf()) ? "" : dataHora.format(valor);
}

function tituloEvento(evento: CentralEvent) {
  const etapa = evento.to_stage ? centralStages[evento.to_stage] : null;
  return eventos[evento.action] ?? etapa ?? "Ticket atualizado";
}

const tiposAceitos = ["image/png", "image/jpeg", "image/webp"];
const tamanhoMaximo = 3 * 1024 * 1024;

type TicketDetailProps = {
  ticket: CentralTicket;
  events: CentralEvent[];
  messages: CentralMessage[];
  role: CentralRole;
  approverConfigured: boolean;
  canDecideForwarded: boolean;
  canCancel: boolean;
  onAction: (action: CentralAction, text?: string, proof?: File) => Promise<void>;
  onOpenProof: () => Promise<void>;
};

export function TicketDetail(props: TicketDetailProps) {
  return <ConteudoTicket key={props.ticket.id} {...props} />;
}

export default TicketDetail;

function ConteudoTicket({
  ticket, events, messages, role, approverConfigured, canDecideForwarded, canCancel, onAction, onOpenProof,
}: TicketDetailProps) {
  const detalheId = useId();
  const [formulario, setFormulario] = useState<"deny" | "complete" | "cancel" | null>(null);
  const [justificativa, setJustificativa] = useState("");
  const [relato, setRelato] = useState("");
  const [arquivo, setArquivo] = useState<File | undefined>();
  const [resposta, setResposta] = useState("");
  const [pendente, setPendente] = useState(false);
  const [erro, setErro] = useState("");
  const [linkParaCopiar, setLinkParaCopiar] = useState("");
  const [linkCopiado, setLinkCopiado] = useState(false);
  const arquivoInput = useRef<HTMLInputElement>(null);
  const emCurso = useRef(false);

  const suporte = role === "support";
  const equipe = suporte || role === "approver";
  const emAnalise = ticket.etapa === "novo" || ticket.etapa === "triagem";
  const podeTriar = suporte && emAnalise;
  const podeDecidir = podeTriar ||
    (role === "approver" && ticket.etapa === "aguardando_dra" && canDecideForwarded);
  const podeIniciar = suporte && ticket.etapa === "aprovado";
  const podeConcluir = suporte && ticket.etapa === "em_execucao";
  const aguardaDra = suporte && ticket.etapa === "aguardando_dra";
  const cancelado = ticket.etapa === "cancelado";
  const encerrado = cancelado || ticket.etapa === "negado" || ticket.etapa === "concluido";
  const podeResponder = !encerrado;
  const podeCancelar = canCancel && !encerrado;
  const temControles = podeTriar || podeDecidir || podeIniciar || podeConcluir || aguardaDra || podeCancelar;
  const categoria = parseCategory(ticket.categoria);
  const categoriaLabel = categoria ? centralCategories[categoria] : nomeCategoriaTicket(ticket.categoria);
  const veAcessosHub = podeConcluir && ["cc-one", "mentoria", "lyrva", "sterya"].includes(ticket.sistema) && isAccessCategory(ticket.categoria);
  const unidadeClinica = ticket.unidade === "salto" || ticket.unidade === "sorocaba";
  const veIntegracaoSteryA = podeConcluir && ticket.sistema === "sterya" && unidadeClinica &&
    ["mudanca", "problema_tecnico", "bug"].includes(categoria ?? "");
  const adminLink = "/suporte/?" + new URLSearchParams({
    aba: "gerenciar-acessos", sistema: ticket.sistema === "lyrva" ? "lyvra" : ticket.sistema,
    unidade: ticket.unidade ?? "", ticket: ticket.id,
    ...(ticket.sistema === "cc-one" && ticket.hub_login_alvo ? { usuario: ticket.hub_login_alvo } : {}),
    ...(ticket.hub_company_id ? { empresa: ticket.hub_company_id } : {}),
    ...(ticket.hub_branch_id ? { unidadeId: ticket.hub_branch_id }
      : ticket.hub_company_id && ticket.hub_branch_id === null ? { abrangencia: "todas" } : {}),
  });
  const unidade = ticketUnitLabel(ticket);
  const integrationLink = "/suporte/?" + new URLSearchParams({
    aba: "integracoes", sistema: "sterya", unidade: ticket.unidade ?? "", ticket: ticket.id,
  });

  async function copiarLinkAprovacao() {
    const link = new URL("/suporte/", window.location.origin);
    link.searchParams.set("ticket", ticket.id);
    try {
      await navigator.clipboard.writeText(link.href);
      setLinkCopiado(true);
      setLinkParaCopiar("");
    } catch {
      setLinkCopiado(false);
      setLinkParaCopiar(link.href);
    }
  }

  async function executar(operacao: () => Promise<void>, aoConcluir?: () => void) {
    if (emCurso.current) return;
    emCurso.current = true;
    setPendente(true);
    setErro("");

    try {
      await operacao();
      aoConcluir?.();
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Não foi possível atualizar o chamado.");
    } finally {
      emCurso.current = false;
      setPendente(false);
    }
  }

  function selecionarArquivo(file: File | undefined) {
    setArquivo(undefined);
    setErro("");
    if (!file) return;

    if (!tiposAceitos.includes(file.type) || file.size === 0 || file.size > tamanhoMaximo) {
      if (arquivoInput.current) arquivoInput.current.value = "";
      setErro("Selecione uma imagem PNG, JPG ou WebP de até 3 MB.");
      return;
    }

    setArquivo(file);
  }

  function abrirFormulario(tipo: "deny" | "complete" | "cancel") {
    setErro("");
    setFormulario(tipo);
  }

  function fecharFormulario() {
    setErro("");
    setArquivo(undefined);
    setFormulario(null);
  }

  function concluir(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const texto = relato.trim();
    if (!texto && !arquivo) {
      setErro("Escreva o que foi feito ou anexe um print para concluir.");
      return;
    }
    void executar(() => onAction("complete", texto, arquivo), () => {
      setRelato("");
      setArquivo(undefined);
      setFormulario(null);
    });
  }

  function negar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const texto = justificativa.trim();
    if (texto.length < 3) {
      setErro("Informe o motivo da negativa.");
      return;
    }
    void executar(() => onAction("deny", texto), () => {
      setJustificativa("");
      setFormulario(null);
    });
  }

  function responder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const texto = resposta.trim();
    if (!texto) {
      setErro("Digite a mensagem antes de enviar.");
      return;
    }
    void executar(() => onAction("reply", texto), () => setResposta(""));
  }

  return (
    <article className={styles.detail} aria-labelledby={`${detalheId}-titulo`} aria-busy={pendente}>
      <header className={styles.header}>
        <div className={styles.eyebrow}>
          <span className={styles.protocol}>{ticketReference(ticket.id)}</span>
          <span className={styles.stage} data-stage={ticket.etapa}>{centralStages[ticket.etapa]}</span>
        </div>
        <h2 id={`${detalheId}-titulo`}>{ticket.assunto || "Chamado de suporte"}</h2>
        <div className={styles.meta}>
          {ticket.nome_usuario && <span>{ticket.nome_usuario}</span>}
          {ticket.created_at && <time dateTime={ticket.created_at}>{formatarData(ticket.created_at)}</time>}
        </div>
      </header>

      <div className={styles.body}>
        <dl className={styles.facts}>
          <div><dt>Sistema</dt><dd>{centralSystems[ticket.sistema]}</dd></div>
          {ticket.hub_login_alvo && <div><dt>Usuário do Hub</dt><dd>{ticket.hub_login_alvo}</dd></div>}
          {ticket.hub_company_name && <div><dt>Empresa</dt><dd>{ticket.hub_company_name}</dd></div>}
          {unidade && <div><dt>{ticket.sistema === "cc-one" && isAccessCategory(ticket.categoria) ? "Lotação" : "Unidade"}</dt><dd>{unidade}</dd></div>}
          <div><dt>Pedido</dt><dd>{categoriaLabel}</dd></div>
          {equipe && <div><dt>Prioridade</dt><dd>{nomePrioridadeTicket(ticket.prioridade)}</dd></div>}
          {equipe && ticket.responsavel_nome && <div><dt>Responsável</dt><dd>{ticket.responsavel_nome}</dd></div>}
        </dl>
        {equipe && (ticket.email_usuario || !ticket.identidade_verificada) && (
          <div className={styles.identity}>
            {ticket.email_usuario && <span>{ticket.email_usuario}</span>}
            {!ticket.identidade_verificada && <span className={styles.unverified}>Identidade a confirmar</span>}
          </div>
        )}
        <section className={styles.section}>
          <h3>O que foi solicitado</h3>
          <p className={styles.copy}>{ticket.mensagem || "O chamado foi registrado sem descrição."}</p>
        </section>
        {cancelado && <p className={styles.note}>Chamado cancelado por abertura errada.</p>}

        {erro && <p className={styles.error} role="alert">{erro}</p>}
        {veAcessosHub && <div className={styles.actions}>
          <a className={styles.secondary} href={adminLink}>
            Gerenciar acesso deste chamado
          </a>
        </div>}
        {veIntegracaoSteryA && <div className={styles.actions}>
          <a className={styles.secondary} href={integrationLink}>Gerenciar integração deste chamado</a>
        </div>}

        {temControles && (
          <section className={styles.section} aria-labelledby={`${detalheId}-acao`}>
            <h3 id={`${detalheId}-acao`}>Próxima ação</h3>
            {aguardaDra && (
              <>
                <p className={styles.note}>O ticket está na fila de aprovação da Dra. Luciana. A decisão fica registrada aqui.</p>
                <div className={styles.actions}>
                  <button type="button" className={styles.secondary} onClick={() => void copiarLinkAprovacao()}>
                    Copiar link de aprovação
                  </button>
                  {linkCopiado && <p role="status" className={styles.note}>Link copiado.</p>}
                </div>
                {linkParaCopiar && <label className={styles.share}>Link de aprovação
                  <input readOnly value={linkParaCopiar} onFocus={(event) => event.currentTarget.select()} />
                </label>}
              </>
            )}
            {formulario === null && (podeTriar || podeDecidir || podeIniciar || podeConcluir || podeCancelar) && (
              <div className={styles.actions}>
                {(podeTriar || podeDecidir) && (
                  <>
                    {podeDecidir && <button
                      type="button"
                      className={styles.primary}
                      disabled={pendente}
                      onClick={() => void executar(() => onAction("approve"))}
                    >
                      Aprovar
                    </button>}
                    {podeTriar && (
                      <button
                        type="button"
                        className={styles.secondary}
                        disabled={pendente || !approverConfigured}
                        onClick={() => void executar(() => onAction("forward"))}
                      >
                        Encaminhar à Dra. Luciana
                      </button>
                    )}
                    {podeTriar && ticket.etapa === "novo" && (
                      <button
                        type="button"
                        className={styles.secondary}
                        disabled={pendente}
                        onClick={() => void executar(() => onAction("triage"))}
                      >
                        Iniciar triagem
                      </button>
                    )}
                    {podeDecidir && <button type="button" className={styles.danger} disabled={pendente} onClick={() => abrirFormulario("deny")}>
                      Negar
                    </button>}
                  </>
                )}
                {podeIniciar && (
                  <button
                    type="button"
                    className={styles.primary}
                    disabled={pendente}
                    onClick={() => void executar(() => onAction("start"))}
                  >
                    Iniciar execução
                  </button>
                )}
                {podeConcluir && (
                  <button type="button" className={styles.primary} disabled={pendente} onClick={() => abrirFormulario("complete")}>
                    Registrar execução
                  </button>
                )}
                {podeCancelar && (
                  <button type="button" className={styles.danger} disabled={pendente} onClick={() => abrirFormulario("cancel")}>
                    Cancelar por abertura errada
                  </button>
                )}
              </div>
            )}
            {podeTriar && !approverConfigured && (
              <p className={styles.note}>O encaminhamento estará disponível após vincular a conta da Dra. Luciana à Central.</p>
            )}
            {formulario === "cancel" && podeCancelar && (
              <form className={styles.form} onSubmit={(event) => {
                event.preventDefault();
                void executar(() => onAction("cancel"), fecharFormulario);
              }}>
                <p className={styles.note}>Confirma o cancelamento por abertura errada? O protocolo e o histórico ficarão disponíveis para consulta.</p>
                <div className={styles.actions}>
                  <button className={styles.dangerFilled} disabled={pendente}>{pendente ? "Cancelando…" : "Confirmar cancelamento"}</button>
                  <button type="button" className={styles.secondary} disabled={pendente} onClick={fecharFormulario}>Voltar</button>
                </div>
              </form>
            )}
            {formulario === "deny" && podeDecidir && (
              <form className={styles.form} onSubmit={negar}>
                <label htmlFor={`${detalheId}-motivo`}>Motivo da negativa</label>
                <textarea id={`${detalheId}-motivo`} rows={3} maxLength={1500} required value={justificativa} disabled={pendente} onChange={(event) => setJustificativa(event.target.value)} />
                <div className={styles.actions}>
                  <button className={styles.dangerFilled} disabled={pendente}>{pendente ? "Registrando…" : "Confirmar negativa"}</button>
                  <button type="button" className={styles.secondary} disabled={pendente} onClick={fecharFormulario}>Voltar</button>
                </div>
              </form>
            )}
            {formulario === "complete" && podeConcluir && (
              <form className={styles.form} onSubmit={concluir}>
                <p className={styles.note}>Descreva a mudança ou anexe um print. Antes de salvar, oculte senhas, códigos e dados de pacientes.</p>
                <label htmlFor={`${detalheId}-relato`}>O que foi feito</label>
                <textarea
                  id={`${detalheId}-relato`}
                  rows={3}
                  maxLength={5000}
                  value={relato}
                  disabled={pendente}
                  onChange={(event) => setRelato(event.target.value)}
                />
                <label htmlFor={`${detalheId}-arquivo`}>Print da execução</label>
                <input
                  ref={arquivoInput}
                  id={`${detalheId}-arquivo`}
                  type="file"
                  accept={tiposAceitos.join(",")}
                  disabled={pendente}
                  onChange={(event) => selecionarArquivo(event.target.files?.[0])}
                />
                <small>PNG, JPG ou WebP até 3 MB.</small>
                <div className={styles.actions}>
                  <button className={styles.primary} disabled={pendente}>{pendente ? "Salvando…" : "Salvar e concluir"}</button>
                  <button type="button" className={styles.secondary} disabled={pendente} onClick={fecharFormulario}>Voltar</button>
                </div>
              </form>
            )}
          </section>
        )}

        {(ticket.aprovador_nome || ticket.motivo_decisao) && (
          <section className={styles.section}>
            <h3>Decisão</h3>
            <p className={styles.note}>
              {[ticket.aprovador_nome, formatarData(ticket.decidido_em)].filter(Boolean).join(" · ")}
            </p>
            {ticket.motivo_decisao && <p className={styles.copy}>{ticket.motivo_decisao}</p>}
          </section>
        )}

        {equipe && (ticket.tem_comprovante || ticket.comprovante_texto || (encerrado && !cancelado && ticket.legado)) && (
          <section className={styles.section}>
            <h3>Comprovante</h3>
            {ticket.comprovante_texto && <p className={styles.copy}>{ticket.comprovante_texto}</p>}
            {ticket.tem_comprovante && (
              <button type="button" className={styles.secondary} disabled={pendente} onClick={() => void executar(onOpenProof)}>Abrir print</button>
            )}
            {ticket.legado && !ticket.tem_comprovante && !ticket.comprovante_texto && (
              <p className={styles.note}>Chamado encerrado antes da exigência de comprovante.</p>
            )}
          </section>
        )}

        {(messages.length > 0 || podeResponder) && (
          <section className={styles.section}>
            <h3>Conversa</h3>
            {messages.length > 0 && (
              <ol className={styles.messages}>
                {messages.map((message) => (
                  <li key={message.id}>
                    <div className={styles.lineMeta}>
                      <strong>{message.autor_nome || (message.tipo === "sistema" ? "Central de Suporte" : "Usuário")}</strong>
                      {message.created_at && <time dateTime={message.created_at}>{formatarData(message.created_at)}</time>}
                    </div>
                    <p className={styles.copy}>{message.mensagem}</p>
                  </li>
                ))}
              </ol>
            )}
            {podeResponder && (
              <form className={styles.form} onSubmit={responder}>
                <label htmlFor={`${detalheId}-mensagem`}>Nova mensagem</label>
                <textarea
                  id={`${detalheId}-mensagem`}
                  rows={3}
                  maxLength={5000}
                  required
                  value={resposta}
                  disabled={pendente}
                  onChange={(event) => setResposta(event.target.value)}
                />
                <button className={styles.secondary} disabled={pendente}>{pendente ? "Aguarde…" : "Enviar mensagem"}</button>
              </form>
            )}
          </section>
        )}

        {equipe && (
          <section className={styles.section}>
            <h3>Histórico</h3>
            {events.length > 0 ? (
              <ol className={styles.timeline}>
                {events.map((evento) => (
                  <li key={evento.id}>
                    <div className={styles.lineMeta}>
                      <strong>{tituloEvento(evento)}</strong>
                      {evento.created_at && <time dateTime={evento.created_at}>{formatarData(evento.created_at)}</time>}
                    </div>
                    <span>{evento.actor_name || "Central de Suporte"}</span>
                    {evento.note && <p className={styles.copy}>{evento.note}</p>}
                  </li>
                ))}
              </ol>
            ) : <p className={styles.note}>Nenhuma movimentação registrada.</p>}
          </section>
        )}
      </div>
    </article>
  );
}
