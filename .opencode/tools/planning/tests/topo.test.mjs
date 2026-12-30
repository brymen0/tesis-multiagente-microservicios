// Prueba de regresion de topo.mjs sobre un modelo local (sin MongoDB).
// Ejecutar: node --test .opencode/tools/planning/tests/topo.test.mjs
//
// Convencion verificada: en toda relacion el origen es quien LLAMA (include: el incluyente llama al
// incluido; extend: el BASE llama al extensor aunque el modelo UML guarde source=extensor).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const topo = join(here, "..", "topo.mjs");
const fixture = join(here, "fixtures", "extend-direction.json");
// Mismo escenario, pero las relaciones solo estan en la especificacion (ruta de respaldo de topo.mjs).
const fixtureFromSpec = join(here, "fixtures", "extend-direction-from-spec.json");

function run(mode, file = fixture) {
  const out = execFileSync("node", [topo, "--mode", mode, "--project", "test", "--input", file], {
    encoding: "utf8",
  });
  return JSON.parse(out);
}

test("public: el caso raiz con actor va al contrato GatewayTo<Servicio>; el llamado sin actor no", () => {
  const pub = run("public");
  assert.equal(pub.services.length, 1);
  assert.equal(pub.services[0].contract_name, "GatewayToAgendaService");
  assert.deepEqual(pub.services[0].use_case_ids, ["UC-001"]);
  assert.equal(pub.consumer.id, "GATEWAY");
  assert.equal(pub.coverage.public_use_cases, 1);
});

test("public: un caso con actor que otro llama TAMBIEN es publico (D-021)", () => {
  const modelo = JSON.parse(readFileSync(fixture, "utf8"));
  modelo.ucm.relationships.push({ type: "ASSOCIATION", source_id: "ACT-001", target_id: "UC-002", condition: null });
  const dir = mkdtempSync(join(tmpdir(), "topo-"));
  const archivo = join(dir, "actor-llamado.json");
  writeFileSync(archivo, JSON.stringify(modelo));
  const pub = run("public", archivo);
  const porServicio = Object.fromEntries(pub.services.map((s) => [s.service_name, s.use_case_ids]));
  assert.deepEqual(porServicio.AgendaService, ["UC-001"]);
  assert.ok(porServicio.ProfesionalesService.includes("UC-002"));
  assert.ok(!pub.warnings.some((w) => w.includes("no entra en la interfaz publica")));
});

test("respaldo desde la especificacion: misma interfaz publica que desde el modelo", () => {
  const desdeSpec = run("public", fixtureFromSpec);
  const desdeModelo = run("public");
  assert.deepEqual(
    desdeSpec.services.map((s) => s.use_case_ids),
    desdeModelo.services.map((s) => s.use_case_ids),
  );
});

// ARQ-17: una relacion `flow` (dependencia de datos) no es una llamada.
test("flow: no cambia las raices publicas y los flujos cruzados no crean contratos ni ciclos", () => {
  const modelo = JSON.parse(readFileSync(fixture, "utf8"));
  // UC-004 (con actor) usa datos de UC-001 y UC-001 usa datos de UC-004: en ambos sentidos.
  modelo.ucm.use_cases.push({ id_uc: "UC-004", nombre: "Emitir comprobante" });
  modelo.ucm.relationships.push({ type: "ASSOCIATION", source_id: "ACT-001", target_id: "UC-004", condition: null });
  modelo.phase3.phase3_grouping.push({ group_id: "GRP-004", service_name: "FacturacionService", use_case_ids: ["UC-004"] });
  const flow = (s, t, sg, tg) => ({ relation_id: `REL-${s}-${t}`, source_uc: s, target_uc: t, type: "flow", condition: null, source_group: sg, target_group: tg, scope: "cross", source_port: "outbound", target_port: "inbound", evidence: { flow: "main", step: 1, text: "x", entity: "Turno" } });
  modelo.phase4.phase4_associations.push(flow("UC-004", "UC-001", "GRP-004", "GRP-001"), flow("UC-001", "UC-004", "GRP-001", "GRP-004"));
  const dir = mkdtempSync(join(tmpdir(), "topo-"));
  const archivo = join(dir, "flow.json");
  writeFileSync(archivo, JSON.stringify(modelo));

  const pub = run("public", archivo);
  assert.deepEqual(pub.services.map((s) => s.contract_name), ["GatewayToAgendaService", "GatewayToFacturacionService"]);
});


// Interfaz publica solo para casos que dispara un actor humano.
function conActores(actores, asociaciones, sinLlamadas = false) {
  const modelo = JSON.parse(readFileSync(fixture, "utf8"));
  modelo.ucm.actors = actores;
  if (sinLlamadas) { modelo.specs = []; modelo.phase4.phase4_associations = []; }
  modelo.ucm.relationships = [
    ...(sinLlamadas ? [] : modelo.ucm.relationships.filter((r) => r.type !== "ASSOCIATION")),
    ...asociaciones.map(([a, u]) => ({ type: "ASSOCIATION", source_id: a, target_id: u, condition: null })),
  ];
  const archivo = join(mkdtempSync(join(tmpdir(), "topo-")), "actores.json");
  writeFileSync(archivo, JSON.stringify(modelo));
  return run("public", archivo);
}

test("tipo de actor: un caso solo de disparador interno no es publico y se informa", () => {
  const pub = conActores(
    [{ id_actor: "ACT-001", nombre: "Persona", tipo: "humano" }, { id_actor: "ACT-002", nombre: "Reloj", tipo: "disparador_interno" }],
    [["ACT-001", "UC-001"], ["ACT-002", "UC-003"]],
  );
  const ids = pub.services.flatMap((s) => s.use_case_ids);
  assert.ok(ids.includes("UC-001"));
  assert.ok(!ids.includes("UC-003"));
  assert.deepEqual(pub.excluded_non_human.map((e) => e.use_case_id), ["UC-003"]);
  assert.equal(pub.coverage.excluded_non_human, 1);
});

test("tipo de actor: con un actor humano ademas del sistema, el caso sigue publico", () => {
  const pub = conActores(
    [{ id_actor: "ACT-001", nombre: "Persona", tipo: "humano" }, { id_actor: "ACT-002", nombre: "Otro sistema", tipo: "sistema_externo" }],
    [["ACT-001", "UC-001"], ["ACT-002", "UC-001"]],
  );
  assert.ok(pub.services.flatMap((s) => s.use_case_ids).includes("UC-001"));
  assert.equal(pub.excluded_non_human.length, 0);
});

test("tipo de actor: sin tipo cuenta como humano (modelos anteriores)", () => {
  const pub = conActores([{ id_actor: "ACT-001", nombre: "Persona" }], [["ACT-001", "UC-001"]]);
  assert.ok(pub.services.flatMap((s) => s.use_case_ids).includes("UC-001"));
});

test("tipo de actor: caso solo de sistema externo que nadie llama genera aviso", () => {
  const pub = conActores(
    [{ id_actor: "ACT-001", nombre: "Persona", tipo: "humano" }, { id_actor: "ACT-002", nombre: "Otro sistema", tipo: "sistema_externo" }],
    [["ACT-001", "UC-001"], ["ACT-002", "UC-003"]],
    true,
  );
  const e = pub.excluded_non_human.find((x) => x.use_case_id === "UC-003");
  assert.ok(e);
  assert.equal(e.called_by_other_use_case, false);
  assert.ok(pub.warnings.some((w) => w.includes("UC-003")));
});


test("disparadores explícitos evitan API por mera participación y conservan entrada humana", () => {
  const m = JSON.parse(readFileSync(fixture, "utf8"));
  m.specs = [{id_uc:"UC-001",triggers:[{kind:"temporal"}]}];
  const dir=mkdtempSync(join(tmpdir(),"topo-triggers-")), path=join(dir,"fx.json");
  writeFileSync(path,JSON.stringify(m));
  assert.ok(!run("public",path).services.flatMap(s=>s.use_case_ids).includes("UC-001"));
  m.specs[0].triggers=[{kind:"external"}];writeFileSync(path,JSON.stringify(m));
  const external=run("public",path);assert.ok(!external.services.flatMap(s=>s.use_case_ids).includes("UC-001"));
  assert.ok(!external.warnings.some(w=>w.includes("solo lo disparan sistemas externos")));
  m.specs[0].triggers=[{kind:"human"}];writeFileSync(path,JSON.stringify(m));
  assert.ok(run("public",path).services.flatMap(s=>s.use_case_ids).includes("UC-001"));
});
