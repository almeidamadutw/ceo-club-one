const test = require("node:test");
const assert = require("node:assert/strict");
const centralSupport = require("../api/central-support");
const { digest } = require("../lib/hub-auth");

function response() {
  return {
    code: 200,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
    end(body) { this.body = JSON.parse(body.toString()); return this; },
  };
}

test("Central keeps the Hub credential and account binding inside its origin", async t => {
  const origin = "https://hub.example";
  const account = "9b72a90a-1d2a-4117-a6be-08108478f0c2";
  const browserToken = "a".repeat(43);
  const conditions = { HUB_ORIGIN: origin, HUB_SUPABASE_URL: "https://database.example", HUB_SUPABASE_SERVICE_ROLE_KEY: "test-key" };
  const previous = Object.fromEntries(Object.keys(conditions).map(key => [key, process.env[key]]));
  Object.assign(process.env, conditions);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const upstreamCalls = [];
  let issued = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.pathname.endsWith("/hub_issue_central_ticket_entry")) {
      assert.equal(JSON.parse(options.body).p_session_hash, digest(browserToken));
      issued++;
      return Response.json({});
    }
    if (url.pathname.endsWith("/hub_exchange_central_ticket_entry")) {
      return Response.json({ userId: account, role: "support" });
    }
    assert.equal(url.href, "https://www.ceoclubmentoria.app.br/api/central-suporte?mode=role");
    assert.match(options.headers.Cookie, /^__Host-central-hub=[\w-]{43}$/);
    assert.equal(options.headers["X-Central-Subject"], account);
    assert.equal(options.headers.Authorization, undefined);
    upstreamCalls.push(options);
    return Response.json({ ok: true, role: "support" });
  });

  const headers = { host: "hub.example", cookie: `__Host-hub=${browserToken}`, authorization: "Bearer external", "x-central-subject": "external" };
  const req = { method: "GET", url: "/api/central-support?mode=role", headers };
  const first = response();
  await centralSupport(req, first);
  assert.equal(first.code, 200);
  const ticketCookie = first.headers["Set-Cookie"];
  assert.match(ticketCookie, /^__Host-hub-ticket=.*HttpOnly; Secure; SameSite=Strict/);
  assert.equal(issued, 1);

  const subsequent = { ...req, headers: { ...headers, cookie: headers.cookie + "; " + ticketCookie.split(";", 1)[0] } };
  const second = response();
  await centralSupport(subsequent, second);
  assert.equal(second.body.role, "support");
  assert.equal(issued, 1);

  const crossOrigin = response();
  await centralSupport({ ...subsequent, method: "POST", headers: { ...subsequent.headers, origin: "https://elsewhere.example" } }, crossOrigin);
  assert.equal(crossOrigin.code, 403);
  const signedOut = response();
  await centralSupport({ ...req, headers: { host: "hub.example", cookie: ticketCookie.split(";", 1)[0] } }, signedOut);
  assert.equal(signedOut.code, 401);
  assert.equal(upstreamCalls.length, 2);
});
