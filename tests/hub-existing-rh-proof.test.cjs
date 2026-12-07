const assert = require("node:assert/strict");
const { test } = require("node:test");
const hub = require("../api/hub");

test("Hub verifies the existing native RH login and exact units before stamping the access request", async t => {
  const env = { HUB_ORIGIN: "https://hub.example", HUB_SUPABASE_URL: "https://db.example", HUB_SUPABASE_SERVICE_ROLE_KEY: "fixture-service-key" };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const username = "conta.rh@ceoclubhub";
  const subject = "94b2dafb-e5c8-4040-8c57-67739cfad555";
  const companyId = "953a355b-4ebd-40cd-b344-efcc5c8e8461";
  const branchId = "f310ff4f-bde3-4eca-a14c-edc135aa34d7";
  const connectorToken = "b".repeat(43);
  const persisted = [];
  let nativeProof = { subject, units: ["sorocaba", "salto"] };
  let verifyCalls = 0;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const path = new URL(input);
    const body = JSON.parse(options.body);
    if (path.pathname.endsWith("/hub_legacy_directory_config")) {
      assert.equal(body.p_app, "re-human");
      return Response.json({ token: connectorToken, apiKey: "sb_publishable_fixture" });
    }
    if (path.pathname.endsWith("/hub_verify_rh_identity")) {
      assert.equal(path.hostname, "hjypnipgjrghniiuooln.supabase.co");
      assert.deepEqual(body, { p_subject: subject, p_hub_username: username, p_token: connectorToken });
      assert.equal(options.headers.apikey, "sb_publishable_fixture");
      verifyCalls++;
      return Response.json(nativeProof);
    }
    assert(path.pathname.endsWith("/hub_auth_operation"));
    persisted.push(body);
    return Response.json({ user: {} });
  });

  const body = { username, displayName: "Pessoa de teste", sector: "RH", companyId, branchIds: [branchId],
    ticketId: "CC-AB123456", identityConfirmed: true, verifiedNativeRh: { username, subject, units: ["outra"] },
    grants: [{ app: "re-human", role: "rh", subject, units: ["salto", "sorocaba"] }] };
  async function save(input) {
    const request = { method: "POST", url: "/api/hub?action=create", body: input, headers: {
      host: "hub.example", origin: env.HUB_ORIGIN, "content-type": "application/json", cookie: "__Host-hub=" + "A".repeat(43),
    } };
    const res = { code: 200, setHeader() {}, status(code) { this.code = code; return this; }, json() { return this; } };
    await hub(request, res);
    assert.equal(res.code, 200);
    return persisted.at(-1).input.verifiedNativeRh;
  }
  assert.deepEqual(await save(body), { username, subject, units: ["salto", "sorocaba"] });
  nativeProof = { subject, units: ["salto"] };
  assert.equal(await save(body), undefined);
  nativeProof = null;
  assert.equal(await save(body), undefined);
  assert.equal(await save({ ...body, grants: [{ app: "re-human", role: "rh", units: ["salto", "sorocaba"], provision: { kind: "new" } }] }), undefined);
  assert.equal(verifyCalls, 3);
});
