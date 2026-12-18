// The Hub and its API share the same initial assignments. Elevated roles,
// support identities and units outside the person's assignment stay explicit.
const defaults = new Map([
  ["Administrativo / Clínico", ["nezva", "operator"]],
  ["CRC / Comercial", ["avera", "member"]],
  ["RH", ["re-human", "rh"]],
  ["Financeiro", ["lyvra", "membro"]],
  ["Esterilização / Protético", ["sterya", "equipe"]],
  ["Mentoria", ["mentoria", ""]],
]);

function unitFor(app, branch) {
  const legacy = ["salto", "sorocaba"].includes(branch.legacyUnit) && branch.legacyUnit;
  if (app === "mentoria") return legacy ? "mentoria" : null;
  if (app === "re-human" || app === "lyvra") return legacy || null;
  if (app !== "sterya" && legacy) return "casal-odonto-" + legacy;
  return branch.appUnits?.[app]?.[0]?.toLowerCase();
}

export function sectorDefaults(sectors, company, branches) {
  if (!company || !branches?.length) return [];
  const grants = [];
  for (const sector of new Set(sectors)) {
    const mapping = defaults.get(sector);
    if (!mapping) continue;
    const [app, role] = mapping;
    const units = [...new Set(branches.map(branch => unitFor(app,branch)).filter(Boolean))].sort();
    if (!units.length) continue;
    const provision = app === "mentoria" ? null : { kind:"new" };
    if (app === "lyvra") provision.area = "financeiro";
    if (app === "sterya") {
      if (!company.appTenants?.sterya) continue;
      provision.tenantId = company.appTenants.sterya;
    }
    grants.push({ app, role, units, provision });
  }
  return grants;
}
