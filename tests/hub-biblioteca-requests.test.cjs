"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { PGlite } = require("@electric-sql/pglite");

test("Biblioteca credentials bind a single request to the active support identity, resource and method", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema hub_private;
    create table hub_private.sessions(token_hash text primary key, actor uuid, support boolean);
    create table hub_private.grants(account_id uuid, subject uuid, app text, role text, units text[]);
    create function hub_private.current_account(p_session text) returns uuid language plpgsql as $$
    declare account uuid;
    begin
      select actor into account from hub_private.sessions where token_hash=p_session;
      if account is null then raise exception using errcode='PT401', message='Sessão expirada.'; end if;
      return account;
    end;
    $$;
    create function hub_private.profile(p_account uuid) returns jsonb language sql as
      $$select jsonb_build_object('isSupport',support) from hub_private.sessions where actor=p_account$$;
  `);
  const sql = readFileSync(require.resolve("../supabase/migrations/20261204183700_hub_biblioteca_requests.sql"), "utf8");
  await db.exec(sql);
  await db.exec(sql);
  const account = randomUUID(), subject = randomUUID(), ordinary = randomUUID();
  await db.query("insert into hub_private.sessions values ('central',$1,true),('ordinary',$2,false)", [account,ordinary]);
  await db.query("insert into hub_private.grants values ($1,$2,'central','support',array['mentoria'])", [account, subject]);
  const call = (name, args) => db.transaction(async tx => {
    await tx.exec("set local role service_role");
    return (await tx.query("select public.hub_" + name + "_biblioteca_request(" +
      args.map((_, i) => "$" + (i + 1)).join(",") + ") as value", args)).rows[0].value;
  });
  const issue = (...args) => call("issue",args);
  const consume = (...args) => call("consume",args);
  const token = "a".repeat(64);
  await assert.rejects(issue("ordinary",token,"files","GET"),{code:"PT403"});
  await assert.rejects(issue("central",token,"folders","GET"),{code:"PT400"});
  assert.equal(await issue("central",token,"files","PATCH"),true);
  await assert.rejects(consume(token,"folders","PATCH"),{code:"PT401"});
  await assert.rejects(consume(token,"files","DELETE"),{code:"PT401"});
  assert.equal(await consume(token,"files","PATCH"),subject);
  await assert.rejects(consume(token,"files","PATCH"),{code:"PT401"});
  await issue("central",token,"folders","DELETE");
  await db.query("update hub_private.sessions set support=false where actor=$1",[account]);
  await assert.rejects(consume(token,"folders","DELETE"),{code:"PT403"});
  await db.query("delete from hub_private.sessions where actor=$1",[account]);
  await assert.rejects(consume(token,"folders","DELETE"),{code:"PT401"});
  assert.equal((await db.query("select has_function_privilege('authenticated','public.hub_consume_biblioteca_request(text,text,text)','execute') as allowed")).rows[0].allowed,false);
});
