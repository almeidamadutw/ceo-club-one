"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { runInNewContext } = require("node:vm");
const { buildSync } = require("esbuild");

// Execute the same entry point and API client as the workspace. The support
// bundle is generated separately and is never loaded on a panel entry.
const script = buildSync({
  entryPoints: [require.resolve("../dist/assets/espaco.js")],
  bundle: true, write: false, format: "iife", external: ["./central-support.js"],
}).outputFiles[0].text;
const origin = "https://app.example.test";
const start = origin + "/start?embed=1";
const callback = origin + "/callback?embed=1";
const workspace = "/espaco/?app=nezva";

function node(tag) {
  return {
    tag, children: [], dataset: {}, hidden: false, isConnected: true,
    contentWindow: tag === "iframe" ? {} : undefined,
    classList: { add() {}, toggle() {} },
    setAttribute() {}, addEventListener() {}, after() {},
    append(...children) { this.children.push(...children); },
    prepend(...children) { this.children.unshift(...children); },
    remove() { this.isConnected = false; },
  };
}

async function openPanel(t, status = 200, authorizationDelay = 5_000) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const elements = new Map();
  const document = {
    createElement: node, head: node("head"),
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, node(selector));
      return elements.get(selector);
    },
  };
  const grant = { app: "nezva", role: "operator", ready: true, embedded: true, origin, embedStartUrl: start };
  const requests = [];
  let receive;
  const window = {
    addEventListener(type, fn) { if (type === "message") receive = fn; },
    removeEventListener(type, fn) { if (type === "message" && receive === fn) receive = null; },
  };
  async function fetch(path, options) {
    if (path === "/api/hub?action=workspace-session") {
      return Response.json({ user: { displayName: "Teste", grants: [grant] } });
    }
    if (path === "/api/hub?action=metrics") {
      assert.deepEqual(JSON.parse(options.body), { month: null });
      return Response.json({ access: "self" });
    }
    requests.push({ path, body: JSON.parse(options.body) });
    return new Promise(resolve => setTimeout(() => {
      resolve(Response.json(status === 200 ? { callback } : { error: "Sessão encerrada" }, { status }));
    }, authorizationDelay));
  }
  runInNewContext(script, {
    URL, URLSearchParams, Date, setTimeout, clearTimeout, window, document, fetch,
    location: new URL(workspace, "https://hub.example.test"),
  });
  await new Promise(resolve => setImmediate(resolve));
  const panel = document.querySelector("#panel");
  assert.ok(document.querySelector("#rail-apps").children.some(n=>n.href==="/espaco/?app=metricas"));
  const frame = panel.children.find(n => n.tag === "iframe");
  const entry = panel.children.find(n => n.tag === "section");
  const retry = entry.children.find(n => n.tag === "a" && n.href === workspace);
  assert.equal(frame?.src, start);
  assert.equal(frame.hidden, true);
  assert.equal(retry?.hidden, true);
  function send(type, overrides = {}) {
    return receive?.({
      source: frame.contentWindow, origin, ...overrides,
      data: { type: "ceo-club-hub:" + type, challenge: "a".repeat(43), state: "b".repeat(43) },
    });
  }
  function assertClosed(href) {
    assert.equal(frame.isConnected, false);
    assert.equal(entry.hidden, false);
    assert.ok(entry.children.some(child => child.isConnected && !child.hidden && child.href === href), href);
    assert.equal(retry.hidden, href !== workspace);
  }
  return { frame, entry, retry, requests, send, assertClosed };
}

test("o Hub mantém a abertura lenta e aceita a confirmação do painel aos 32 segundos", async t => {
  const { frame, entry, retry, send, requests } = await openPanel(t);
  t.mock.timers.tick(8_000);
  const pending = send("authorize");
  assert.equal(requests[0].path, "/api/hub?action=authorize-embed");
  assert.equal(requests[0].body.app, "nezva");
  await send("ready");
  assert.equal(frame.hidden, true);
  t.mock.timers.tick(5_000);
  await pending;
  assert.equal(frame.src, callback);
  t.mock.timers.tick(11_999);
  assert.equal(retry.hidden, true);
  t.mock.timers.tick(2);
  assert.equal(entry.hidden, false);
  assert.equal(retry.hidden, false);
  t.mock.timers.tick(6_999);
  assert.equal(frame.isConnected, true);
  assert.equal(frame.hidden, true);
  assert.equal(retry.hidden, false);
  await send("ready");
  assert.equal(frame.hidden, false);
  assert.equal(retry.hidden, true);
  await send("ready");
  t.mock.timers.tick(120_000);
  assert.equal(frame.isConnected, true);
  assert.equal(frame.hidden, false);
  assert.equal(entry.hidden, true);
  assert.equal(retry.hidden, true);
  assert.equal(requests.length, 1);
});

test("o Hub exige a janela e a origem do painel e aguarda o callback antes de revelar o conteúdo", async t => {
  const { send, requests, frame } = await openPanel(t);
  const outsiders = [{ origin: "https://elsewhere.example.test" }, { source: {} }];
  for (const other of outsiders) await send("authorize", other);
  assert.equal(requests.length, 0);
  await send("ready");
  assert.equal(frame.hidden, true);
  const pending = send("authorize");
  t.mock.timers.tick(5_000);
  await pending;
  assert.equal(frame.src, callback);
  for (const other of outsiders) {
    await send("ready", other);
    await send("unavailable", other);
    assert.equal(frame.isConnected, true);
    assert.equal(frame.hidden, true);
  }
  await send("ready");
  assert.equal(frame.hidden, false);
});

test("um painel silencioso termina com opção de tentar novamente", async t => {
  const { send, assertClosed } = await openPanel(t);
  t.mock.timers.tick(90_000);
  await send("ready");
  assertClosed(workspace);
});

test("um 401 substitui a opção de tentar novamente pelo login com retorno ao NEZVA", async t => {
  const { send, retry, assertClosed } = await openPanel(t, 401, 15_000);
  const pending = send("authorize");
  t.mock.timers.tick(13_000);
  assert.equal(retry.hidden, false);
  t.mock.timers.tick(2_000);
  await pending;
  assertClosed("/acesso/?" + new URLSearchParams({ next: workspace }));
  t.mock.timers.tick(90_000);
  assert.equal(retry.hidden, true);
});

test("indisponibilidade explícita após o callback encerra a espera imediatamente", async t => {
  const { send, assertClosed } = await openPanel(t);
  const pending = send("authorize");
  t.mock.timers.tick(5_000);
  await pending;
  await send("unavailable");
  assertClosed(workspace);
});
