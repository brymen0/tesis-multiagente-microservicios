// Pruebas de validate-contracts.mjs con datos sinteticos (sin MongoDB).
// Ejecutar: node --test .opencode/tools/architecture/tests/validate-contracts.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSharedTypes, checkCoverage, checkReqTrace, checkMethodSignatures, validate } from "../validate-contracts.mjs";

const spec = (contract, owner, dtos = [], enums = [], methods = [], id = contract) => ({
  service_contract_id: id,
  contract_name: contract,
  interfaces: [{ role: "provider", service_name: owner, methods }, { role: "consumer", service_name: "X", methods: [] }],
  dtos,
  enums,
});
const dto = (name, fields, kind = "DTO") => ({ name, kind, fields: fields.map(([n, t]) => ({ name: n, type: t })) });
const persona = [["nombre", "String"], ["correo", "String"]];

test("mismo DTO y mismo servicio dueno con campos distintos: error", () => {
  const r = checkSharedTypes([
    spec("A", "Clinica", [dto("PersonaDto", persona)]),
    spec("B", "Clinica", [dto("PersonaDto", [...persona, ["expediente", "ExpedienteDto"]])]),
  ]);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /sobra en el segundo: expediente: ExpedienteDto/);
});

test("mismo DTO con tipo de campo o naturaleza distinta: error", () => {
  const r = checkSharedTypes([
    spec("A", "Clinica", [dto("DocDto", [["tipo", "String"]])]),
    spec("B", "Clinica", [dto("DocDto", [["tipo", "TipoDocumento"]], "ENTITY")]),
  ]);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /naturaleza DTO frente a ENTITY/);
});

test("mismo nombre en servicios distintos: solo aviso", () => {
  const r = checkSharedTypes([
    spec("A", "Agenda", [dto("ReporteDto", [["x", "String"]])]),
    spec("B", "Caja", [dto("ReporteDto", [["y", "String"]])]),
  ]);
  assert.equal(r.errors.length, 0);
  assert.equal(r.warnings.length, 1);
});

test("definiciones iguales (en otro orden de campos): sin error; enums distintos: error", () => {
  const ok = checkSharedTypes([
    spec("A", "Clinica", [dto("P", [["a", "String"], ["b", "Integer"]])], [{ name: "E", values: ["x", "y"] }]),
    spec("B", "Clinica", [dto("P", [["b", "Integer"], ["a", "String"]])], [{ name: "E", values: ["y", "x"] }]),
  ]);
  assert.deepEqual(ok.errors, []);
  const mal = checkSharedTypes([
    spec("A", "Clinica", [], [{ name: "E", values: ["x"] }]),
    spec("B", "Clinica", [], [{ name: "E", values: ["x", "z"] }]),
  ]);
  assert.equal(mal.errors.length, 1);
});

// B6: ids de texto UUID; U("C") da un UUID fijo por nombre corto hexadecimal.
const U = (s) => `00000000-0000-4000-8000-${s.toLowerCase().padStart(12, "0")}`;
const contrato = (id, ucs, reqs) => ({ id: U(id), contract_name: id, provider_interface: { use_case_ids: ucs, requirements: reqs } });
const metodo = (uc, reqs) => ({ name: "m", traceability: { use_case_id: uc, requirements: reqs } });

test("cobertura: caso sin metodo, metodo ajeno y requisito sin cubrir", () => {
  const c = contrato("C", ["UC-1", "UC-2"], ["R1", "R2"]);
  const e = checkCoverage(c, spec("C", "S", [], [], [metodo("UC-1", ["R1"]), metodo("UC-9", [])]));
  assert.equal(e.length, 3);
  assert.ok(e.some((x) => x.includes("UC-2") && x.includes("no tiene metodo")));
  assert.ok(e.some((x) => x.includes("UC-9")));
  assert.ok(e.some((x) => x.includes("R2")));
});

test("validate: contrato sin especificacion es error; todo correcto da ok", () => {
  assert.equal(validate({ contracts: [contrato("C", [], [])], specs: [] }).ok, false);
  const c = contrato("C", ["UC-1"], ["R1"]);
  const r = validate({ contracts: [c], specs: [spec("C", "S", [], [], [metodo("UC-1", ["R1"])], U("C"))] });
  assert.equal(r.ok, true);
});

test("requisitos sin traza: solo aviso con metrica de cobertura, nunca error", () => {
  const c = contrato("C", ["UC-1"], ["R1"]);
  const sp = spec("C", "S", [], [], [metodo("UC-1", ["R1"])], U("C"));
  const r = validate({ contracts: [c], specs: [sp], reqs: [{ id: "R1" }, { id: "R2" }, { id: "R3" }] });
  assert.equal(r.ok, true);
  assert.equal(r.reqs.total, 3);
  assert.equal(r.reqs.trazados, 1);
  assert.deepEqual(r.reqs.sin_traza, ["R2", "R3"]);
  assert.ok(r.warnings.some((w) => w.includes("R2") && w.includes("R3")));
});

test("requisitos: sin huecos no avisa; sin lista de requisitos no calcula metrica", () => {
  const sp = spec("C", "S", [], [], [metodo("UC-1", ["R1"])], U("C"));
  const t = checkReqTrace([{ id: "R1" }], [sp]);
  assert.equal(t.warnings.length, 0);
  assert.equal(t.metric.cobertura, 1);
  const c = contrato("C", ["UC-1"], ["R1"]);
  assert.equal(validate({ contracts: [c], specs: [sp] }).reqs, undefined);
});

test('D-028: consulta sin caso inbound; cobertura, dueño y requisito obligatorios', () => {
  const contract = { id:U('C'),contract_name:'ReportsToInventory',data_dependency_ids:['D'],provider_interface:{service_name:'Inventory',use_case_ids:[],requirements:[]},consumer_interface:{service_name:'Reports'} };
  const query = {name:'consultarEquipo',traceability:{use_case_id:null,data_dependency_ids:['D'],requirements:['Q']}};
  const data = {contracts:[contract],specs:[spec('ReportsToInventory','Inventory',[],[],[query],U('C'))],phase3:{phase3_grouping:[{group_id:'A',service_name:'Reports'},{group_id:'B',service_name:'Inventory'}]},phase4:{phase4_data_dependencies:[{dependency_id:'D',scope:'cross',consumer_group:'A',owner_group:'B',evidence:{req_id:'Q'}}]}};
  assert.equal(validate(data).ok,true);
  for (const mutate of [d=>d.specs[0].interfaces[0].methods=[],d=>d.contracts[0].provider_interface.service_name='Wrong',d=>d.specs[0].interfaces[0].methods[0].traceability.requirements=[],d=>d.specs[0].interfaces[0].methods[0].traceability.use_case_id='Foreign',d=>d.contracts[0].data_dependency_ids=[],d=>d.contracts[0].data_dependency_ids.push('Foreign')]) {
    const changed=structuredClone(data);mutate(changed);assert.equal(validate(changed).ok,false);
  }
});

const firma = (name, ret, params = [["id", "String"]]) => ({ name, return_type: ret, parameters: params.map(([n, t]) => ({ name: n, type: t })) });

test("mismo metodo y mismo servicio con otro retorno en otro contrato: error", () => {
  const errors = checkMethodSignatures([
    spec("GatewayToCatalogo", "Catalogo", [], [], [firma("buscarLibro", "LibroDto")]),
    spec("PrestamosToCatalogo", "Catalogo", [], [], [firma("buscarLibro", "LibroPrestamoDto")]),
  ]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /buscarLibro.*LibroDto.*LibroPrestamoDto/);
});

test("misma firma, o mismo nombre en servicios distintos: sin error", () => {
  assert.equal(checkMethodSignatures([
    spec("A", "Catalogo", [], [], [firma("buscarLibro", "LibroDto")]),
    spec("B", "Catalogo", [], [], [firma("buscarLibro", "LibroDto")]),
    spec("C", "Socios", [], [], [firma("buscarLibro", "OtroDto")]),
  ]).length, 0);
});

test("distintos parametros con el mismo nombre de metodo: error", () => {
  assert.equal(checkMethodSignatures([
    spec("A", "Catalogo", [], [], [firma("buscarLibro", "LibroDto", [["id", "String"]])]),
    spec("B", "Catalogo", [], [], [firma("buscarLibro", "LibroDto", [["isbn", "String"]])]),
  ]).length, 1);
});

test('delivery: una dependencia entregada en la invocacion no exige contrato de consulta y lo rechaza si lo hay', () => {
  const phase3 = { phase3_grouping: [{ group_id: 'A', service_name: 'Reports' }, { group_id: 'B', service_name: 'Inventory' }] };
  const dep = (delivery) => ({ dependency_id: 'D', scope: 'cross', consumer_group: 'A', owner_group: 'B', delivery, evidence: { req_id: 'Q' } });
  // Sin contrato de consulta: valido cuando se entrega en la invocacion.
  assert.equal(validate({ contracts: [], specs: [], phase3, phase4: { phase4_data_dependencies: [dep('invocation')] } }).ok, true);
  // Con delivery query, el mismo caso exige un contrato.
  assert.equal(validate({ contracts: [], specs: [], phase3, phase4: { phase4_data_dependencies: [dep('query')] } }).ok, false);
  // Un contrato de consulta para una dependencia entregada en la invocacion es un error.
  const contract = { id: U('C'), contract_name: 'ReportsToInventory', data_dependency_ids: ['D'], provider_interface: { service_name: 'Inventory', use_case_ids: [], requirements: [] }, consumer_interface: { service_name: 'Reports' } };
  const query = { name: 'consultarEquipo', traceability: { use_case_id: null, data_dependency_ids: ['D'], requirements: ['Q'] } };
  assert.equal(validate({ contracts: [contract], specs: [spec('ReportsToInventory', 'Inventory', [], [], [query], U('C'))], phase3, phase4: { phase4_data_dependencies: [dep('invocation')] } }).ok, false);
});

test("B6: id de contrato o service_contract_id que no es UUID de texto es error", () => {
  const c = contrato("C", ["UC-1"], ["R1"]);
  const ok = validate({ contracts: [c], specs: [spec("C", "S", [], [], [metodo("UC-1", ["R1"])], U("C"))] });
  assert.equal(ok.ok, true, ok.errors.join("\n"));
  const corrupto = "\ufffd2\u00dc\ufffdjC\ufffd\ufffd";   // bytes de UUID().toString(), como en la corrida de prueba
  const r = validate({ contracts: [{ ...c, id: corrupto }], specs: [spec("C", "S", [], [], [metodo("UC-1", ["R1"])], corrupto)] });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes("id no es un UUID")));
  assert.ok(r.errors.some((e) => e.includes("service_contract_id no es un UUID")));
});

test("B3: un requisito que solo está en el catálogo por servicio no se avisa como sin traza", () => {
  const sp = spec("C", "S", [], [], [metodo("UC-1", ["R1"])], U("C"));
  const catalogs = [{ operations: [{ operation_id: "EXEC:UC-2", requirements: ["R2"] }], external_ports: [{ methods: [{ operation_id: "OUT:UC-3/EXT-001", requirements: ["R3"] }] }] }];
  const t = checkReqTrace([{ id: "R1" }, { id: "R2" }, { id: "R3" }, { id: "R4" }], [sp], catalogs);
  assert.deepEqual(t.metric.sin_traza, ["R4"]);
  assert.deepEqual(t.metric.solo_catalogo, ["R2", "R3"]);
  assert.equal(t.metric.trazados, 3);
  assert.ok(t.warnings[0].includes("R4") && !t.warnings[0].includes("R2"));
});
