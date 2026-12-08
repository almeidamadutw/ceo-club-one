export function alphabeticalSupportOptions(options: Record<string, string>) {
  return Object.entries(options).sort(([, first], [, second]) =>
    first.localeCompare(second, "pt-BR", { sensitivity: "base" }));
}

export const centralSystems = {
  "cc-one": "CEO Club Hub",
  mentoria: "CEO Club Mentoria",
  avera: "AVERA · CRM",
  nezva: "NEZVA · ADM",
  lyrva: "LYVRA · Finance",
  sterya: "STERYA · CPE",
  "re-human": "RE-HUMAN · RH",
} as const;

export const centralSupportTitle = `Central de Suporte | ${centralSystems["cc-one"]}`;

export const centralUnits = {
  sorocaba: "Sorocaba",
  salto: "Salto",
  mentoria: "Mentoria",
  outra: "Outra unidade",
} as const;

export const centralCategories = {
  mudanca: "Pedido de mudança",
  bug: "Falha no sistema",
  problema_tecnico: "Ajuda técnica",
  acesso: "Novo acesso",
  ativacao_acesso: "Ativar acesso",
  desativacao_acesso: "Desativar acesso",
  alteracao_senha: "Trocar ou recuperar senha",
  codigo: "Solicitar código",
  troca_perfil: "Alterar perfil ou unidade",
  duvida_aula: "Dúvida sobre aula",
  duvida_financeira: "Dúvida financeira",
  duvida_atividade: "Dúvida sobre atividade",
  outro: "Outro assunto",
} as const;

export const accessCategories = [
  "acesso", "ativacao_acesso", "desativacao_acesso", "alteracao_senha", "codigo", "troca_perfil",
] as const;

export function isMentoriaCodeCategory(system: unknown, category: unknown) {
  return system === "mentoria" && (category === "codigo" || category === "alteracao_senha" || category === "ativacao_acesso");
}

export const centralStages = {
  novo: "Recebido",
  triagem: "Em triagem",
  aguardando_dra: "Com a Dra. Luciana",
  aprovado: "Aprovado",
  negado: "Negado",
  em_execucao: "Em execução",
  concluido: "Concluído",
  cancelado: "Cancelado",
} as const;

export type CentralSystem = keyof typeof centralSystems;
export type CentralUnit = keyof typeof centralUnits;
export type CentralCategory = keyof typeof centralCategories;
export type CentralStage = keyof typeof centralStages;

const commonTicketCategories = ["problema_tecnico", "bug", "mudanca", "outro"] as const;
const categoriesBySystem: Partial<Record<CentralSystem, readonly CentralCategory[]>> = {
  "cc-one": accessCategories,
  mentoria: ["duvida_aula", "duvida_atividade", "duvida_financeira"],
  lyrva: ["duvida_financeira"],
};

export function newTicketCategories(system: CentralSystem | "") {
  const keys = system ? [...(categoriesBySystem[system] ?? []), ...commonTicketCategories] : [];
  return Object.fromEntries(keys.map((key) => [key, centralCategories[key]]));
}

export type CentralRole = "support" | "approver" | "requester";
export type CentralAction = "triage" | "forward" | "approve" | "deny" | "start" | "complete" | "reply" | "cancel";
export type CentralTicket = {
  id: string;
  usuario_id: string | null;
  nome_usuario: string | null;
  email_usuario: string | null;
  categoria: string | null;
  prioridade: string | null;
  assunto: string | null;
  mensagem: string | null;
  created_at: string | null;
  updated_at: string | null;
  responsavel_nome: string | null;
  sistema: CentralSystem;
  hub_login_alvo: string | null;
  hub_company_id?: string | null;
  hub_branch_id?: string | null;
  hub_company_name?: string | null;
  hub_branch_name?: string | null;
  unidade: CentralUnit | null;
  etapa: CentralStage;
  identidade_verificada: boolean;
  legado: boolean;
  encaminhado_em: string | null;
  aprovador_nome: string | null;
  decidido_em: string | null;
  motivo_decisao: string | null;
  comprovante_texto: string | null;
  tem_comprovante: boolean;
};

export type CentralTicketSummary = Pick<CentralTicket, "id" | "assunto" | "sistema" | "unidade" | "etapa" | "updated_at"
  | "hub_company_id" | "hub_branch_id" | "hub_company_name" | "hub_branch_name">;

export function ticketUnitLabel(ticket: Pick<CentralTicketSummary, "unidade" | "hub_company_id" | "hub_branch_id" | "hub_branch_name">
  & Partial<Pick<CentralTicket, "hub_login_alvo">>) {
  if (ticket.hub_branch_name) return ticket.hub_branch_name;
  if (ticket.hub_company_id && ticket.hub_branch_id === null) return "Todas as unidades da empresa";
  if (ticket.hub_login_alvo && ticket.unidade === "mentoria") return "Hub · todas as unidades";
  return ticket.unidade ? centralUnits[ticket.unidade] : null;
}

export type CentralEvent = {
  id: string;
  ticket_id: string;
  action: string;
  actor_id: string | null;
  actor_name: string | null;
  from_stage: CentralStage | null;
  to_stage: CentralStage | null;
  note: string | null;
  created_at: string;
};

export type CentralMessage = {
  id: string;
  ticket_id: string;
  autor_id: string | null;
  autor_nome: string | null;
  autor_role: string | null;
  mensagem: string;
  tipo: string | null;
  created_at: string | null;
};

export type CentralNotification = {
  id: string;
  ticket_id: string;
  kind: "new_ticket" | "approval_requested" | "approval_decided";
  read_at: string | null;
  created_at: string;
};

export const notificationLabels: Record<CentralNotification["kind"], { title: string; body: string }> = {
  new_ticket: { title: "Novo chamado", body: "Um ticket chegou à fila de suporte." },
  approval_requested: { title: "Aprovação solicitada", body: "Um ticket aguarda sua decisão." },
  approval_decided: { title: "Decisão registrada", body: "Confira o resultado da aprovação do ticket." },
};

export function parseSystem(value: unknown): CentralSystem | undefined {
  if (value === "co-hub") return "mentoria";
  return typeof value === "string" && Object.hasOwn(centralSystems, value) ? value as CentralSystem : undefined;
}

export function parseUnit(value: unknown): CentralUnit | undefined {
  return typeof value === "string" && Object.hasOwn(centralUnits, value) ? value as CentralUnit : undefined;
}

export function parseCategory(value: unknown): CentralCategory | undefined {
  if (value === "senha") return "alteracao_senha";
  return typeof value === "string" && Object.hasOwn(centralCategories, value) ? value as CentralCategory : undefined;
}

export function isAccessCategory(value: unknown) {
  return accessCategories.some((category) => category === value);
}

export function ticketReference(id: string) {
  return "CC-" + id.slice(0, 8).toUpperCase();
}

export function isTicketId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}


export function nomeCategoriaTicket(categoria: unknown) {
  const normalizada = String(categoria ?? "").trim().toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replaceAll(" ", "_");
  const chave = parseCategory(normalizada);
  return chave ? centralCategories[chave] : "Outro";
}

export function nomePrioridadeTicket(prioridade: unknown) {
  const normalizada = String(prioridade ?? "").trim().toLowerCase();
  if (normalizada === "baixa") return "Baixa";
  if (normalizada === "alta") return "Alta";
  if (["urgente", "critica", "crítica"].includes(normalizada)) return "Urgente";
  return "Média";
}
