// Pruebas de validate-dependencies.mjs (D-016) con un modelo local (sin MongoDB).
// Ejecutar: node --test .opencode/tools/requirements/tests/validate-dependencies.test.mjs
//
// Escenario de CEPAUC: "Emitir comprobante" (UC-027) usa el turno atendido (UC-019) y, en el ejemplo,
// UC-019 usa la tarifa de UC-030, un caso cuyo id es MAYOR (puede no estar especificado aun): basta con
// que exista en el modelo de casos de uso.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateDependencies } from "../validate-dependencies.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "validate-dependencies.mjs");

function modelo(deps27 = [], deps19 = []) {
  return {
    useCaseModel: {
      use_cases: [{ id_uc: "UC-019" }, { id_uc: "UC-027" }, { id_uc: "UC-028" }, { id_uc: "UC-030" }],
      relationships: [{ type: "EXTEND", source_id: "UC-028", target_id: "UC-027", condition: "c" }],
    },
    specs: [
      {
        id_uc: "UC-027",
        main_flow: [{ step: 1, description: "Cuando el turno quede marcado como atendido, emitir el comprobante." }],
        data_dependencies: deps27,
      },
      {
        id_uc: "UC-019",
        main_flow: [{ step: 3, description: "Verificar la tarifa vigente del área." }],
        data_dependencies: deps19,
      },
    ],
    domainModel: { clases: [{ nombre: "Turno" }, { nombre: "Tarifa" }] },
  };
}

const dep = (over = {}) => ({ related_uc_id: "UC-019", entity: "Turno", flow: "main", step: 1, text: "el turno quede marcado como atendido", ...over });

test("dependencias validas, incluida una hacia un caso aun no especificado (UC-030)", () => {
  const r = validateDependencies(modelo([dep()], [dep({ related_uc_id: "UC-030", entity: "Tarifa", step: 3, text: "tarifa vigente" })]));
  assert.deepEqual(r.errors, []);
  assert.equal(r.dependencies, 2);
  assert.equal(r.use_cases_with_dependencies, 2);
});

test("errores: caso inexistente, entidad inventada, cita que no esta en el paso, auto-dependencia y duplicado", () => {
  const r = validateDependencies(
    modelo([
      dep({ related_uc_id: "UC-999" }),
      dep({ related_uc_id: "UC-030", entity: "Saldo" }),
      dep({ related_uc_id: "UC-030", entity: "Tarifa", text: "consultar la tarifa" }),
      dep({ related_uc_id: "UC-027" }),
      dep(),
      dep(),
    ]),
  );
  const t = r.errors.join("\n");
  assert.match(t, /UC-999 no existe/);
  assert.match(t, /"Saldo" no es una clase/);
  assert.match(t, /la cita no aparece/);
  assert.match(t, /no depende de si mismo/);
  assert.match(t, /duplicada/);
});

test("D-029: lectura sustentada puede coexistir con INCLUDE o EXTEND sin aviso de redundancia", () => {
  for (const type of ["INCLUDE", "EXTEND"]) for (const reverse of [false, true]) {
    const m = modelo([dep()]);
    m.useCaseModel.relationships = [{ type, source_id: reverse ? "UC-019" : "UC-027", target_id: reverse ? "UC-027" : "UC-019" }];
    const r = validateDependencies(m);
    assert.equal(r.ok, true);
    assert.equal(r.dependencies, 1);
    // Ningún aviso sobre la dependencia (los de verificación sin rama, A3, son de otra comprobación).
    assert.deepEqual(r.warnings.filter((w) => !w.includes("verificación sin rama de fallo")), []);
  }
});

test("D-029: conserva usos del mismo dato en pasos y flujos distintos", () => {
  const m = modelo([dep(), dep({step: 2}), dep({flow: "OF-001"})]);
  m.specs[0].main_flow.push({step: 2, description: "Verificar que el turno quede marcado como atendido."});
  m.specs[0].optional_flows = [{flow_id: "OF-001", steps: [{step: 1, description: "Verificar que el turno quede marcado como atendido."}]}];
  const r = validateDependencies(m);
  assert.equal(r.ok, true);
  assert.equal(r.dependencies, 3);
  m.specs[0].data_dependencies.push(dep({text: "turno quede marcado"}));
  assert.match(validateDependencies(m).errors.join("\n"), /duplicada/);
});

test("sin dependencias es valido", () => {
  const r = validateDependencies(modelo());
  assert.equal(r.ok, true);
  assert.equal(r.dependencies, 0);
});

test("CLI con --input: codigo 1 si hay errores", () => {
  const dir = mkdtempSync(join(tmpdir(), "deps-"));
  const f = join(dir, "fx.json");
  const m = modelo([dep({ related_uc_id: "UC-999" })]);
  writeFileSync(f, JSON.stringify({ use_case_model: m.useCaseModel, specs: m.specs, domain_model: m.domainModel }));
  const r = spawnSync("node", [script, "--input", f], { encoding: "utf8" });
  assert.equal(r.status, 1);
});

test("D-026: sin modelo de dominio (ausente o sin clases) el validador falla aunque no haya dependencias", () => {
  for (const domainModel of [null, { clases: [] }]) {
    const m = { ...modelo(), domainModel };
    const r = validateDependencies(m);
    assert.equal(r.ok, false);
    assert.match(r.errors[0], /falta el modelo de dominio/);
  }
});

test("D-029: lecturas con INCLUDE pasan a arquitectura conservando pasos y dueño", async () => {
  const { deriveFlows, validateFlows } = await import("../../architecture/validate-flow.mjs");
  const m = modelo([dep(), dep({step: 2})]);
  m.useCaseModel.relationships = [{type: "INCLUDE", source_id: "UC-027", target_id: "UC-019"}];
  m.specs[0].main_flow.push({step: 2, description: "Revisar que el turno quede marcado como atendido."});
  m.specs[0].req_ids = ["REQ-C-1"];
  m.specs[0].main_flow.forEach(s => s.req_id = "REQ-C-1");
  m.phase2 = {phase2_global_consolidation: [{object_id: "D-TURNO", name: "Turno", type: "dato"}]};
  m.phase3 = {
    phase3_grouping: [
      {group_id: "C", use_case_ids: ["UC-027"], object_ids: []},
      {group_id: "R", use_case_ids: ["UC-019", "UC-028", "UC-030"], object_ids: []},
      {group_id: "OWNER", use_case_ids: [], object_ids: ["D-TURNO"]},
    ],
    data_consumption: [{object_id: "D-TURNO", owner_group: "OWNER", consumer_groups: ["C"], use_case_ids: ["UC-027"]}],
  };
  assert.equal(validateDependencies(m).ok, true);
  const derived = deriveFlows(m);
  assert.deepEqual(derived.errors, []);
  assert.equal(derived.dependencies.length, 2);
  assert.deepEqual(derived.dependencies.map(d => d.evidence.step).sort(), [1, 2]);
  assert.ok(derived.dependencies.every(d => d.owner_group === "OWNER" && d.related_uc === "UC-019"));
  m.phase4 = {phase4_associations: [{type: "include", source_uc: "UC-027", target_uc: "UC-019", source_group: "C", target_group: "R", scope: "cross"}], phase4_data_dependencies: derived.dependencies};
  assert.equal(validateFlows(m).ok, true);
});
