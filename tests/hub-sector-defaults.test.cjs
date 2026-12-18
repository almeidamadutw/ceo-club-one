"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const defaults = import("../dist/assets/hub-sector-defaults.mjs");

const cpe = "Esterilização / Protético";
const admin = "Administrativo / Clínico";
const tenant = randomUUID();
const company = {appTenants:{sterya:tenant}};
const salto = {legacyUnit:"salto",appUnits:{sterya:[randomUUID()]}};
const sorocaba = {legacyUnit:"sorocaba",appUnits:{sterya:[randomUUID()]}};

test("as sugestões dependem da empresa e da conexão de cada unidade", async () => {
  const { sectorDefaults } = await defaults;
  const sectors = [admin,"RH",cpe,"CRC / Comercial","Financeiro","Mentoria"];
  assert.deepEqual(sectorDefaults(sectors,null,[salto]),[]);
  assert.deepEqual(sectorDefaults(sectors,company,[]),[]);
  assert.deepEqual(sectorDefaults(sectors,company,[{legacyUnit:null}]),[]);
  assert.deepEqual(sectorDefaults([cpe],{},[salto]),[]);
  assert.deepEqual(sectorDefaults([cpe],company,[{legacyUnit:"salto"}]),[]);
  assert.deepEqual(sectorDefaults([cpe],company,[salto,{legacyUnit:null}]),[
    {app:"sterya",role:"equipe",units:salto.appUnits.sterya,provision:{kind:"new",tenantId:tenant}},
  ]);
});

test("setores e lotações repetidos não duplicam permissões nem promovem a equipe", async () => {
  const { sectorDefaults } = await defaults;
  const selection = sectorDefaults(["Suporte","Direção",admin,admin,"CRC / Comercial","RH"],company,
    [sorocaba,salto,sorocaba]);
  const units = ["casal-odonto-salto","casal-odonto-sorocaba"];
  assert.deepEqual(selection,[
    {app:"nezva",role:"operator",units,provision:{kind:"new"}},
    {app:"avera",role:"member",units,provision:{kind:"new"}},
    {app:"re-human",role:"rh",units:["salto","sorocaba"],provision:{kind:"new"}},
  ]);
});

test("o Financeiro sugere membro da área unificada e Mentoria aguarda um perfil existente", async () => {
  const { sectorDefaults } = await defaults;
  assert.deepEqual(sectorDefaults(["Financeiro","Mentoria"],company,[salto]),[
    {app:"lyvra",role:"membro",units:["salto"],provision:{kind:"new",area:"financeiro"}},
    {app:"mentoria",role:"",units:["mentoria"],provision:null},
  ]);
});

test("Financeiro e RH compartilham as duas lotações sem conceder perfil de gestão no LYVRA", async () => {
  const { sectorDefaults } = await defaults;
  const units = ["salto","sorocaba"];
  assert.deepEqual(sectorDefaults(["Financeiro","RH"],company,[sorocaba,salto]),[
    {app:"lyvra",role:"membro",units,provision:{kind:"new",area:"financeiro"}},
    {app:"re-human",role:"rh",units,provision:{kind:"new"}},
  ]);
});
