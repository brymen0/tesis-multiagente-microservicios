// Pruebas de phase3-gate.mjs. Ejecutar: node --test .opencode/tools/architecture/tests/phase3-gate.test.mjs
// Dominio ficticio de biblioteca: no es el caso de estudio.
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderGate, compare, edgeSetsFrom } from "../phase3-gate.mjs";

const modelo = {
  use_cases: ["A", "B", "C", "D", "E", "F"].map((x, i) => ({ id_uc: `UC-00${i + 1}`, nombre: `Caso ${x}` })),
  relationships: [{ type: "INCLUDE", source_id: "UC-001", target_id: "UC-002" }, { type: "EXTEND", source_id: "UC-004", target_id: "UC-005" }],
};
const specs = [{ id_uc: "UC-003", data_dependencies: [{ related_uc_id: "UC-001" }] }, { id_uc: "UC-006", data_dependencies: [{ related_uc_id: "UC-004" }] }];
const run = (strategy, groups, metrics = {}) => ({ run: strategy === "areas" ? 2 : 1, strategy, groups: groups.map((ids, i) => ({ group_id: `GRP-00${i + 1}`, area: strategy === "areas" ? `Area ${i + 1}` : null, use_case_ids: ids, areas_breakdown: strategy === "clustering" ? { "Area 1": ids.length } : null })), metrics });
const runs = [
  run("areas", [["UC-001", "UC-002", "UC-003"], ["UC-004", "UC-005", "UC-006"]], { silhouette: 0.1 }),
  run("clustering", [["UC-001", "UC-002"], ["UC-003", "UC-004"], ["UC-005", "UC-006"]], { silhouette: 0.2, agreement_with_areas: { ari: 0.3, nmi: 0.5 } }),
];

test("las aristas completas suman include/extend y dependencias de datos", () => {
  const e = edgeSetsFrom(modelo, specs);
  assert.equal(e.uml.length, 2);
  assert.equal(e.flow.length, 2);
  assert.equal(e.full.length, 4);
});

test("el texto trae tabla, servicios, criterios y recomendacion", () => {
  const r = renderGate({ runs, useCaseModel: modelo, specs });
  assert.equal(r.ok, true);
  for (const s of ["## Comparación", "Por áreas funcionales", "Por clustering", "## Servicios de la propuesta", "## Criterios a tener en cuenta", "## Recomendación por criterios", "## Cómo responder", "ARI / NMI"]) assert.ok(r.text.includes(s), s);
  assert.ok(r.text.includes("UC-001 Caso A"));
});

test("las notas del clustering (regla de tamaño máximo) llegan a la compuerta", () => {
  const nota = "La Silhouette maxima del rango (k=2) deja un grupo de 5 casos (mas de 4); se propone k=3 (grupo mayor: 2).";
  const conNotas = [runs[0], { ...runs[1], notes: [nota] }];
  const r = renderGate({ runs: conNotas, useCaseModel: modelo, specs });
  assert.ok(r.text.includes("## Notas del cálculo del clustering"));
  assert.ok(r.text.includes(nota));
  assert.ok(!renderGate({ runs, useCaseModel: modelo, specs }).text.includes("## Notas del cálculo del clustering"));
});

test("sin propuestas guardadas devuelve ok false", () => {
  assert.equal(renderGate({ runs: [], useCaseModel: modelo, specs }).ok, false);
});

test("compare: ventaja pequena se marca y empate no da ganador", () => {
  const a = { q_uml: 0.4, q_full: 0.3, silhouette: 0.1 };
  const c = { q_uml: 0.41, q_full: 0.3, silhouette: 0.3 };
  const r = compare(a, c);
  assert.equal(r.lines[0].small, true);
  assert.equal(r.lines[1].winner, null);
  assert.equal(r.lines[2].winner, "clustering");
});
