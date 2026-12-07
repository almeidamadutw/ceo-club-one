const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { PGlite } = require("@electric-sql/pglite");

const migration = readFileSync(require.resolve("../supabase/migrations/20261207133317_hub_ticket_cancellation.sql"), "utf8");
const staff = "bf19b0d0-451c-44e4-8ac1-7f68e74dfae1";
const owner = "e7a2b3ec-2d32-4a35-9007-7f68e74dfae2";
const approver = "bc166272-0917-45da-b535-7f68e74dfae3";

test("wrongly opened tickets close with an audit note without undoing approved operations", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema private;
    create schema hub_private;
    create table public.profiles(id uuid primary key, nome text, email text, role text);
    create function public.central_suporte_role(actor_id uuid) returns text language sql as $$
      select role from public.profiles where id = actor_id
    $$;
    insert into public.profiles values
      ('${staff}', 'Equipe de suporte', 'support@example.test', 'support'),
      ('${owner}', 'Solicitante', 'owner@example.test', 'requester'),
      ('${approver}', 'Responsável pela aprovação', 'approver@example.test', 'approver');
    create table public.suporte_tickets (
      id uuid primary key default gen_random_uuid(), usuario_id uuid, etapa text not null, status text not null,
      legado boolean default false, resposta text, primeira_resposta_em timestamptz, updated_at timestamptz,
      atualizado_em timestamptz, responsavel_id uuid, responsavel_nome text, assumido_em timestamptz,
      encaminhado_em timestamptz, encaminhado_por_id uuid, encaminhado_para_id uuid, aprovador_id uuid,
      aprovador_nome text, decidido_em timestamptz, motivo_decisao text, comprovante_texto text, comprovante_path text,
      resolvido_em timestamptz, resolvido_por_id uuid, resolvido_por_nome text,
      constraint central_suporte_etapa_check check (etapa in ('novo','triagem','aguardando_dra','aprovado','negado','em_execucao','concluido')),
      constraint central_suporte_decisao_check check (etapa in ('novo','triagem','aguardando_dra') or (aprovador_id is not null and decidido_em is not null)),
      constraint central_suporte_fechamento_check check ((status = 'resolvido') = (etapa in ('concluido','negado')))
    );
    create table public.central_suporte_events(
      ticket_id uuid, action text, actor_id uuid, actor_name text, from_stage text, to_stage text, note text, created_at timestamptz
    );
    create table private.central_support_admin_operations(ticket_id uuid, action text, status text);
    create table private.recuperacao_senha_solicitacoes(central_ticket_id uuid, estado text, enviado_em timestamptz);
    create table hub_private.ticket_executions(ticket_id uuid);
  `);
  await db.exec(migration);

  const ticket = async (stage) => (await db.query(`
    insert into public.suporte_tickets (usuario_id, etapa, status, encaminhado_para_id, aprovador_id, decidido_em)
    values ($1, $2, 'em_analise', $3::uuid, case when $2 = 'em_execucao' then $3::uuid end,
      case when $2 = 'em_execucao' then now() end) returning id`, [owner, stage, approver])).rows[0].id;
  const can = async (actor, id) => (await db.query("select public.central_suporte_can_cancel($1,$2) as permitted", [actor, id])).rows[0].permitted;
  const act = (actor, id, action = "cancel", note = null) => db.query(
    "select public.central_suporte_transition($1,$2,$3,$4)", [actor, id, action, note]);

  const opened = await ticket("novo");
  assert.equal(await can(owner, opened), true);
  assert.equal(await can(approver, opened), false);
  await act(owner, opened);
  assert.equal(await can(owner, opened), false);
  await assert.rejects(act(staff, opened), { code: "PT409" });
  await assert.rejects(act(owner, opened, "reply", "Adicionar comentário"), { code: "PT409" });
  assert.deepEqual((await db.query(`
    select t.etapa, t.status, t.resolvido_por_id, e.action, e.from_stage, e.to_stage, e.note
    from public.suporte_tickets t join public.central_suporte_events e on e.ticket_id=t.id where t.id=$1`, [opened])).rows, [{
    etapa: "cancelado", status: "resolvido", resolvido_por_id: owner,
    action: "cancel", from_stage: "novo", to_stage: "cancelado", note: "Abertura errada",
  }]);

  const forwarded = await ticket("aguardando_dra");
  assert.equal(await can(owner, forwarded), false);
  await assert.rejects(act(owner, forwarded), { code: "PT403" });
  await assert.rejects(act(approver, forwarded), { code: "PT403" });
  await act(staff, forwarded);

  const inProgress = await ticket("em_execucao");
  for (const status of ["pending", "succeeded", "uncertain"]) {
    await db.query("insert into private.central_support_admin_operations values ($1,'account.code',$2)", [inProgress, status]);
    assert.equal(await can(staff, inProgress), false);
    await assert.rejects(act(staff, inProgress), { code: "PT409" });
    await db.query("delete from private.central_support_admin_operations where ticket_id=$1", [inProgress]);
  }
  await db.query("insert into hub_private.ticket_executions values ($1)", [inProgress]);
  await assert.rejects(act(staff, inProgress), { code: "PT409" });
  await db.query("delete from hub_private.ticket_executions where ticket_id=$1", [inProgress]);
  await db.query("insert into private.recuperacao_senha_solicitacoes values ($1,'reservado',null)", [inProgress]);
  await assert.rejects(act(staff, inProgress), { code: "PT409" });
  await db.query("update private.recuperacao_senha_solicitacoes set estado='expirado', enviado_em=now() where central_ticket_id=$1", [inProgress]);
  await assert.rejects(act(staff, inProgress), { code: "PT409" });
  await db.query("delete from private.recuperacao_senha_solicitacoes where central_ticket_id=$1", [inProgress]);
  await db.query("insert into private.central_support_admin_operations values ($1,'account.update','rejected'), ($1,'integration.check','succeeded')", [inProgress]);
  assert.equal(await can(staff, inProgress), true);
  await act(staff, inProgress);
  assert.equal((await db.query("select aprovador_id from public.suporte_tickets where id=$1", [inProgress])).rows[0].aprovador_id, approver);
  assert.equal((await db.query("select has_function_privilege('anon','public.central_suporte_can_cancel(uuid,uuid)','execute') as permitted")).rows[0].permitted, false);
});
