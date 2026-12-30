// Pruebas del veredicto de validez de consensus.mjs (OE3), sin MongoDB.
// Ejecutar: node --test .opencode/tools/requirements/tests/consensus.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, computeConjuntoVerdict, computeUseCaseValidity, computeValidity, CONJUNTO_ORDER, dropUnfinished, INDIVIDUAL_ORDER } from "../consensus.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "consensus.mjs");

// `ceros`: { "REQ-C-001": ["Verificable"] } = caracteristicas en 0 para ese juez.
function juez(model, ids, ceros = {}, faltan = {}) {
  return {
    model,
    date: "2026-10-23T10:00:00Z",
    evaluaciones_individuales: ids.map((id) => ({
      req_id: id,
      criterios: INDIVIDUAL_ORDER.filter((n) => !(faltan[id] || []).includes(n)).map((nombre) => ({ nombre, score: (ceros[id] || []).includes(nombre) ? 0 : 1, justificacion: "x" })),
    })),
    evaluacion_conjunto: CONJUNTO_ORDER.map((nombre) => ({ nombre, score: nombre === "Consistente" && model === "c" ? 0 : 1, justificacion: "x" })),
  };
}

const IDS = ["REQ-C-001", "REQ-C-002", "REQ-C-003"];

function validez(jueces) {
  const { index, reqOrder, indCrit } = buildIndex(jueces);
  return computeValidity(index, jueces.map((j) => j.model), reqOrder, indCrit);
}

test("mayoria: un 0 de 3 no invalida; dos 0 de 3 si", () => {
  const v = validez([
    juez("a", IDS, { "REQ-C-001": ["Verificable"], "REQ-C-002": ["Completo"] }),
    juez("b", IDS, { "REQ-C-002": ["Completo"] }),
    juez("c", IDS),
  ]);
  const r = Object.fromEntries(v.por_requerimiento.map((x) => [x.req_id, x]));
  assert.equal(r["REQ-C-001"].veredicto, "valido");
  assert.equal(r["REQ-C-001"].votos.Verificable, "2/3");
  assert.equal(r["REQ-C-002"].veredicto, "no_valido");
  assert.deepEqual(r["REQ-C-002"].incumple, ["Completo"]);
  assert.equal(v.validos, 2);
  assert.equal(Math.round(v.pct_validos * 1000) / 1000, 0.667);
  assert.equal(v.por_caracteristica.find((c) => c.nombre === "Completo").no_cumple, 1);
});

test("dos jueces: el empate 1/2 no cumple (regla conservadora)", () => {
  const v = validez([juez("a", IDS, { "REQ-C-003": ["Singular"] }), juez("b", IDS)]);
  assert.equal(v.por_requerimiento.find((x) => x.req_id === "REQ-C-003").veredicto, "no_valido");
});

test("indeterminado: una caracteristica con un solo juez valido", () => {
  const v = validez([juez("a", IDS), juez("b", IDS, {}, { "REQ-C-001": ["Factible"] })]);
  const r = v.por_requerimiento.find((x) => x.req_id === "REQ-C-001");
  assert.equal(r.veredicto, "indeterminado");
  assert.deepEqual(r.indeterminadas, ["Factible"]);
  assert.equal(v.indeterminados, 1);
  assert.equal(v.validos, 2);
});

test("por juez: muestra cuanto concluiria cada juez solo (el que siempre dice 1 da 100 %)", () => {
  const v = validez([juez("a", IDS, { "REQ-C-001": ["Correcto"], "REQ-C-002": ["Correcto"] }), juez("b", IDS, { "REQ-C-001": ["Correcto"] }), juez("c", IDS)]);
  const pj = Object.fromEntries(v.por_juez.map((j) => [j.model, j.pct_validos]));
  assert.equal(pj.c, 1);
  assert.equal(Math.round(pj.a * 1000) / 1000, 0.333);
});

test("conjunto: veredicto por mayoria en cada caracteristica de conjunto", () => {
  const jueces = [juez("a", IDS), juez("b", IDS), juez("c", IDS)];
  const vc = computeConjuntoVerdict(jueces, CONJUNTO_ORDER);
  assert.equal(vc.find((c) => c.nombre === "Consistente").votos, "2/3");
  assert.ok(vc.every((c) => c.veredicto === "cumple"));
});

test("CLI con --input: el resumen incluye la validez y el AC1 sigue presente", () => {
  const dir = mkdtempSync(join(tmpdir(), "consensus-"));
  const f = join(dir, "fx.json");
  writeFileSync(f, JSON.stringify([juez("a", IDS, { "REQ-C-002": ["Completo"] }), juez("b", IDS, { "REQ-C-002": ["Completo"] }), juez("c", IDS)]));
  const r = spawnSync("node", [script, "--project", "P", "--input", f], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.validez.validos, 2);
  assert.equal(out.validez.no_validos_detalle[0].req_id, "REQ-C-002");
  assert.ok("ac1_gwet_proyecto" in out);
  assert.match(r.stderr, /VALIDEZ \(OE3\)/);
});

// REQ-001: a pone 0 en Verificable (2/3)  -> valido por mayoria, no por unanimidad.
// REQ-002: a y b ponen 0 en Completo (1/3) -> no valido por mayoria; valido si basta un juez; valido con 8 de 9.
// REQ-003: todos 1                          -> valido en todas las reglas.
// REQ-004: a y b 0 en Completo y Singular  -> no valido en mayoria y en 8 de 9; valido si basta un juez.
const IDS4 = [...IDS, "REQ-C-004"];
const jueces4 = () => [
  juez("a", IDS4, { "REQ-C-001": ["Verificable"], "REQ-C-002": ["Completo"], "REQ-C-004": ["Completo", "Singular"] }),
  juez("b", IDS4, { "REQ-C-002": ["Completo"], "REQ-C-004": ["Completo", "Singular"] }),
  juez("c", IDS4),
];

test("sensibilidad: unanimidad <= mayoria <= 8 de 9 <= un juez", () => {
  const v = validez(jueces4());
  const s = Object.fromEntries(v.sensibilidad.map((r) => [r.regla, r.validos]));
  assert.deepEqual(s, { unanimidad: 1, mayoria: 2, mayoria_todas_menos_una: 3, un_juez: 4 });
  assert.equal(v.sensibilidad.find((r) => r.principal).regla, "mayoria");
  assert.equal(s.mayoria, v.validos); // la principal coincide con el veredicto
});

test("alertas y desacuerdos: algun 0, unanimes y caracteristicas divididas", () => {
  const v = validez(jueces4());
  assert.equal(v.con_algun_cero, 3);
  assert.equal(v.unanimes, 1); // solo REQ-003 sin ninguna division
  const r4 = v.por_requerimiento.find((r) => r.req_id === "REQ-C-004");
  assert.deepEqual(r4.divididas.map((d) => d.nombre), ["Completo", "Singular"]);
  assert.deepEqual(r4.aceptadas_por_juez, { a: "7/9", b: "7/9", c: "9/9" });
});

test("por caracteristica: % de 1 sobre todas las celdas y requisitos con algun 0", () => {
  const v = validez(jueces4());
  const completo = v.por_caracteristica.find((c) => c.nombre === "Completo");
  assert.equal(completo.con_algun_cero, 2);
  assert.equal(completo.pct_unos, 8 / 12); // 4 requisitos x 3 jueces, 4 ceros
  assert.equal(completo.no_cumple, 2);
});

test("CLI: la sensibilidad y los desacuerdos llegan al JSON de salida", () => {
  const dir = mkdtempSync(join(tmpdir(), "consensus-"));
  const f = join(dir, "fx.json");
  writeFileSync(f, JSON.stringify(jueces4()));
  const out = JSON.parse(spawnSync("node", [script, "--project", "P", "--input", f], { encoding: "utf8" }).stdout);
  assert.equal(out.validez.sensibilidad.length, 4);
  assert.equal(out.validez.desacuerdos.length, 3);
  assert.equal(out.validez.no_validos_detalle.find((r) => r.req_id === "REQ-C-004").aceptadas_por_juez.c, "9/9");
});

// D-017: una evaluacion a medias (estado en_curso) no entra al consenso.
test("lotes: el consenso descarta la evaluacion en_curso y lo dice en la salida", () => {
  const r = dropUnfinished([juez("a", IDS), { ...juez("b", IDS), estado: "completa" }, { ...juez("c", IDS.slice(0, 1)), estado: "en_curso" }]);
  assert.deepEqual(r.docs.map((d) => d.model), ["a", "b"]);
  assert.deepEqual(r.unfinished, ["c"]);
  const dir = mkdtempSync(join(tmpdir(), "consensus-lotes-"));
  const f = join(dir, "q.json");
  writeFileSync(f, JSON.stringify([juez("a", IDS), juez("b", IDS), { ...juez("c", IDS.slice(0, 1)), estado: "en_curso" }]));
  const out = spawnSync("node", [script, "--project", "P", "--input", f], { encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const s = JSON.parse(out.stdout);
  assert.deepEqual(s.jueces.sort(), ["a", "b"]);
  assert.deepEqual(s.en_curso_descartadas, ["c"]);
});

test("casos de uso: valido solo si todos sus REQ-C son validos; no evaluado e indeterminado lo impiden", () => {
  const v = validez([juez("a", IDS, { "REQ-C-002": ["Verificable"] }), juez("b", IDS, { "REQ-C-002": ["Verificable"] }), juez("c", IDS)]);
  const r = computeUseCaseValidity(
    [
      { id_uc: "UC-001", nombre: "A", req_ids: ["REQ-C-001"] },
      { id_uc: "UC-002", nombre: "B", req_ids: ["REQ-C-001", "REQ-C-002"] },
      { id_uc: "UC-003", nombre: "C", req_ids: ["REQ-C-003", "REQ-C-999"] },
      { id_uc: "UC-004", nombre: "D", req_ids: [] },
    ],
    v.por_requerimiento,
  );
  assert.equal(r.total, 3);
  assert.equal(r.todos_validos, 1);
  assert.deepEqual(r.sin_trazabilidad, ["UC-004"]);
  assert.equal(r.no_validos_detalle.find((d) => d.id_uc === "UC-002").reqs_no_validos[0].veredicto, "no_valido");
  assert.equal(r.no_validos_detalle.find((d) => d.id_uc === "UC-003").reqs_no_validos[0].veredicto, "no_evaluado");
});

test("casos de uso: sin casos de uso el porcentaje es null", () => {
  assert.equal(computeUseCaseValidity([], []).pct_todos_validos, null);
});
