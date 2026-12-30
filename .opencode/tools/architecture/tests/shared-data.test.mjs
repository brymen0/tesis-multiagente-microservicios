// Pruebas de shared-data.mjs (REV-13, D-027) con un modelo local (sin MongoDB).
// Ejecutar: node --test .opencode/tools/architecture/tests/shared-data.test.mjs
//
// Escenario basado en la corrida r2 (laboratorios): Equipo lo crean casos de Inventario (GRP-1) y uno de
// Incidentes (GRP-2); Reportes (GRP-3) consume Incidente; el rol Docente no cuenta.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyOwnership, detect, key } from "../shared-data.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "shared-data.mjs");

function modelo() {
  return {
    phase2: {
      phase2_global_consolidation: [
        { object_id: "C-UC-004-d", type: "dato", name: "Equipo", origin: ["UC-004", "UC-005", "UC-006", "UC-020"] },
        { object_id: "C-UC-020-d", type: "dato", name: "Incidente", origin: ["UC-020", "UC-021"] },
        { object_id: "C-UC-030-d", type: "dato", name: "Reporte", origin: ["UC-030", "UC-004"] },
        { object_id: "C-UC-001-d", type: "dato", name: "Docente", origin: ["UC-001", "UC-020"] },
        { object_id: "C-UC-004-c", type: "control", name: "Equipo control", origin: ["UC-004"] },
      ],
    },
    phase3: {
      phase3_grouping: [
        { group_id: "GRP-1", service_name: "InventarioService", use_case_ids: ["UC-004", "UC-005", "UC-006"], object_ids: ["C-UC-004-d", "C-UC-001-d"] },
        { group_id: "GRP-2", service_name: "IncidentesService", use_case_ids: ["UC-020", "UC-021"], object_ids: ["C-UC-020-d"] },
        { group_id: "GRP-3", service_name: "ReportesService", use_case_ids: ["UC-030", "UC-031"], object_ids: ["C-UC-030-d"] },
      ],
    },
    specs: [
      { id_uc: "UC-030", data_dependencies: [{ related_uc_id: "UC-020", entity: "Incidente", flow: "main", step: 2, text: "x" }, { related_uc_id: "UC-004", entity: "Docente", flow: "main", step: 3, text: "x" }] },
      { id_uc: "UC-031", data_dependencies: [{ related_uc_id: "UC-020", entity: "Incidente", flow: "main", step: 1, text: "x" }, { related_uc_id: "UC-020", entity: "Garantia", flow: "main", step: 4, text: "x" }] },
      { id_uc: "UC-021", data_dependencies: [{ related_uc_id: "UC-020", entity: "Incidente", flow: "main", step: 1, text: "x" }] },
    ],
    domainModel: { clases: [{ nombre: "Docente", categoria: "rol de persona" }, { nombre: "Equipo", categoria: "objeto fisico" }] },
  };
}

test("key ignora acentos, mayusculas y separadores", () => {
  assert.equal(key("Expediente Único"), key("expediente_unico"));
});

test("detecta datos con varios creadores, con mayoria y empate", () => {
  const r = detect(modelo());
  assert.equal(r.ok, true);
  const eq = r.multiple_creators.find((m) => m.name === "Equipo");
  assert.equal(eq.proposed_owner, "GRP-1");
  assert.equal(eq.majority, "3/4");
  assert.equal(eq.status, "probable");
  const rep = r.multiple_creators.find((m) => m.name === "Reporte");
  assert.equal(rep.status, "dudoso");
  assert.equal(rep.proposed_owner, "GRP-3", "en empate se conserva el grupo donde ya estaba el objeto");
  assert.equal(r.multiple_creators[0].status, "dudoso", "los dudosos van primero");
});

test("roles excluidos de creadores, pero consumo explícito conservado", () => {
  const r = detect(modelo());
  assert.ok(!r.multiple_creators.some((m) => m.name === "Docente"));
  assert.ok(r.cross_consumption.some((e) => e.entity === "Docente"));
  assert.equal(r.summary.excluded_roles, 1);
});

test("consumo entre grupos se mide contra el dueno del dato y omite el interno", () => {
  const r = detect(modelo());
  const inc = r.cross_consumption.find((e) => e.entity === "Incidente");
  assert.equal(inc.owner_group, "GRP-2");
  assert.deepEqual(inc.consumers.map((c) => c.group_id), ["GRP-3"]);
  assert.equal(inc.consumers[0].uses.length, 3, "Garantia no tiene dato propio: se resuelve por su caso productor UC-020 (Incidente)");
  assert.deepEqual(r.matched_by_producer.map((u) => [u.entity, u.object_id]), [["Garantia", "C-UC-020-d"]]);
  assert.deepEqual(r.unmatched_entities, []);
});

test("una entidad sin dato y sin caso productor con dato queda sin coincidencia", () => {
  const m = modelo();
  m.specs.push({ id_uc: "UC-031", data_dependencies: [{ related_uc_id: "UC-099", entity: "Contrato", flow: "main", step: 5, text: "x" }] });
  assert.deepEqual(detect(m).unmatched_entities.map((u) => u.entity), ["Contrato"]);
});

test("apply mueve el dato, no toca use_case_ids y recalcula el consumo", () => {
  const m = modelo();
  const r = applyOwnership({
    ...m,
    decisions: [{ object_id: "C-UC-004-d", owner_group: "GRP-1" }, { object_id: "C-UC-030-d", owner_group: "GRP-1" }],
    decisionRef: "dec-1",
  });
  assert.equal(r.ok, true);
  const g1 = r.phase3_grouping.find((g) => g.group_id === "GRP-1");
  const g3 = r.phase3_grouping.find((g) => g.group_id === "GRP-3");
  assert.ok(g1.object_ids.includes("C-UC-030-d"));
  assert.ok(!g3.object_ids.includes("C-UC-030-d"));
  assert.deepEqual(g3.use_case_ids, ["UC-030", "UC-031"]);
  assert.equal(r.moved, 1);
  const rep = r.data_ownership.find((o) => o.name === "Reporte");
  assert.equal(rep.source, "human_changed");
  assert.equal(rep.decision_ref, "dec-1");
  assert.equal(r.data_ownership.find((o) => o.name === "Equipo").source, "human_confirmed");
});

test("apply rechaza dato ajeno, grupo inexistente y decisiones faltantes", () => {
  const m = modelo();
  assert.equal(applyOwnership({ ...m, decisions: [] }).ok, false);
  const r = applyOwnership({ ...m, decisions: [{ object_id: "C-UC-020-d", owner_group: "GRP-9" }, { object_id: "C-UC-004-d", owner_group: "GRP-9" }] });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes("no es un dato con varios creadores")));
  assert.ok(r.errors.some((e) => e.includes("no existe en la Fase 3")));
});

test("CLI con fixture: detect y apply sin MongoDB", () => {
  const m = modelo();
  const dir = mkdtempSync(join(tmpdir(), "shared-"));
  const f = join(dir, "fx.json");
  writeFileSync(f, JSON.stringify({ phase2: m.phase2, phase3: m.phase3, specs: m.specs, domain_model: m.domainModel }));
  const d = spawnSync("node", [script, "--mode", "detect", "--input", f], { encoding: "utf8" });
  assert.equal(d.status, 0);
  assert.equal(JSON.parse(d.stdout).summary.multiple_creators, 2);
  const a = spawnSync("node", [script, "--mode", "apply", "--input", f, "--decisions", "-"], {
    encoding: "utf8",
    input: JSON.stringify([{ object_id: "C-UC-004-d", owner_group: "GRP-1" }, { object_id: "C-UC-030-d", owner_group: "GRP-3" }]),
  });
  assert.equal(a.status, 0);
  assert.equal(JSON.parse(a.stdout).persisted, false);
});


test("ARQ-24: sin datos compartidos apply vacío guarda resumen válido para Fase 4 sin decisión humana", async () => {
  const { validateFlows } = await import("../validate-flow.mjs");
  const m = {
    phase2: { phase2_global_consolidation: [{object_id: "D-1", type: "dato", name: "Equipo", origin: ["UC-1"]}] },
    phase3: {phase3_grouping: [{group_id: "G-1", service_name: "Inventario", object_ids: ["D-1"], use_case_ids: ["UC-1"]}]},
    specs: [{id_uc: "UC-1", data_dependencies: []}],
    domainModel: {clases: [{nombre: "Equipo"}]},
    useCaseModel: {use_cases: [{id_uc: "UC-1"}]},
    phase4: {phase4_associations: [], phase4_data_dependencies: []},
  };
  const detected = detect(m);
  assert.equal(detected.ok, true);
  assert.deepEqual(detected.multiple_creators, []);
  assert.deepEqual(detected.cross_consumption, []);
  assert.equal(validateFlows(m).ok, false, "ausencia de resumen sigue bloqueando");
  const applied = applyOwnership({...m, decisions: []});
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.data_ownership, []);
  assert.deepEqual(applied.data_consumption, []);
  assert.equal(applied.moved, 0);
  assert.deepEqual(applied.phase3_grouping, m.phase3.phase3_grouping);
  assert.equal(validateFlows({...m, phase3: {...m.phase3, ...applied}}).ok, true);
  const dir = mkdtempSync(join(tmpdir(), "empty-shared-"));
  const path = join(dir, "fixture.json");
  writeFileSync(path, JSON.stringify({...m, domain_model: m.domainModel}));
  const cli = spawnSync(process.execPath, [script, "--mode", "apply", "--input", path, "--decisions", "-"], {input: "[]", encoding: "utf8"});
  assert.ifError(cli.error);
  assert.equal(cli.status, 0, cli.stderr);
  const output = JSON.parse(cli.stdout);
  assert.equal(output.persisted, false, "fixture no escribe Mongo");
  assert.deepEqual(output.data_ownership, []);
  assert.deepEqual(output.data_consumption, []);
});

import { producerDato } from "../shared-data.mjs";

test("producerDato: dato del caso productor cuando ninguna entidad coincide por nombre", () => {
  const datos = [
    { object_id: "C-UC-001-d", type: "dato", name: "Equipo", origin: ["UC-001", "UC-002"] },
    { object_id: "C-UC-003-d", type: "dato", name: "Pedido", origin: ["UC-003"] },
    { object_id: "C-UC-009-d", type: "dato", name: "Factura", origin: ["UC-009"] },
    { object_id: "C-UC-010-d", type: "dato", name: "Pago", origin: ["UC-009", "UC-010"] },
  ];
  assert.equal(producerDato(datos, "UC-002").object_id, "C-UC-001-d", "único dato cuyo origen incluye al productor");
  assert.equal(producerDato(datos, "UC-009").object_id, "C-UC-009-d", "con varios candidatos, el C-<caso>-d");
  assert.equal(producerDato(datos, "UC-099"), null);
});
