type Fields = Record<string, unknown>;

const centralOrigin = "https://lfufcgsfblslppduiwed.supabase.co";
const requestLimit = 64 * 1024;
const responseLimit = 2 * 1024 * 1024;
const ticketFields = [
  "p_actor_id", "p_sistema", "p_unidade", "p_categoria", "p_assunto", "p_mensagem",
  "p_nome", "p_email", "p_rate_bucket", "p_idempotencia", "p_login_alvo",
];
const finishFields = ["p_id", "p_actor_id", "p_status"];
const rpcParameters: ReadonlyMap<string, readonly string[]> = new Map([
  ["central_suporte_create", ticketFields],
  ["central_support_admin_finish", finishFields],
  ["hub_access_audit", ["p_session_hash", "p_review_id"]],
  ["hub_auth_operation", ["operation", "input"]],
  ["hub_central_ticket_role", ["p_session_hash"]],
  ["hub_claim_lyvra_legacy_account", ["p_id", "p_ticket_id", "p_actor_id", "p_action", "p_username", "p_units"]],
  ["hub_create_access_ticket", ticketFields],
  ["hub_company_admin", ["p_session_hash", "p_action", "p_input"]],
  ["hub_company_directory", ["p_session_hash", "p_company_id"]],
  ["hub_create_company_ticket", [
    ...ticketFields.filter(field => field !== "p_unidade"), "p_company_id", "p_branch_id",
  ]],
  ["hub_exchange_central_ticket_entry", ["p_code_hash", "p_local_hash"]],
  ["hub_exchange_mentoria_requester_entry", ["p_code_hash", "p_state_hash", "p_token_hash"]],
  ["hub_find_central_legacy_profiles", ["p_session_hash", "p_app", "p_unit", "p_search"]],
  ["hub_integration_config", ["p_session_hash", "p_system"]],
  ["hub_issue_biblioteca_request", ["p_session_hash", "p_token_hash", "p_resource", "p_verb"]],
  ["hub_issue_mentoria_biblioteca_request", ["p_session_hash", "p_token_hash", "p_resource", "p_verb"]],
  ["hub_issue_central_ticket_entry", ["p_session_hash", "p_code_hash"]],
  ["hub_legacy_directory_config", ["p_session_hash", "p_app"]],
  ["hub_metrics_context", ["p_session_hash", "p_native_hash", "p_month"]],
  ["hub_mentoria_support", ["p_session_hash", "p_action", "p_input"]],
  ["hub_mentoria_legacy_support", ["p_token_hash", "p_action", "p_input"]],
  ["hub_nezva_dentist_target", []],
  ["hub_resolve_mentoria_requester_session", ["p_token_hash"]],
  ["hub_revoke_mentoria_requester_session", ["p_token_hash"]],
  ["hub_sterya_support_claim", ["p_id", "p_ticket_id", "p_actor_id", "p_unit", "p_action", "p_resource"]],
]);
const authOperations = new Set([
  "rate", "credentials", "login", "logout", "session", "set-password", "authorize", "exchange",
  "introspect", "users", "create", "update-access", "issue-code",
]);
const ticketCreation = new Set(["central_suporte_create", "hub_create_access_ticket", "hub_create_company_ticket"]);
const hashPattern = /^[a-f0-9]{64}$/;
const rejected = {
  code: "BRIDGE_UNAVAILABLE",
  message: "Não foi possível concluir a operação no banco do Hub.",
};
const responseHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

class BodyLimitError extends Error {}

function object(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: responseHeaders });
}

async function parseJson(body: ReadableStream<Uint8Array> | null, limit: number): Promise<unknown> {
  if (!body) return null;
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > limit) throw new BodyLimitError();
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text);
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function allowedInput(payload: unknown): { functionName: string; args: Fields } | undefined {
  if (!object(payload) || Object.keys(payload).length !== 2 ||
    !Object.hasOwn(payload, "functionName") || !Object.hasOwn(payload, "args")) return;
  const { functionName, args } = payload;
  if (typeof functionName !== "string" || !object(args)) return;
  const expected = rpcParameters.get(functionName);
  if (!expected || expected.length !== Object.keys(args).length || !expected.every(key => Object.hasOwn(args, key))) return;
  if (functionName === "hub_access_audit" &&
    (typeof args.p_session_hash !== "string" || !hashPattern.test(args.p_session_hash) ||
     (args.p_review_id !== null && (typeof args.p_review_id !== "string" ||
       !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(args.p_review_id))))) return;
  if (functionName === "hub_auth_operation" &&
    (typeof args.operation !== "string" || !authOperations.has(args.operation) || !object(args.input))) return;
  if (ticketCreation.has(functionName) &&
    (args.p_actor_id !== null || typeof args.p_rate_bucket !== "string" || !hashPattern.test(args.p_rate_bucket))) return;
  return { functionName, args };
}

function databaseError(payload: unknown) {
  if (object(payload) && typeof payload.code === "string") {
    const code = payload.code;
    if (/^PT(?:400|401|403|404|409|429)$/.test(code)) {
      const message = typeof payload.message === "string" && payload.message.length <= 500
        ? payload.message : rejected.message;
      return reply({ code, message }, Number(code.slice(2)));
    }
    if (code === "23505") return reply({ code, message: "Esse registro já está em uso." }, 409);
  }
  return reply(rejected, 503);
}

export function createRpcGateway({
  verify,
  serviceKey,
  send = fetch,
}: {
  verify: (token: string) => Promise<boolean>;
  serviceKey?: string;
  send?: typeof fetch;
}) {
  let bucketKey: Promise<CryptoKey> | undefined;
  const encoder = new TextEncoder();

  async function protectGuestBucket(bucket: string) {
    bucketKey ??= crypto.subtle.importKey(
      "raw", encoder.encode(serviceKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
    );
    const result = await crypto.subtle.sign("HMAC", await bucketKey, encoder.encode("ceo-hub-guest-rate:" + bucket));
    return Array.from(new Uint8Array(result), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  return async (request: Request) => {
    if (request.method !== "POST") return reply({ message: "Método incorreto." }, 405);
    const bearer = /^Bearer ([^\s,]+)$/i.exec(request.headers.get("Authorization") ?? "");
    if (!bearer || bearer[1].length > 8192 || !await verify(bearer[1])) {
      return reply({ message: "Serviço não autenticado." }, 401);
    }
    const mediaType = request.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
    if (mediaType !== "application/json") return reply({ message: "Envie dados JSON." }, 415);
    if (Number(request.headers.get("Content-Length")) > requestLimit) {
      return reply({ message: "Dados acima do limite permitido." }, 413);
    }

    let payload: unknown;
    try {
      payload = await parseJson(request.body, requestLimit);
    } catch (error) {
      if (error instanceof BodyLimitError) return reply({ message: "Dados acima do limite permitido." }, 413);
      return reply({ message: "Dados inválidos." }, 400);
    }
    const input = allowedInput(payload);
    if (!input) return reply({ message: "Operação inválida." }, 400);
    if (!serviceKey) return reply(rejected, 503);

    try {
      const { functionName, args } = input;
      if (ticketCreation.has(functionName)) {
        args.p_rate_bucket = await protectGuestBucket(args.p_rate_bucket as string);
      }
      const response = await send(new URL("/rest/v1/rpc/" + functionName, centralOrigin), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          apikey: serviceKey,
          ...(serviceKey.startsWith("sb_secret_") ? {} : { Authorization: "Bearer " + serviceKey }),
        },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify(args),
      });
      if (response.status === 204) return reply(null);
      const result = await parseJson(response.body, responseLimit);
      return response.ok ? reply(result) : databaseError(result);
    } catch {
      return reply(rejected, 503);
    }
  };
}
