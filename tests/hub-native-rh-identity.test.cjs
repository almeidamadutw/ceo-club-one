"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { PGlite } = require("@electric-sql/pglite");

test("RE-HUMAN only attests the current RH units of the confirmed matching native login", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema app_private; create schema hub_legacy_directory;
    create table hub_legacy_directory.credentials(app text primary key, token_hash text not null);
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz,
      is_sso_user boolean not null default false, is_anonymous boolean not null default false,
      deleted_at timestamptz, banned_until timestamptz);
    create table public.profiles(id uuid primary key references auth.users, role text, unit_id text, active boolean);
    create table app_private.rh_unit_memberships(profile_id uuid references public.profiles, unit_id text);
    alter table public.profiles enable row level security;
  `);
  const source = readFileSync(require.resolve("../supabase/legacy-directory/re-human-existing-rh.sql"), "utf8");
  await db.transaction(tx => tx.exec(source));
  const subject = randomUUID(), other = randomUUID(), token = "a".repeat(43), alias = "pessoa.teste@ceoclubhub";
  await db.query("insert into hub_legacy_directory.credentials values ('re-human', encode(sha256(convert_to($1,'UTF8')), 'hex'))", [token]);
  await db.query("insert into auth.users (id, email, email_confirmed_at) values ($1, $3, now()), ($2, $4, now())",
    [subject, other, alias + ".invalid", "outra@ceoclubhub.invalid"]);
  await db.query("insert into public.profiles values ($1, 'rh', 'salto', true), ($2, 'rh', 'sorocaba', true)", [subject, other]);
  await db.query("insert into app_private.rh_unit_memberships values ($1, 'salto'), ($1, 'sorocaba')", [subject]);
  const verify = (id, login, secret, role = "anon") => db.transaction(async tx => {
    await tx.exec(role === "authenticated" ? "set local role authenticated" : "set local role anon");
    return (await tx.query("select public.hub_verify_rh_identity($1, $2, $3) as result", [id, login, secret])).rows[0].result;
  });

  assert.deepEqual(await verify(subject, alias, token), { subject, units: ["salto", "sorocaba"] });
  assert.equal(await verify(other, alias, token), null);
  await assert.rejects(verify(subject, alias, "B".repeat(43)), { code: "42501" });
  await assert.rejects(verify(subject, alias, token, "authenticated"), { code: "42501" });
  await assert.rejects(verify(subject, alias + ".invalid", token), { code: "22023" });

  await db.query("update auth.users set email = $2 where id = $1", [other, (alias + ".invalid").toUpperCase()]);
  assert.equal(await verify(subject, alias, token), null);
  await db.query("update auth.users set email = $2 where id = $1", [other, "outra@ceoclubhub.invalid"]);
  await db.query("update auth.users set email_confirmed_at = null where id = $1", [subject]);
  assert.equal(await verify(subject, alias, token), null);
  await db.query("update auth.users set email_confirmed_at = now(), banned_until = now() + interval '1 minute' where id = $1", [subject]);
  assert.equal(await verify(subject, alias, token), null);
  await db.query("update auth.users set banned_until = null, is_anonymous = true where id = $1", [subject]);
  assert.equal(await verify(subject, alias, token), null);

  await db.query("update auth.users set is_anonymous = false where id = $1", [subject]);
  await db.query("update public.profiles set role = 'colaborador' where id = $1", [subject]);
  assert.equal(await verify(subject, alias, token), null);
  await db.query("update public.profiles set role = 'rh', active = false where id = $1", [subject]);
  assert.equal(await verify(subject, alias, token), null);
  await db.query("update public.profiles set active = true where id = $1", [subject]);
  await db.query("delete from app_private.rh_unit_memberships where profile_id = $1 and unit_id = 'sorocaba'", [subject]);
  assert.deepEqual(await verify(subject, alias, token), { subject, units: ["salto"] });
});
