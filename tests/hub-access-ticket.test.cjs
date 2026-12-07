const assert = require("node:assert/strict");
const test = require("node:test");

test("Hub access ticket scopes cover current and requested units", async () => {
  const { accessTicketScope } = await import("../dist/assets/hub-access-ticket.js");
  const averaSalto = { app: "avera", units: ["casal-odonto-salto"] };
  const rhSalto = { app: "re-human", units: ["salto"] };
  const rhSorocaba = { app: "re-human", units: ["sorocaba"] };

  assert.equal(accessTicketScope([]), "");
  assert.equal(accessTicketScope([averaSalto, rhSalto]), "salto");
  assert.equal(accessTicketScope([averaSalto, rhSorocaba]), "mentoria");
  assert.equal(accessTicketScope([{ app: "central", units: ["sorocaba", "salto", "mentoria", "outra"] }]), "mentoria");
  assert.equal(accessTicketScope([{ app: "sterya", units: ["unknown-unit-id"] }]), "mentoria");
});

test("Hub access ticket links retain the requested operation and the replaced protocol", async () => {
  const { accessTicketHref } = await import("../dist/assets/hub-access-ticket.js");
  const username = "colaborador@ceoclubhub";
  const createLink = (data) => new URL(accessTicketHref({ username, ...data }), "https://hub.example").searchParams;
  const retry = createLink({ mode: "code", activated: true, scope: "mentoria", previous: "cca1b2c3d4" });
  assert.deepEqual(Object.fromEntries(retry), {
    novo: "1", sistema: "cc-one", categoria: "alteracao_senha", unidade: "mentoria",
    usuario: username, referencia: "CC-A1B2C3D4",
  });
  assert.equal(createLink({ mode: "code", activated: false }).get("categoria"), "ativacao_acesso");
  assert.equal(createLink({ mode: "edit", enabled: false }).get("categoria"), "desativacao_acesso");
  assert.equal(createLink({ mode: "edit", enabled: true }).get("categoria"), "troca_perfil");
  assert.equal(createLink({ mode: "create", username: "@ceoclubhub" }).get("usuario"), null);
  const companyId = "e9bc1de2-6ec4-41cc-9bd4-7310381b408b";
  const branchId = "3a708c1b-9c74-488e-9ec5-54fe1b21eb72";
  const anotherBranchId = "6bae371a-b03d-4296-8a5b-d0c06e055512";
  const branch = createLink({ mode: "create", companyId, branchIds: [branchId], scope: "salto" });
  assert.equal(branch.get("empresa"), companyId);
  assert.equal(branch.get("unidadeId"), branchId);
  assert.equal(branch.get("unidade"), null);
  assert.equal(createLink({ mode: "create", companyId }).get("abrangencia"), null);
  assert.equal(createLink({ mode: "edit", companyId, branchIds: [branchId, anotherBranchId] }).get("abrangencia"), "todas");
  assert.equal(createLink({ mode: "edit", companyId, branchIds: [branchId], companyWide: true }).get("abrangencia"), "todas");
});
