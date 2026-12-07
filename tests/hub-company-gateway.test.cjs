const assert = require("node:assert/strict");
const { test } = require("node:test");
const hub = require("../api/hub");
const centralSupport = require("../api/central-support");
const { digest } = require("../lib/hub-auth");
const { accountCompany } = require("../lib/hub-companies");

const company = "dbc8554a-72ce-411d-96a4-89e4587cbb5a";
const branch = "06956fb8-9e99-46f1-a8d2-5da040089bd9";
const ticket = "466e4a9e-e3c2-4efd-83d7-4cd1bf63460f";
const token = "A".repeat(43);
const origin = "https://hub.example";

function result() {
  return { code: 200, setHeader() {}, status(code) { this.code = code; return this; },
    json(value) { this.body = value; return this; } };
}

test("Company labels are safe for intake and a scoped request leaves the unit to the database", async t => {
  const env = { HUB_ORIGIN: origin, HUB_SUPABASE_URL: "https://database.example", HUB_SUPABASE_SERVICE_ROLE_KEY: "test-key",
    CENTRAL_SUPPORT_WHATSAPP_CRON_SECRET: "", VERCEL: "1" };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const action = url.pathname.split("/").at(-1);
    const body = JSON.parse(options.body);
    calls.push(action);
    if (action === "hub_company_directory") {
      assert.equal(body.p_company_id, company);
      assert.equal(body.p_session_hash, null);
      return Response.json([{ id: company, name: "Empresa de teste", owners: [{ name: "Privado" }],
        units: [{ id: branch, name: "Unidade de teste", legacyUnit: null, manager: { email: "privado@example.com" } }] }]);
    }
    if (action === "hub_create_company_ticket") {
      assert.equal(body.p_actor_id, null);
      assert.equal(body.p_company_id, company);
      assert.equal(body.p_branch_id, branch);
      assert.equal(body.p_login_alvo, "integrante@ceoclubhub");
      assert.equal(Object.hasOwn(body, "p_unidade"), false);
      return Response.json(ticket);
    }
    assert.equal(action, "hub_company_admin");
    assert.equal(body.p_session_hash, digest(token));
    assert.equal(body.p_action, "list");
    return Response.json([]);
  });

  const headers = { host: "hub.example", origin, "content-type": "application/json", "x-vercel-forwarded-for": "192.0.2.10" };
  const directory = result();
  await centralSupport({ method: "GET", url: "/api/central-support?mode=company-directory&companyId=" + company, headers }, directory);
  assert.deepEqual(directory.body, { ok: true, companies: [{ id: company, name: "Empresa de teste",
    units: [{ id: branch, name: "Unidade de teste", legacyUnit: null }] }] });

  const req = { method: "POST", url: "/api/central-support?guest=1", headers, body: { action: "create",
    sistema: "cc-one", unidade: "salto", companyId: company, branchId: branch,
    categoria: "acesso", assunto: "Acesso inicial", mensagem: "Criar o acesso de teste", nome: "Pessoa de teste",
    email: "teste@example.com", hub_login_alvo: "integrante@ceoclubhub", idempotency: ticket } };
  const created = result();
  await centralSupport(req, created);
  assert.deepEqual(created.body, { ok: true, id: ticket });

  const wrongSystem = result();
  await centralSupport({ ...req, body: { ...req.body, sistema: "avera" } }, wrongSystem);
  assert.equal(wrongSystem.code, 400);
  const missingScope = result();
  const { branchId: _branchId, ...incomplete } = req.body;
  await centralSupport({ ...req, url: "/api/central-support", body: incomplete }, missingScope);
  assert.equal(missingScope.code, 400);
  assert.match(missingScope.body.error, /abrangência/);

  const management = { method: "GET", url: "/api/hub?action=companies", headers };
  const guest = result();
  await hub(management, guest);
  assert.equal(guest.code, 401);
  const staff = result();
  await hub({ ...management, headers: { ...headers, cookie: "__Host-hub=" + token } }, staff);
  assert.deepEqual(staff.body, { companies: [] });
  assert.deepEqual(calls, ["hub_company_directory", "hub_create_company_ticket", "hub_company_admin"]);
});

test("Company assignments pass only registered ID references and keep the legacy request shape", () => {
  assert.deepEqual(accountCompany({}), {});
  assert.deepEqual(accountCompany({ companyId: company.toUpperCase(), branchIds: [branch, branch.toUpperCase()] }),
    { companyId: company, branchIds: [branch] });
  assert.throws(() => accountCompany({ companyId: company, branchIds: [] }), { status: 400 });
  assert.throws(() => accountCompany({ companyId: company, branchIds: ["salto"] }), { status: 400 });
});
