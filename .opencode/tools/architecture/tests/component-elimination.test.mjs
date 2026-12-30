// Pruebas de component-elimination.mjs (Pasos 1 y 2 del 4SRS-MSLA, parte determinista) sin MongoDB.
// Ejecutar: node --test .opencode/tools/architecture/tests/component-elimination.test.mjs
//
// Dominio genérico de pedidos: UC-001 registra un pedido (actor, include, excepción), UC-002 es un paso incluido
// sin datos, UC-003 solo avisa y UC-004 no tiene actor ni relaciones.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPersistExpression, check, checkConsolidation, localName, patternOf, propose } from "../component-elimination.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "component-elimination.mjs");

function fixture() {
  return {
    model: {
      actors: [
        { id_actor: "ACT-001", nombre: "Cliente", tipo: "humano" },
        { id_actor: "ACT-002", nombre: "Vendedor", tipo: "humano" },
      ],
      use_cases: [
        { id_uc: "UC-001", nombre: "Registrar pedido de compra" },
        { id_uc: "UC-002", nombre: "Validar existencias" },
        { id_uc: "UC-003", nombre: "Notificar pedido al vendedor" },
        { id_uc: "UC-004", nombre: "Consultar catálogo" },
      ],
      relationships: [
        { id_rel: "REL-001", type: "ASSOCIATION", source_id: "ACT-001", target_id: "UC-001", condition: null },
        { id_rel: "REL-002", type: "ASSOCIATION", source_id: "ACT-002", target_id: "UC-003", condition: null },
        { id_rel: "REL-003", type: "INCLUDE", source_id: "UC-001", target_id: "UC-002", condition: null },
      ],
    },
    specs: [
      {
        id_uc: "UC-001",
        main_flow: [{ step: 1, actor: "ACT-001", description: "x" }, { step: 2, actor: "Sistema", description: "y" }],
        alternative_flows: [],
        optional_flows: [],
        exception_flows: [{ flow_id: "EF-001" }],
        postconditions: { success: ["El pedido queda registrado"], failure: [] },
        data_dependencies: [],
      },
      { id_uc: "UC-002", main_flow: [{ step: 1, actor: "Sistema", description: "x" }], postconditions: { success: [] }, data_dependencies: [] },
      {
        id_uc: "UC-003",
        main_flow: [{ step: 1, actor: "Sistema", description: "x" }, { step: 2, actor: "Sistema", description: "y" }],
        postconditions: { success: ["El vendedor queda avisado"] },
        data_dependencies: [{ related_uc_id: "UC-001", entity: "Pedido", flow: "main", step: 1, text: "x" }],
      },
      { id_uc: "UC-004", main_flow: [{ step: 1, actor: "Sistema", description: "x" }], postconditions: { success: [] }, data_dependencies: [] },
    ],
  };
}

test("localName quita acentos y palabras vacías y añade el sufijo del tipo", () => {
  assert.equal(localName("Registrar pedido de compra", "control"), "RegistrarPedidoCompraControl");
  assert.equal(localName("Consultar catálogo", "dato"), "ConsultarCatalogoData");
  assert.equal(localName("", "interfaz"), "CasoInterface");
});

test("patternOf sigue el orden i, c, d y usa Ø sin objetos", () => {
  assert.equal(patternOf(["dato", "interfaz"]), "id");
  assert.equal(patternOf(["control", "dato", "interfaz"]), "icd");
  assert.equal(patternOf([]), "Ø");
});

test("propose aplica la regla de interfaz y propone control y dato con evidencia", () => {
  const { entries, errors } = propose(fixture());
  assert.deepEqual(errors, []);
  const byUc = Object.fromEntries(entries.map((e) => [e.id_uc, e]));
  assert.equal(byUc["UC-001"].pattern, "icd");
  assert.equal(byUc["UC-002"].pattern, "icd", "el incluido tiene interfaz por el include");
  assert.equal(byUc["UC-004"].pattern, "cd", "sin actor ni relaciones no hay interfaz");
  assert.match(byUc["UC-001"].objects[0].justification, /asociado a ACT-001/);
  assert.match(byUc["UC-001"].objects[1].justification, /1 de excepción/);
  assert.match(byUc["UC-001"].objects[2].justification, /otros casos leen Pedido/);
  for (const e of entries) for (const o of e.objects) assert.deepEqual(Object.keys(o).sort(), ["justification", "name", "type"]);
});

test("propose marca para revisión los casos que solo avisan y los objetos sin evidencia", () => {
  const { review } = propose(fixture());
  const flags = Object.fromEntries(review.map((r) => [r.id_uc, r.flags.map((f) => f.type).sort()]));
  assert.deepEqual(flags["UC-003"], ["control", "dato"], "notificar sin producir datos");
  assert.deepEqual(flags["UC-002"], ["control", "dato"], "paso incluido sin lógica ni datos");
  assert.deepEqual(flags["UC-004"], ["dato", "interfaz"], "consultar es CRUD: el control no se marca");
  assert.equal(flags["UC-001"], undefined);
});

test("propose informa el caso sin especificación", () => {
  const fx = fixture();
  fx.specs = fx.specs.filter((s) => s.id_uc !== "UC-004");
  assert.match(propose(fx).errors.join(" "), /UC-004: no tiene especificación/);
});

function phase2Ok() {
  return [
    { object_id: "C-UC-001-i", type: "interfaz", name: "PedidoInterface", origin: ["UC-001"] },
    { object_id: "C-UC-001-c", type: "control", name: "RegistrarPedido", origin: ["UC-001"] },
    { object_id: "C-UC-001-d", type: "dato", name: "Pedido", origin: ["UC-001", "UC-003"] },
    { object_id: "C-UC-003-i", type: "interfaz", name: "AvisoInterface", origin: ["UC-003"] },
  ];
}
const phase1Small = [
  { id_uc: "UC-001", pattern: "icd", objects: [{ type: "interfaz" }, { type: "control" }, { type: "dato" }] },
  { id_uc: "UC-003", pattern: "id", objects: [{ type: "interfaz" }, { type: "dato" }] },
];

test("checkConsolidation acepta una Fase 2 que cubre cada sobreviviente una vez", () => {
  const r = checkConsolidation(phase1Small, phase2Ok());
  assert.equal(r.ok, true, r.errors.join("\n"));
  assert.equal(r.survivors, 5);
});

test("checkConsolidation detecta faltantes, duplicados, tipos y nombres", () => {
  const p2 = phase2Ok();
  p2.pop(); // falta la interfaz de UC-003
  p2.push({ object_id: "C-UC-001-c", type: "control", name: "Otro", origin: ["UC-001"] }); // control duplicado
  p2.push({ object_id: "C-UC-003-c", type: "control", name: "pedido", origin: ["UC-003"] }); // UC-003 no tiene control
  p2.push({ object_id: "C-UC-001-c", type: "dato", name: "Mal", origin: ["UC-009"] }); // letra y representante mal
  const errs = checkConsolidation(phase1Small, p2).errors.join("\n");
  assert.match(errs, /UC-003: interfaz de la Fase 1 no está representado/);
  assert.match(errs, /UC-001: control aparece en más de un consolidado/);
  assert.match(errs, /UC-003 no tiene control sobreviviente/);
  assert.match(errs, /la letra del object_id no corresponde/);
  assert.match(errs, /representante UC-001 no está entre sus casos de origen/);
  assert.match(errs, /Nombre final repetido: "pedido"/);
});

test("check exige una entrada por caso en la Fase 1 y la existencia de la Fase 2", () => {
  const model = fixture().model;
  const r1 = check({ model, phase1: { phase1_local_identification: phase1Small }, phase2: { phase2_global_consolidation: phase2Ok() } });
  assert.equal(r1.ok, false);
  assert.deepEqual(r1.phase1.missing, ["UC-002", "UC-004"]);
  const r2 = check({ model: { use_cases: [{ id_uc: "UC-001" }, { id_uc: "UC-003" }] }, phase1: { phase1_local_identification: phase1Small }, phase2: null });
  assert.equal(r2.ok, false);
  assert.match(r2.phase2.errors[0], /No existe el documento de la Fase 2/);
});

test("buildPersistExpression reemplaza el arreglo con upsert y sin borrar", () => {
  const expr = buildPersistExpression("P-1", [{ id_uc: "UC-001", pattern: "i", objects: [] }], "UUID-1");
  assert.match(expr, /updateOne\(\{ project_id: "P-1", module: "architecture", phase: 1 \}/);
  assert.match(expr, /\$setOnInsert: \{ id: "UUID-1" \}/);
  assert.match(expr, /phase1_local_identification: \[\{"id_uc":"UC-001"/);
  assert.match(expr, /upsert: true/);
  assert.doesNotMatch(expr, /delete|drop/i);
});

test("CLI con --input: propose devuelve la revisión y check falla sin Fase 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "elim-"));
  const file = join(dir, "fx.json");
  writeFileSync(file, JSON.stringify(fixture()));
  const p = spawnSync(process.execPath, [script, "--mode", "propose", "--input", file], { encoding: "utf8" });
  assert.equal(p.status, 0, p.stderr);
  const out = JSON.parse(p.stdout);
  assert.equal(out.use_cases, 4);
  assert.equal(out.persisted, false);
  const c = spawnSync(process.execPath, [script, "--mode", "check", "--input", file], { encoding: "utf8" });
  assert.equal(c.status, 1);
  const persist = spawnSync(process.execPath, [script, "--mode", "propose", "--input", file, "--persist"], { encoding: "utf8" });
  assert.equal(persist.status, 1, "--persist no se admite con --input");
});
