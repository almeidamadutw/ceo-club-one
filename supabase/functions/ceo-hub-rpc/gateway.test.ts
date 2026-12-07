import assert from "node:assert/strict";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "npm:jose@6.1.3";
import { createRpcGateway } from "./gateway.ts";
import { createVercelVerifier } from "./oidc.ts";

const teamIssuer = "https://oidc.vercel.com/cczone";
const globalIssuer = "https://oidc.vercel.com";
const audience = "https://vercel.com/cczone";
const subject = "owner:cczone:project:cc-one-hub:environment:production";
const now = Math.floor(Date.now() / 1000);
const claims = {
  iss: teamIssuer, aud: audience, sub: subject, iat: now, nbf: now - 15, exp: now + 300,
  owner: "cczone", owner_id: "team_VmkAxaV7wnh3QQRCAv0lmQ8m",
  project: "cc-one-hub", project_id: "prj_MockFixtureProject", environment: "production",
};

async function signer(kid: string) {
  const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
  const jwks = createLocalJWKSet({ keys: [{ ...await exportJWK(publicKey), kid, alg: "RS256" }] });
  const sign = (payload: Record<string, unknown> = {}) =>
    new SignJWT({ ...claims, ...payload }).setProtectedHeader({ alg: "RS256", typ: "JWT", kid }).sign(privateKey);
  return { jwks, sign };
}

Deno.test("verifies signatures against pinned key sets and rejects other claims and environments", async () => {
  const team = await signer("team-fixture");
  const global = await signer("global-fixture");
  const verify = createVercelVerifier(new Map([[teamIssuer, team.jwks], [globalIssuer, global.jwks]]));
  assert.equal(await verify(await team.sign()), true);
  assert.equal(await verify(await global.sign({ iss: globalIssuer })), true);
  assert.equal(await verify(await team.sign({ iss: globalIssuer })), false);
  assert.equal(await verify(await global.sign()), false);
  for (const fields of [
    { iss: "https://oidc.vercel.com.example.test/cczone" }, { iss: globalIssuer + "/elsewhere" },
    { aud: "https://vercel.com/another-team" }, { aud: [audience, "other"] },
    { sub: subject.replace("production", "preview") }, { environment: "preview" }, { environment: "development" },
    { owner: "elsewhere" }, { project: "legacy-app" }, { owner_id: "team_wrong" }, { project_id: "wrong" },
    { nbf: now + 200 }, { exp: now - 200 }, { iat: now - 7200 - 120 }, { nbf: undefined },
  ]) assert.equal(await verify(await team.sign(fields)), false, JSON.stringify(fields));
  assert.equal(await verify("not-a-jwt"), false);
  assert.equal(await verify("a".repeat(8200) + ".b.c"), false);
  const signed = await team.sign();
  const [header, payload, signature] = signed.split(".");
  const changed = (signature[0] === "a" ? "b" : "a") + signature.slice(1);
  assert.equal(await verify([header, payload, changed].join(".")), false);
});

const rpcUrl = "https://lfufcgsfblslppduiwed.supabase.co/functions/v1/ceo-hub-rpc";
const serviceKey = "mock-service-role";
const sessionRequest = { functionName: "hub_auth_operation", args: { operation: "session", input: { tokenHash: "mock" } } };

function request(body: unknown, headers: Record<string, string> = {}, method = "POST") {
  return new Request(rpcUrl, {
    method,
    headers: { "content-type": "application/json", Authorization: "Bearer trusted-fixture", ...headers },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  });
}

function mockDatabase(result: () => Response | null) {
  const calls: { url: string; request: RequestInit }[] = [];
  const send: typeof fetch = (url, request = {}) => {
    calls.push({ url: String(url), request });
    const reply = result();
    return reply ? Promise.resolve(reply) : Promise.reject(new Error("mock unavailable"));
  };
  const gateway = createRpcGateway({ serviceKey, send, verify: token => Promise.resolve(token === "trusted-fixture") });
  return { gateway, calls };
}

Deno.test("restricts method, bearer, payload, RPC name, argument names and operation", async () => {
  const { gateway, calls } = mockDatabase(() => Response.json({ id: "granted" }));
  assert.equal((await gateway(request(sessionRequest, {}, "GET"))).status, 405);
  assert.equal((await gateway(request(sessionRequest, { Authorization: "" }))).status, 401);
  assert.equal((await gateway(request(sessionRequest, { Authorization: "Bearer wrong" }))).status, 401);
  assert.equal((await gateway(request(sessionRequest, { Authorization: "Bearer trusted-fixture, Bearer another" }))).status, 401);
  assert.equal((await gateway(request(sessionRequest, { "Content-Type": "text/plain" }))).status, 415);
  assert.equal((await gateway(request("x".repeat(65537)))).status, 413);
  for (const value of [
    [], { functionName: "central_support_admin_claim", args: {} },
    { functionName: "hub_auth_operation", args: { operation: "arbitrary", input: {} } },
    { functionName: "hub_integration_config", args: { p_session_hash: "abc", p_system: "lyvra", extra: true } },
    { functionName: "hub_auth_operation", args: { operation: "login" } },
    { functionName: "__proto__", args: {} },
    { ...sessionRequest, extra: true },
  ]) assert.equal((await gateway(request(value))).status, 400, JSON.stringify(value));
  assert.equal(calls.length, 0);
  const response = await gateway(request(sessionRequest));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await response.json(), { id: "granted" });
  assert.equal(calls[0].url, "https://lfufcgsfblslppduiwed.supabase.co/rest/v1/rpc/hub_auth_operation");
  assert.deepEqual(JSON.parse(String(calls[0].request.body)), sessionRequest.args);
  assert.equal(calls[0].request.redirect, "error");
  assert.equal(new Headers(calls[0].request.headers).get("Authorization"), "Bearer " + serviceKey);
});

Deno.test("passes deliberate database statuses and discards internal details", async () => {
  let code = "PT409";
  let status = 400;
  const { gateway } = mockDatabase(() => Response.json({ code, message: "Mensagem", details: "internal", hint: "internal" }, { status }));
  const cases = new Map([["PT400", 400], ["PT401", 401], ["PT403", 403], ["PT404", 404], ["PT409", 409],
    ["PT429", 429], ["23505", 409], ["42501", 503], ["PT500", 503]]);
  for (const [backendCode, expected] of cases) {
    code = backendCode;
    const result = await gateway(request(sessionRequest));
    assert.equal(result.status, expected);
    const payload = await result.json();
    assert.equal(Object.hasOwn(payload, "details"), false);
    assert.equal(Object.hasOwn(payload, "hint"), false);
    assert.equal(payload.code, expected === 503 ? "BRIDGE_UNAVAILABLE" : backendCode);
  }
  status = 500;
  assert.equal((await gateway(request(sessionRequest))).status, 503);
  const unavailable = mockDatabase(() => null);
  assert.equal((await unavailable.gateway(request(sessionRequest))).status, 503);
});

Deno.test("guest ticket calls are restricted to null actors and pseudonymize the rate bucket", async () => {
  const { gateway, calls } = mockDatabase(() => Response.json("ticket"));
  const sourceBucket = "1".repeat(64);
  const args = {
    p_actor_id: null, p_sistema: "mentoria", p_unidade: "mentoria", p_categoria: "problema_tecnico",
    p_assunto: "Teste", p_mensagem: "Conferir envio", p_nome: "Pessoa", p_email: "teste@example.test",
    p_rate_bucket: sourceBucket, p_idempotencia: "test", p_login_alvo: null,
  };
  for (const functionName of ["central_suporte_create", "hub_create_access_ticket"]) {
    assert.equal((await gateway(request({ functionName, args }))).status, 200);
  }
  const { p_unidade: _legacyUnit, ...shared } = args;
  const scoped = { ...shared, p_company_id: "company", p_branch_id: "branch" };
  assert.equal((await gateway(request({ functionName: "hub_create_company_ticket", args: scoped }))).status, 200);
  assert.equal((await gateway(request({ functionName: "hub_create_company_ticket", args: { ...scoped, p_actor_id: "fake" } }))).status, 400);
  assert.equal((await gateway(request({ functionName: "hub_create_company_ticket", args: { ...scoped, p_unidade: "salto" } }))).status, 400);
  assert.equal((await gateway(request({ functionName: "central_suporte_create", args: { ...args, p_actor_id: "fake" } }))).status, 400);
  assert.equal((await gateway(request({ functionName: "central_suporte_create", args: { ...args, p_rate_bucket: "raw" } }))).status, 400);
  assert.equal(calls.length, 3);
  const pseudonym = JSON.parse(String(calls[0].request.body)).p_rate_bucket;
  assert.match(pseudonym, /^[a-f0-9]{64}$/);
  assert.notEqual(pseudonym, sourceBucket);
  assert.equal(JSON.parse(String(calls[1].request.body)).p_rate_bucket, pseudonym);
  assert.equal(JSON.parse(String(calls[2].request.body)).p_rate_bucket, pseudonym);
});
