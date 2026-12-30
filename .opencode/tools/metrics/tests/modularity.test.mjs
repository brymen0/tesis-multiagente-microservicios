// Pruebas de la seleccion de la corrida de clustering en modularity.mjs (sin MongoDB).
// Ejecutar: node --test .opencode/tools/metrics/tests/modularity.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { pickClusteringRun } from "../modularity.mjs";

const runs = [
  { run: 1, strategy: "clustering" },
  { run: 3, strategy: "areas" },
  { run: 2, strategy: "clustering" },
];

test("usa la corrida indicada por source_run de la Fase 3", () => {
  assert.equal(pickClusteringRun({ source_run: 2 }, runs).run, 2);
  assert.equal(pickClusteringRun({ source_run: 1 }, runs).strategy, "clustering");
});

test("sin source_run usa la mas reciente", () => {
  assert.equal(pickClusteringRun({}, runs).run, 3);
  assert.equal(pickClusteringRun(null, runs).run, 3);
});

test("si source_run no existe entre las corridas usa la mas reciente", () => {
  assert.equal(pickClusteringRun({ source_run: 9 }, runs).run, 3);
});

test("sin corridas devuelve null", () => {
  assert.equal(pickClusteringRun({ source_run: 1 }, []), null);
  assert.equal(pickClusteringRun(null, null), null);
});

// ARQ-01: los contratos publicos (consumidor = Gateway) no cuentan como acoplamiento entre servicios.
import { computeCbm } from "../modularity.mjs";

test("CBM ignora los contratos publicos GatewayTo<Servicio>", () => {
  const contrato = (kind, consumer, provider) => ({
    contract_service: { name: `${consumer}To${provider}`, kind, participants: [{ name: consumer, role: "consumer" }, { name: provider, role: "provider" }] },
  });
  const sa = {
    service_architecture: [
      contrato("inter_service", "FacturacionService", "AgendaService"),
      contrato("public", "Gateway", "AgendaService"),
      contrato("public", "Gateway", "FacturacionService"),
    ],
  };
  const { cbm, names } = computeCbm(sa);
  assert.deepEqual(names.sort(), ["AgendaService", "FacturacionService"]);
  assert.equal(cbm.FacturacionService, 1);
  assert.equal(cbm.AgendaService, 0);
  assert.equal(cbm.Gateway, undefined);
});

// MET-11: Q de Newman sobre el grafo completo (include + extend + flow).
import { edgesFromAssociations, latestRunByStrategy, newmanQ, qForGroups } from "../modularity.mjs";

const grupos = (obj) => new Map(Object.entries(obj));

test("Q: dos triangulos unidos por una arista valen 5/14 (ejemplo clasico de Newman)", () => {
  const g = grupos({ a: 1, b: 1, c: 1, d: 2, e: 2, f: 2 });
  const edges = [["a", "b"], ["a", "c"], ["b", "c"], ["d", "e"], ["d", "f"], ["e", "f"], ["c", "d"]];
  const r = newmanQ(g, edges);
  assert.ok(Math.abs(r.q - 5 / 14) < 1e-12);
  assert.equal(r.edges, 7);
  assert.equal(r.cross, 1);
});

test("Q: un solo grupo vale 0 y sin aristas vale 0", () => {
  const g = grupos({ a: 1, b: 1, c: 1 });
  assert.ok(Math.abs(newmanQ(g, [["a", "b"], ["b", "c"]]).q) < 1e-12);
  assert.equal(newmanQ(g, []).q, 0);
});

test("Q: una relacion repetida entre el mismo par pesa el doble y los lazos o UC desconocidos se ignoran", () => {
  const g = grupos({ a: 1, b: 1, c: 2, d: 2 });
  const una = newmanQ(g, [["a", "b"], ["c", "d"], ["b", "c"]]);
  const doble = newmanQ(g, [["a", "b"], ["c", "d"], ["b", "c"], ["b", "c"]]);
  assert.equal(doble.edges, 4);
  assert.equal(doble.cross, 2);
  assert.ok(doble.q < una.q);
  assert.equal(newmanQ(g, [["a", "a"], ["a", "zzz"]]).edges, 0);
});

test("aristas: include/extend forman el grafo UML, flow el de datos y completo suma ambos", () => {
  const e = edgesFromAssociations([
    { source_uc: "UC-1", target_uc: "UC-2", type: "include" },
    { source_uc: "UC-2", target_uc: "UC-3", type: "extend" },
    { source_uc: "UC-1", target_uc: "UC-3", type: "flow" },
    { source_uc: "UC-1", target_uc: "UC-3", type: "flow" },
    { source_uc: null, target_uc: "UC-3", type: "flow" },
  ]);
  assert.equal(e.uml.length, 2);
  assert.equal(e.flow.length, 2);
  assert.equal(e.full.length, 4);
});

test("qForGroups: una particion que respeta las relaciones de datos obtiene mas Q completa que una que las corta", () => {
  const assocs = [
    { source_uc: "A1", target_uc: "A2", type: "include" },
    { source_uc: "B1", target_uc: "B2", type: "include" },
    { source_uc: "A1", target_uc: "A2", type: "flow" },
    { source_uc: "B1", target_uc: "B2", type: "flow" },
    { source_uc: "A2", target_uc: "B1", type: "flow" },
  ];
  const sets = edgesFromAssociations(assocs);
  const buena = qForGroups([{ group_id: "G1", use_case_ids: ["A1", "A2"] }, { group_id: "G2", use_case_ids: ["B1", "B2"] }], sets);
  const mala = qForGroups([{ group_id: "G1", use_case_ids: ["A1", "B1"] }, { group_id: "G2", use_case_ids: ["A2", "B2"] }], sets);
  assert.ok(buena.full.q > mala.full.q);
  assert.equal(buena.full.cross, 1);
  assert.equal(buena.n_groups, 2);
});

test("latestRunByStrategy toma la corrida mas reciente de cada estrategia", () => {
  const r = latestRunByStrategy([
    { run: 1, strategy: "areas" },
    { run: 4, strategy: "clustering" },
    { run: 3, strategy: "areas" },
    { run: 2, strategy: "clustering" },
  ]);
  assert.equal(r.areas.run, 3);
  assert.equal(r.clustering.run, 4);
});

// Referencia con particiones aleatorias (OE3).
import { randomBaseline, seededRandom } from "../modularity.mjs";

test("seededRandom: misma semilla da la misma secuencia y distinta semilla otra", () => {
  const a = seededRandom(7);
  const b = seededRandom(7);
  const c = seededRandom(8);
  const xs = [a(), a(), a()];
  assert.deepEqual(xs, [b(), b(), b()]);
  assert.notDeepEqual(xs, [c(), c(), c()]);
  assert.ok(xs.every((x) => x >= 0 && x < 1));
});

function grafoDeDosBloques() {
  const ids = (p) => Array.from({ length: 6 }, (_, i) => `${p}${i}`);
  const A = ids("A");
  const B = ids("B");
  const assocs = [];
  for (const blk of [A, B]) for (let i = 0; i < 6; i += 1) for (let j = i + 1; j < 6; j += 1) assocs.push({ source_uc: blk[i], target_uc: blk[j], type: "include" });
  assocs.push({ source_uc: "A0", target_uc: "B0", type: "flow" });
  return { A, B, sets: edgesFromAssociations(assocs) };
}

test("azar: es reproducible con la misma semilla", () => {
  const { A, B, sets } = grafoDeDosBloques();
  const groups = [{ group_id: "G1", use_case_ids: A }, { group_id: "G2", use_case_ids: B }];
  const r1 = randomBaseline(groups, sets, { n: 300, seed: 3 });
  const r2 = randomBaseline(groups, sets, { n: 300, seed: 3 });
  assert.deepEqual(r1, r2);
  assert.equal(r1.n, 300);
  assert.deepEqual(r1.sizes, [6, 6]);
});

test("azar: la particion que respeta los bloques supera al azar (p chico) y una particion al azar no", () => {
  const { A, B, sets } = grafoDeDosBloques();
  const buena = [{ group_id: "G1", use_case_ids: A }, { group_id: "G2", use_case_ids: B }];
  const r = randomBaseline(buena, sets, { n: 500, seed: 1 });
  assert.ok(r.full.observed > r.full.max);
  assert.ok(r.full.p < 0.01);
  assert.ok(r.full.z > 3);
  assert.ok(r.full.mean < 0.1);
  // Mezcla fija de los mismos UC: no hay estructura, asi que no debe parecer significativa.
  const mezcla = [{ group_id: "G1", use_case_ids: ["A0", "B1", "A2", "B3", "A4", "B5"] }, { group_id: "G2", use_case_ids: ["B0", "A1", "B2", "A3", "B4", "A5"] }];
  const m = randomBaseline(mezcla, sets, { n: 500, seed: 1 });
  assert.ok(m.full.p > 0.5);
});

test("azar: conserva los tamanos de grupo y no inventa ni pierde casos de uso", () => {
  const { A, B, sets } = grafoDeDosBloques();
  const groups = [{ group_id: "G1", use_case_ids: A.slice(0, 4) }, { group_id: "G2", use_case_ids: [...A.slice(4), ...B] }];
  const r = randomBaseline(groups, sets, { n: 50, seed: 5 });
  assert.deepEqual(r.sizes, [4, 8]);
});

// Ciclos de dependencia entre servicios.
import { dependencyCycles } from "../modularity.mjs";

const contratos = (pares, kind = "inter_service") => ({
  service_architecture: pares.map(([c, p]) => ({
    contract_service: { name: `${c}To${p}`, kind, participants: [{ name: c, role: "consumer" }, { name: p, role: "provider" }] },
  })),
});

test("ciclos: una cadena sin retorno no tiene ciclos", () => {
  const r = dependencyCycles(contratos([["A", "B"], ["B", "C"], ["A", "C"]]));
  assert.equal(r.cycles, 0);
  assert.equal(r.services, 3);
  assert.equal(r.dependencies, 3);
});

test("ciclos: dependencia mutua entre dos servicios es un ciclo", () => {
  const r = dependencyCycles(contratos([["A", "B"], ["B", "A"], ["C", "A"]]));
  assert.equal(r.cycles, 1);
  assert.deepEqual(r.groups, [["A", "B"]]);
  assert.equal(r.services_in_cycles, 2);
});

test("ciclos: un ciclo de tres servicios es una sola componente y dos ciclos separados son dos", () => {
  assert.deepEqual(dependencyCycles(contratos([["A", "B"], ["B", "C"], ["C", "A"]])).groups, [["A", "B", "C"]]);
  const dos = dependencyCycles(contratos([["A", "B"], ["B", "A"], ["C", "D"], ["D", "C"], ["B", "C"]]));
  assert.equal(dos.cycles, 2);
});

test("ciclos: los contratos publicos del gateway, los lazos y la entrada vacia no cuentan", () => {
  const sa = contratos([["A", "B"]]);
  sa.service_architecture.push(...contratos([["Gateway", "A"], ["A", "Gateway"]], "public").service_architecture);
  sa.service_architecture.push(...contratos([["B", "B"]]).service_architecture);
  assert.equal(dependencyCycles(sa).cycles, 0);
  assert.equal(dependencyCycles(null).cycles, 0);
  assert.equal(dependencyCycles({ service_architecture: [] }).services, 0);
});

import { cyclesFromPairs, partitionCycles } from "../modularity.mjs";

test("partitionCycles: lleva las relaciones de casos al nivel de servicio y detecta ciclos sin contratos", () => {
  const groups = [
    { group_id: "G1", service_name: "PedidosService", use_case_ids: ["U1", "U2"] },
    { group_id: "G2", area: "Pagos", use_case_ids: ["U3"] },
    { group_id: "G3", use_case_ids: ["U4"] },
  ];
  // U1 -> U3 (Pedidos depende de Pagos), U3 -> U2 (Pagos depende de Pedidos): ciclo; U1 -> U2 es interna.
  const r = partitionCycles(groups, [["U1", "U3"], ["U3", "U2"], ["U1", "U2"], ["U4", "U1"]]);
  assert.equal(r.cycles, 1);
  assert.deepEqual(r.groups, [["Pagos", "PedidosService"]]);
  assert.equal(r.dependencies, 3, "Pedidos→Pagos, Pagos→Pedidos y G3→Pedidos; la interna no cuenta");
  assert.equal(partitionCycles(groups, [["U1", "U3"], ["U4", "U3"]]).cycles, 0);
});

test("cyclesFromPairs ignora pares incompletos y lazos", () => {
  assert.deepEqual(cyclesFromPairs([["A", null], ["A", "A"], [undefined, "B"]]), { services: 0, dependencies: 0, cycles: 0, groups: [], services_in_cycles: 0 });
});

import { sizesAndNed } from "../modularity.mjs";

test("sizesAndNed: tamaños ordenados y fracción de casos en grupos dentro del rango", () => {
  const groups = [{ use_case_ids: ["a", "b"] }, { use_case_ids: ["c", "d", "e", "f", "g"] }, { use_case_ids: Array.from({ length: 11 }, (_, i) => `x${i}`) }];
  const r = sizesAndNed(groups);
  assert.deepEqual(r.sizes, [11, 5, 2]);
  assert.equal(r.ned, 0.2778, "solo los 5 del grupo de 5 están en [5, 10]: 5/18");
  assert.deepEqual(r.ned_range, [5, 10]);
  assert.equal(sizesAndNed([]).ned, null);
});
