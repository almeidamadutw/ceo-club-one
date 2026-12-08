import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  alphabeticalSupportOptions, centralCategories, centralStages, centralSupportTitle, centralSystems, centralUnits, isAccessCategory, isTicketId,
  newTicketCategories, notificationLabels, ticketReference, ticketUnitLabel,
  type CentralAction, type CentralCategory, type CentralEvent, type CentralMessage,
  type CentralNotification, type CentralRole, type CentralSystem, type CentralTicket, type CentralTicketSummary, type CentralUnit,
} from "./definitions";
import TicketDetail from "./TicketDetail";
import styles from "./central-support.module.css";

const api = "/api/central-support";
const timeFormat = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "short" });
const pages = {
  chamados: "Chamados", acessos: "Pedidos de acesso", aprovacoes: "Aprovações",
} as const;
const priorities = { baixa: "Baixa", media: "Média", alta: "Alta", urgente: "Urgente" };
type Tab = keyof typeof pages;
type Session = { role: CentralRole; key: string };
type Details = { canDecideForwarded: boolean; canCancel: boolean; ticket: CentralTicket; events: CentralEvent[]; messages: CentralMessage[] };
export type Initial = {
  initialSystem?: CentralSystem;
  initialUnit?: CentralUnit;
  initialCompanyId?: string;
  initialBranchId?: string;
  initialAccessAllUnits?: boolean;
  initialCategory?: CentralCategory;
  initialTicket?: string;
  initialOpen: boolean;
  loginHref: string;
  isSignedIn: boolean;
  initialTab: Tab;
  initialSearch?: string;
  initialHubLogin?: string;
  previousAccessTicket?: string;
};
type View = { role: CentralRole; approverConfigured: boolean; tickets: CentralTicketSummary[]; nextPage: number | null };
type Filters = { busca: string; sistema: string; unidade: string; categoria: string; etapa: string; prioridade: string; identidade: string };
const defaultFilters: Filters = { busca: "", sistema: "", unidade: "", categoria: "", etapa: "", prioridade: "", identidade: "" };
const icons = {
  tickets: <><path d="M4 7.5A2.5 2.5 0 0 0 4 12.5V17a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 17v-4.5a2.5 2.5 0 0 1 0-5V7a1.5 1.5 0 0 0-1.5-1.5h-13A1.5 1.5 0 0 0 4 7Z"/><path d="M14 8.5v1m0 2v1m0 2v1"/></>,
  shield: <><path d="M12 22s7-3.5 7-9V5l-7-3-7 3v8c0 5.5 7 9 7 9Z"/><path d="m9 12 2 2 4-4"/></>,
  bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0"/></>,
  plus: <path d="M12 5v14M5 12h14"/>,
  search: <><circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/></>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
};

function Icon({ name }: { name: keyof typeof icons }) {
  return <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">{icons[name]}</svg>;
}

class TicketApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function request<T>(suffix = "", session?: Session | null, data?: Record<string, unknown> | FormData): Promise<T> {
  const headers = new Headers();
  if (data && !(data instanceof FormData)) headers.set("Content-Type", "application/json");
  const result = await fetch(api + suffix, {
    headers, credentials: "same-origin", cache: "no-store", method: data ? "POST" : "GET",
    body: data instanceof FormData ? data : data ? JSON.stringify(data) : undefined,
  });
  const payload = await result.json().catch(() => null);
  if (!result.ok || !payload?.ok) {
    if (result.status === 401 && session) {
      window.dispatchEvent(new CustomEvent("central-ticket-session-invalid", { detail: session.key }));
    }
    throw new TicketApiError(result.status, payload?.error || "Não foi possível concluir a solicitação.");
  }
  return payload;
}

function describe(error: unknown) {
  return error instanceof Error ? error.message : "Não foi possível concluir a solicitação.";
}

function SelectField({ label, name, value, onChange, options, placeholder, required, disabled, alphabetical = false }: {
  label: string; name: string; value: string; onChange: (value: string) => void; options: Record<string, string>; placeholder: string;
  required?: boolean; disabled?: boolean; alphabetical?: boolean;
}) {
  const id = useId();
  const entries = alphabetical ? alphabeticalSupportOptions(options) : Object.entries(options);
  return <div className={styles.field}>
    <label htmlFor={id}>{label}</label>
    <select id={id} name={name} value={value} onChange={(event) => onChange(event.target.value)} required={required} disabled={disabled}>
      <option value="">{placeholder}</option>
      {entries.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>
  </div>;
}

type DirectoryUnit = { id: string; name: string; legacyUnit: CentralUnit | null };
type DirectoryCompany = { id: string; name: string; units: DirectoryUnit[] };
type CompanySelection = { companyId: string; branchId: string };
const allCompanyUnits = "todas";
const noCompany = { companyId: "", branchId: "" };

function initialCompanySelection(companies: DirectoryCompany[], initial: Initial): CompanySelection {
  const matchUnit = (unit: DirectoryUnit) => initial.initialBranchId ? unit.id === initial.initialBranchId
    : (initial.initialUnit === "salto" || initial.initialUnit === "sorocaba") && unit.legacyUnit === initial.initialUnit;
  const matchingCompanies = companies.filter((company) => company.units.some(initial.initialAccessAllUnits && initial.initialUnit === "mentoria"
    ? ({legacyUnit}) => legacyUnit === "salto" || legacyUnit === "sorocaba" : matchUnit));
  const company = initial.initialCompanyId ? companies.find(({id}) => id === initial.initialCompanyId)
    : matchingCompanies.length === 1 ? matchingCompanies[0] : companies.length === 1 ? companies[0] : undefined;
  if (!company) return noCompany;
  const matchingUnits = company.units.filter(matchUnit);
  const branchId = initial.initialAccessAllUnits ? allCompanyUnits : matchingUnits.length === 1 ? matchingUnits[0].id : "";
  return { companyId: company.id, branchId };
}

function FormCard({ initial, guest, onSend, onClose }: {
  initial: Initial; guest: boolean; onSend: (body: Record<string, unknown>) => Promise<string>; onClose?: () => void;
}) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState("");
  const initialOrigin = isAccessCategory(initial.initialCategory) ? "cc-one" : initial.initialSystem ?? "";
  const [category, setCategory] = useState<CentralCategory | "">(
    initial.initialCategory && Object.hasOwn(newTicketCategories(initialOrigin), initial.initialCategory) ? initial.initialCategory : "",
  );
  const [origin, setOrigin] = useState<CentralSystem | "">(initialOrigin);
  const [unit, setUnit] = useState<CentralUnit | "">(initial.initialUnit ?? (initialOrigin === "mentoria" ? "mentoria" : ""));
  const [companies, setCompanies] = useState<DirectoryCompany[] | null>(null);
  const [directoryError, setDirectoryError] = useState(false);
  const [directoryAttempt, setDirectoryAttempt] = useState(0);
  const [companySelection, setCompanySelection] = useState<CompanySelection | null>(null);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const Heading = initial.initialOpen ? "h1" : "h2";
  const categoryOptions = newTicketCategories(origin);
  const access = isAccessCategory(category);
  const clinicUnits = { salto: centralUnits.salto, sorocaba: centralUnits.sorocaba };
  const unitOptions = origin === "sterya" ? clinicUnits : centralUnits;
  const selectedUnit = Object.hasOwn(unitOptions, unit) ? unit : "";
  const prefillCompany = access || initial.initialCompanyId || initial.initialBranchId;
  const selection = companySelection ?? (prefillCompany ? initialCompanySelection(companies ?? [], initial) : noCompany);
  const selectedCompany = companies?.find(({ id }) => id === selection.companyId);
  const selectedBranch = selectedCompany?.units.find(({ id }) => id === selection.branchId);
  const useCompanyScope = access || Boolean(selectedCompany);
  const canSelectCompanyWide = Boolean(selectedCompany && (!access || selectedCompany.units.length));
  const companyWide = canSelectCompanyWide && selection.branchId === allCompanyUnits;
  const scopeReady = !useCompanyScope || Boolean(selectedCompany && (selectedBranch || companyWide));
  const branches = Object.fromEntries(selectedCompany?.units.map(({id, name}) => [id, name]) ?? []);
  if (canSelectCompanyWide) branches[allCompanyUnits] = "Todas as unidades da empresa";
  const hasCategory = Boolean(category);

  useEffect(() => {
    if (!hasCategory || companies) return;
    let cancelled = false;
    const query = new URLSearchParams({ mode: "company-directory" });
    if (initial.initialCompanyId) query.set("companyId", initial.initialCompanyId);
    setDirectoryError(false);
    void request<{ companies: DirectoryCompany[] }>("?" + query).then(({ companies: directory }) => {
      if (!Array.isArray(directory)) throw new Error("Diretório indisponível.");
      if (!cancelled) setCompanies(directory);
    }).catch(() => {
      if (!cancelled) setDirectoryError(true);
    });
    return () => { cancelled = true; };
  }, [hasCategory, companies, directoryAttempt, initial.initialCompanyId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    setError("");
    if (!Object.hasOwn(categoryOptions, category)) {
      setError("Selecione o sistema e o tipo de pedido.");
      return;
    }
    if (!scopeReady) {
      setError(access ? "Selecione a empresa e a unidade de lotação do integrante." : "Selecione a unidade desta empresa.");
      return;
    }
    const values = new FormData(event.currentTarget);
    values.delete("companyId");
    values.delete("branchId");
    const body = {
      ...Object.fromEntries(values),
      ...(access ? { sistema: "cc-one" } : {}),
      ...(selectedCompany ? {
        companyId: selectedCompany.id, branchId: selectedBranch?.id ?? null,
        unidade: companyWide ? "mentoria" : selectedBranch?.legacyUnit ?? "outra",
      } : {}),
    };
    const encoded = JSON.stringify(body);
    if (attempt.current?.body !== encoded) attempt.current = { body: encoded, key: crypto.randomUUID() };
    setSending(true);
    try {
      const id = await onSend({ ...body, action: "create", idempotency: attempt.current.key });
      setCreated(id);
    } catch (error) {
      setError(describe(error));
    } finally {
      setSending(false);
    }
  }

  if (created) return <section className={styles.confirmation} role="status">
    <span className={styles.emptyIcon}><Icon name="shield" /></span>
    <Heading>Chamado enviado</Heading>
    <p>Protocolo <strong>{ticketReference(created)}</strong>. Guarde esse número para falar com o suporte.</p>
    {initial.initialOpen && !guest && <a className={styles.primary} href={"/suporte/?ticket=" + encodeURIComponent(created)}>Acompanhar chamado</a>}
    <button className={styles.outline} type="button" onClick={() => { setCreated(""); attempt.current = null; }}>Abrir outro chamado</button>
  </section>;

  return <section className={styles.newCard}>
    <div className={styles.cardHeading}>
      <div><Heading>Abrir chamado</Heading><p>O suporte vai acompanhar seu pedido por aqui.</p></div>
      {onClose && <button type="button" className={styles.iconButton} aria-label="Fechar formulário" onClick={onClose}><Icon name="close" /></button>}
    </div>
    <form onSubmit={submit} className={styles.form}>
      <SelectField label="Sistema" name="sistema" value={origin} onChange={(value) => {
        const system = value as CentralSystem | "";
        setOrigin(system);
        if (!Object.hasOwn(newTicketCategories(system), category)) setCategory("");
        if (system === "mentoria") setUnit("mentoria");
        else if (unit === "mentoria") setUnit("");
      }} options={centralSystems} placeholder="Selecione" required alphabetical />
      <SelectField label="Tipo de pedido" name="categoria" value={category} onChange={(value) => setCategory(value as CentralCategory)}
        options={categoryOptions} placeholder={origin ? "Selecione" : "Selecione o sistema primeiro"} required disabled={!origin} />
      {origin && origin !== "cc-one" && <p className={styles.hint}>Para acesso ou senha, selecione CEO Club Hub.</p>}
      {category && <>
        <div className={styles.formGrid}>
          <SelectField label="Empresa" name="companyId" value={selectedCompany?.id ?? ""}
            onChange={(companyId) => setCompanySelection({ companyId, branchId: "" })}
            options={Object.fromEntries(companies?.map(({id, name}) => [id, name]) ?? [])}
            placeholder={access ? "Selecione" : "Sem empresa selecionada"} required={access} disabled={!companies?.length} alphabetical />
          {useCompanyScope ? <SelectField label={access ? "Unidade de lotação" : "Unidade"} name="branchId"
            value={Object.hasOwn(branches, selection.branchId) ? selection.branchId : ""}
            onChange={(branchId) => setCompanySelection({ companyId: selection.companyId, branchId })}
            options={branches} placeholder="Selecione" required disabled={!selectedCompany || (access && !selectedCompany.units.length)} />
            : <SelectField label="Unidade" name="unidade" value={selectedUnit} onChange={(value) => setUnit(value as CentralUnit)}
              options={unitOptions} placeholder="Selecione" required alphabetical />}
        </div>
        {access && <p className={styles.hint}>O suporte define as unidades de cada aplicativo no cadastro do integrante.</p>}
        {directoryError ? <p className={styles.error} role="alert">Não foi possível carregar empresas e unidades. {" "}
          <button className={styles.textButton} type="button" onClick={() => { setDirectoryError(false); setDirectoryAttempt((value) => value + 1); }}>Tentar novamente</button>
        </p> : companies === null ? <p className={styles.hint} role="status">Carregando empresas e unidades…</p>
          : !companies.length ? <p className={styles.hint} role="status">Não há empresas disponíveis para este pedido.</p>
            : access && selectedCompany && !selectedCompany.units.length ? <p className={styles.hint} role="status">Cadastre uma unidade nesta empresa para solicitar o acesso.</p> : null}
      </>}
      {access && (
        <label className={styles.field}>
          <span>Usuário do Hub para este pedido</span>
          <input name="hub_login_alvo" autoComplete="off" autoCapitalize="none" spellCheck={false}
            placeholder="nome@ceoclubhub" defaultValue={initial.initialHubLogin} maxLength={58} required />
        </label>
      )}
      {guest && <div className={styles.formGrid}>
        <label className={styles.field}><span>Seu nome</span><input name="nome" autoComplete="name" required minLength={2} maxLength={120} /></label>
        <label className={styles.field}><span>E-mail para retorno</span><input name="email" type="email" autoComplete="email" required maxLength={254} /></label>
      </div>}
      <label className={styles.field}><span>Assunto</span><input name="assunto" required minLength={3} maxLength={160}
        placeholder={access ? "Ex. Criar acesso para integrante da equipe" : "Ex. Ajustar relatório de acompanhamento"} /></label>
      <label className={styles.field}><span>Descrição</span><textarea name="mensagem" rows={4} required minLength={5} maxLength={5000}
        defaultValue={initial.previousAccessTicket ? `Pedido referente ao chamado ${initial.previousAccessTicket}.\n\n` : undefined}
        placeholder={access ? "Informe o nome da pessoa e o que precisa ser feito no acesso." : "Explique o que aconteceu ou o que você gostaria de mudar."} /></label>
      <div hidden aria-hidden="true"><input name="confirmacao" tabIndex={-1} autoComplete="off" /></div>
      <p className={styles.hint}>Evite incluir senhas, códigos de acesso ou dados de pacientes.</p>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.formActions}><button className={styles.primary} disabled={sending || !category || !scopeReady}>{sending ? "Enviando…" : "Enviar chamado"}</button></div>
    </form>
  </section>;
}

function Empty({ icon = "tickets", children }: { icon?: keyof typeof icons; children: ReactNode }) {
  return <div className={styles.empty}><span className={styles.emptyIcon}><Icon name={icon} /></span>{children}</div>;
}

export default function CentralSupport(initial: Initial) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [sessionError, setSessionError] = useState("");
  const tab = initial.initialTab;
  const [filters, setFilters] = useState<Filters>({ ...defaultFilters, busca: initial.initialSearch ?? "" });
  const [page, setPage] = useState(1);
  const [view, setView] = useState<View | null>(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [selected, setSelected] = useState(initial.initialTicket ?? "");
  const [details, setDetails] = useState<Details | null>(null);
  const [detailError, setDetailError] = useState("");
  const [showForm, setShowForm] = useState(initial.initialOpen && !initial.initialTicket);
  const [notice, setNotice] = useState("");
  const [notifications, setNotifications] = useState<CentralNotification[]>([]);
  const [showNotifications, setShowNotifications] = useState(false);
  const [browserPermission, setBrowserPermission] = useState<NotificationPermission | "unavailable">("unavailable");
  const announced = useRef(new Set<string>());
  const account = useRef<string | null>(null);
  const detailPanel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!initial.isSignedIn) return;
    let active = true;
    let generation = 0;

    function apply(next: Session | null | undefined) {
      if (!active) return;
      const nextKey = next?.key ?? null;
      if (account.current !== nextKey) {
        if (account.current) {
          setSelected("");
          setShowForm(false);
          setFilters(defaultFilters);
          setPage(1);
        }
        account.current = nextKey;
        setView(null);
        setDetails(null);
        setNotifications([]);
        setListError("");
        setDetailError("");
        setNotice("");
        setShowNotifications(false);
        setLoading(true);
        announced.current.clear();
      }
      setSession(current => current && next && current.key === next.key && current.role === next.role ? current : next);
    }

    async function resolveHub() {
      const current = ++generation;
      try {
        const value = await request<{ userId?: string; role?: CentralRole }>("?mode=role");
        if (!active || current !== generation) return;
        if (!isTicketId(value.userId) || !value.role || !["support", "approver", "requester"].includes(value.role)) {
          throw new TicketApiError(403, "Sessão de chamados indisponível.");
        }
        setSessionError("");
        apply({role: value.role, key: value.userId});
      } catch (error) {
        if (!active || current !== generation) return;
        if (error instanceof TicketApiError && [401, 403].includes(error.status)) {
          setSessionError("");
          apply(null);
        } else {
          setSessionError("Não foi possível verificar a sessão de chamados.");
          apply(undefined);
        }
      }
    }

    const invalid = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === account.current) {
        apply(undefined);
        void resolveHub();
      }
    };

    void resolveHub();
    window.addEventListener("focus", resolveHub);
    window.addEventListener("central-ticket-session-invalid", invalid);
    return () => {
      active = false;
      window.removeEventListener("focus", resolveHub);
      window.removeEventListener("central-ticket-session-invalid", invalid);
    };
  }, [initial.isSignedIn]);

  const refreshList = useCallback(async (previous?: () => boolean) => {
    if (!session || initial.initialOpen) return;
    const params = new URLSearchParams({ page: String(page), aba: tab });
    for (const [key, value] of Object.entries(filters)) {
      if (value) params.set(key, value);
    }
    if (tab === "aprovacoes") params.set("etapa", "aguardando_dra");
    try {
      const data = await request<View>("?" + params, session);
      if (previous?.() || account.current !== session.key) return;
      setView(data);
      setListError("");
    } catch (error) {
      if (!previous?.() && account.current === session.key) setListError(describe(error));
    } finally {
      if (!previous?.() && account.current === session.key) setLoading(false);
    }
  }, [session, filters, tab, page, initial.initialOpen]);

  useEffect(() => {
    if (!session || initial.initialOpen) return;
    let cancelled = false;
    const timer = window.setTimeout(() => void refreshList(() => cancelled), filters.busca ? 250 : 0);
    const interval = window.setInterval(() => void refreshList(() => cancelled), 20000);
    return () => { cancelled = true; window.clearTimeout(timer); window.clearInterval(interval); };
  }, [session, refreshList, filters.busca, initial.initialOpen]);

  const refreshDetails = useCallback(async (id: string, previous?: () => boolean) => {
    if (!session) return false;
    try {
      const data = await request<Details>("?ticket=" + encodeURIComponent(id), session);
      if (!previous?.() && account.current === session.key) { setDetails(data); setDetailError(""); }
      return true;
    } catch (error) {
      if (!previous?.() && account.current === session.key) setDetailError(describe(error));
      return false;
    }
  }, [session]);

  const refreshNotifications = useCallback(async () => {
    if (!session) return;
    const data = await request<{ notifications: CentralNotification[] }>("?mode=notifications", session);
    if (account.current === session.key) setNotifications(data.notifications);
  }, [session]);

  useEffect(() => {
    if (!session || !selected) return;
    let cancelled = false;
    void refreshDetails(selected, () => cancelled).then(async (visible) => {
      if (!visible || cancelled) return;
      try {
        await request("", session, { action: "read", ticketId: selected });
        if (!cancelled) await refreshNotifications();
      } catch { /* Reading a ticket does not depend on notification state. */ }
    });
    const interval = window.setInterval(() => void refreshDetails(selected, () => cancelled), 20000);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, [selected, session, refreshDetails, refreshNotifications]);

  const role = view?.role ?? session?.role;

  useEffect(() => {
    if (!session || !role || role === "requester") return;
    const get = () => void refreshNotifications().catch(() => undefined);
    get();
    const interval = window.setInterval(get, 12000);
    window.addEventListener("focus", get);
    return () => { window.clearInterval(interval); window.removeEventListener("focus", get); };
  }, [session, role, refreshNotifications]);

  const unread = notifications.filter((item) => !item.read_at);

  useEffect(() => {
    if (!session) return;
    const unread = notifications.filter((item) => !item.read_at);
    document.title = unread.length ? `(${unread.length}) ${centralSupportTitle}` : centralSupportTitle;
    if (!("Notification" in window)) return () => { document.title = centralSupportTitle; };
    for (const item of unread) {
      if (Notification.permission !== "granted" || announced.current.has(item.id)) continue;
      announced.current.add(item.id);
      const key = "cc-one-support-notification:" + item.id;
      try {
        if (localStorage.getItem(key)) continue;
        localStorage.setItem(key, "1");
      } catch { /* The per-tab deduplication still works. */ }
      const copy = notificationLabels[item.kind];
      try {
        const notification = new Notification(copy.title, { body: copy.body, tag: item.id });
        notification.onclick = () => { window.focus(); window.location.assign("/suporte/?ticket=" + encodeURIComponent(item.ticket_id)); };
      } catch { /* The counter remains available when a browser blocks desktop banners. */ }
    }
    return () => { document.title = centralSupportTitle; };
  }, [session, notifications, browserPermission]);

  function setFilter(key: keyof Filters, value: string) {
    setPage(1);
    setLoading(true);
    setFilters((current) => ({ ...current, [key]: value }));
  }

  function selectTicket(id: string) {
    setSelected(id);
    setDetailError("");
    setShowForm(false);
    setShowNotifications(false);
    const url = new URL(window.location.href);
    url.searchParams.delete("novo");
    url.searchParams.set("ticket", id);
    window.history.replaceState(window.history.state, "", url);
    if (selected === id && session) void request("", session, { action: "read", ticketId: id }).then(refreshNotifications).catch(() => undefined);
    if (window.matchMedia("(max-width: 900px)").matches) window.setTimeout(() => detailPanel.current?.scrollIntoView({ block: "start", behavior: "smooth" }), 70);
  }

  async function create(body: Record<string, unknown>) {
    const result = await request<{ id: string }>(session ? "" : "?guest=1", session, body);
    if (session && account.current === session.key && !initial.initialOpen) {
      setNotice("Chamado " + ticketReference(result.id) + " criado.");
      selectTicket(result.id);
      await refreshList();
    }
    return result.id;
  }

  async function ticketAction(action: CentralAction, text?: string, proof?: File) {
    if (!selected || !session) return;
    let body: Record<string, unknown> | FormData = { action, ticketId: selected, text };
    if (proof) {
      body = new FormData();
      body.set("action", action);
      body.set("ticketId", selected);
      body.set("text", text ?? "");
      body.set("proof", proof);
    }
    await request("", session, body);
    await Promise.all([refreshDetails(selected), refreshList()]);
  }

  async function openProof() {
    if (!selected || !session) return;
    const windowForProof = window.open("about:blank", "_blank");
    if (!windowForProof) throw new Error("Permita abrir uma nova aba para ver o comprovante.");
    windowForProof.opener = null;
    try {
      const result = await fetch(api + "?mode=proof&ticket=" + encodeURIComponent(selected), {
        credentials: "same-origin", cache: "no-store",
      });
      if (!result.ok) throw new Error("Não foi possível abrir o comprovante.");
      const blob = await result.blob();
      if (account.current !== session.key) throw new Error("A conta em uso mudou.");
      const image = URL.createObjectURL(blob);
      windowForProof.location.href = image;
      window.setTimeout(() => URL.revokeObjectURL(image), 60000);
    } catch (error) {
      windowForProof.close();
      throw error;
    }
  }

  const isStaff = role === "support" || role === "approver";
  const accessCategories = Object.fromEntries(Object.entries(centralCategories).filter(([key]) => isAccessCategory(key)));
  const current = details?.ticket.id === selected ? details : null;

  if (initial.initialOpen) {
    if (initial.isSignedIn && session === undefined) {
      return <div className={styles.root}><div className={styles.hint} role="status">
        {sessionError ? <>{sessionError} <button type="button" className={styles.textButton} onClick={() => window.location.reload()}>Tentar novamente</button></> : "Verificando sua sessão…"}
      </div></div>;
    }
    return <div className={styles.root}><FormCard key={session?.key ?? "guest"} initial={initial} guest={!session} onSend={create} /></div>;
  }

  return <div className={styles.root}>
    <section className={styles.hero}>
      <div><h1>{pages[tab]}</h1><p>{tab === "aprovacoes" ? "Chamados encaminhados à Dra. Luciana." : tab === "acessos" ? "Senha, códigos, ativações e alterações de perfil." : "Acompanhe o andamento dos chamados."}</p></div>
      <div className={styles.topActions}>
        {isStaff && <div className={styles.notificationWrap}>
          <button className={styles.bell} type="button" aria-label={unread.length ? `${unread.length} notificações não lidas` : "Notificações"}
            aria-expanded={showNotifications} onClick={() => {
              setShowNotifications(!showNotifications);
              setBrowserPermission("Notification" in window ? Notification.permission : "unavailable");
            }}><Icon name="bell" />{unread.length > 0 && <b>{unread.length}</b>}</button>
          {showNotifications && <section className={styles.notificationPopover} aria-label="Notificações">
            <h2>Notificações</h2>
            {browserPermission === "default" && <button type="button" className={styles.textButton} onClick={async () => {
              setBrowserPermission(await Notification.requestPermission());
            }}>Ativar alertas do navegador</button>}
            {browserPermission === "denied" && <p className={styles.hint}>Os alertas estão bloqueados nas permissões do navegador.</p>}
            {browserPermission === "granted" && <p className={styles.hint}>Alertas do navegador ativos.</p>}
            {!notifications.length && <p>Sem notificações por enquanto.</p>}
            {notifications.map((item) => <button type="button" className={styles.notificationItem} key={item.id} onClick={() => selectTicket(item.ticket_id)}>
              <span>{notificationLabels[item.kind].title}</span><span>{ticketReference(item.ticket_id)}{!item.read_at && <i aria-label="Não lida" />}</span>
            </button>)}
          </section>}
        </div>}
        {session && <button type="button" className={styles.primary} onClick={() => { setShowForm(true); setNotice(""); }}><Icon name="plus" /> Novo chamado</button>}
      </div>
    </section>
    {!initial.isSignedIn || session === null ? (
      <Empty icon="shield">
        <h2>{initial.isSignedIn ? "Acesso à fila indisponível" : "Entre para consultar os chamados"}</h2>
        <p>{initial.isSignedIn ? "Seu perfil precisa de permissão para consultar chamados." : "Acesse a Central com sua conta do CEO Club Hub."}</p>
        {!initial.isSignedIn && <a className={styles.primary} href={initial.loginHref}>Entrar no Hub</a>}
        <a className={styles.outline} href="/suporte/?novo=1">Abrir chamado</a>
      </Empty>
    ) : session === undefined ? (
      <div className={styles.hint} role="status">{sessionError ? <>{sessionError} <button type="button" className={styles.textButton} onClick={() => window.location.reload()}>Tentar novamente</button></> : "Verificando sua sessão…"}</div>
    ) : (
      <>
        {notice && <p className={styles.notice} role="status">{notice}</p>}
        <div className={styles.workspace}>
          <section className={styles.queue} aria-labelledby="queue-title">
            <div className={styles.queueHeader}>
              <h2 id="queue-title">{tab === "chamados" && !isStaff ? "Meus chamados" : "Fila"}</h2>
            </div>
            <div className={styles.filters}>
              <label className={styles.search}><Icon name="search" /><input type="search" aria-label="Buscar chamados" value={filters.busca}
                placeholder="Buscar por assunto, nome ou e-mail" onChange={(event) => setFilter("busca", event.target.value)} /></label>
              <div className={styles.filterGrid}>
                <SelectField label="Sistema" name="filtroSistema" value={filters.sistema} options={centralSystems} placeholder="Todos" onChange={(value) => setFilter("sistema", value)} alphabetical />
                <SelectField label="Unidade" name="filtroUnidade" value={filters.unidade} options={centralUnits} placeholder="Todas" onChange={(value) => setFilter("unidade", value)} alphabetical />
                <SelectField label="Tipo" name="filtroTipo" value={filters.categoria} options={tab === "acessos" ? accessCategories : centralCategories} placeholder="Todos" onChange={(value) => setFilter("categoria", value)} alphabetical />
                {tab !== "aprovacoes" && <SelectField label="Etapa" name="filtroEtapa" value={filters.etapa} options={centralStages} placeholder="Todas" onChange={(value) => setFilter("etapa", value)} />}
                {isStaff && <SelectField label={tab === "acessos" ? "Identidade" : "Prioridade"} name="filtroAdicional"
                  value={tab === "acessos" ? filters.identidade : filters.prioridade}
                  options={tab === "acessos" ? { verificada: "Verificada", pendente: "A confirmar" } : priorities}
                  placeholder="Todas" onChange={(value) => setFilter(tab === "acessos" ? "identidade" : "prioridade", value)} />}
              </div>
            </div>
            {listError && <div className={styles.listFeedback}><p className={styles.error} role="alert">{listError}</p><button className={styles.textButton} onClick={() => void refreshList()}>Tentar novamente</button></div>}
            {loading && !listError && <p className={styles.listFeedback} role="status">Carregando chamados…</p>}
            {!loading && !listError && !view?.tickets.length && <Empty><h3>Nenhum chamado encontrado</h3><p>{tab === "aprovacoes" ? "Os pedidos aguardando decisão aparecem aqui." : "Abra um chamado ou ajuste os filtros."}</p></Empty>}
            {!loading && !listError && Boolean(view?.tickets.length) && <ul className={styles.ticketList}>
              {view?.tickets.map((ticket) => <li key={ticket.id}>
                <button type="button" className={styles.ticket} aria-current={selected === ticket.id ? "true" : undefined} onClick={() => selectTicket(ticket.id)}>
                  <span className={styles.ticketLead}><span>{ticketReference(ticket.id)}</span>
                    <span className={styles.stage} data-stage={ticket.etapa}>{centralStages[ticket.etapa]}</span></span>
                  <strong>{ticket.assunto || "Chamado sem assunto"}</strong>
                  <span className={styles.ticketMeta}><span>{[centralSystems[ticket.sistema], ticket.hub_company_name, ticketUnitLabel(ticket)].filter(Boolean).join(" · ")}</span>
                    {ticket.updated_at && <time dateTime={ticket.updated_at}>{timeFormat.format(new Date(ticket.updated_at))}</time>}</span>
                </button>
              </li>)}
            </ul>}
            {!loading && (page > 1 || view?.nextPage) && <div className={styles.pagination}>
              <button className={styles.outline} disabled={page === 1} onClick={() => { setLoading(true); setPage(page - 1); }}>Anterior</button>
              <span>Página {page}</span>
              <button className={styles.outline} disabled={!view?.nextPage} onClick={() => { setLoading(true); setPage(page + 1); }}>Próxima</button>
            </div>}
          </section>
          <div className={styles.detail} ref={detailPanel}>
            {showForm ? <FormCard key={session.key} initial={initial} guest={false} onSend={create} onClose={() => setShowForm(false)} /> :
              selected ? (detailError ? <Empty><h2>Chamado indisponível</h2><p role="alert">{detailError}</p></Empty> :
                current && view ? <TicketDetail key={session.key + selected} canDecideForwarded={current.canDecideForwarded} canCancel={current.canCancel} ticket={current.ticket} events={current.events} messages={current.messages} role={view.role}
                  approverConfigured={view.approverConfigured} onAction={ticketAction} onOpenProof={openProof} /> :
                  <Empty><p role="status">Carregando chamado…</p></Empty>) :
              <Empty><h2>Selecione um chamado</h2><p>Veja os detalhes, a etapa atual e o histórico.</p></Empty>}
          </div>
        </div>
      </>
    )}
  </div>;
}
