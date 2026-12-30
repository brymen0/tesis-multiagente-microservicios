// Pruebas de render-views.mjs con datos locales (sin MongoDB).
// Ejecutar: node --test .opencode/tools/views/tests/render-views.test.mjs
//
// Dominio genérico de matrícula: dos áreas, dos servicios, un contrato entre servicios, uno público y una secuencia.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { architectureViews, esc, layout, LIMITS, measure, optimizeOrder, orderCost, participantsView, render, slug, toSvg, useCaseViews, wrap, flatten } from "../render-views.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "render-views.mjs");

// El fixture tiene 4 casos: con el umbral normal saldría un solo diagrama completo. Se baja para probar las vistas por área.
LIMITS.maxUseCasesSingleView = 2;

function fixture() {
  return {
    model: {
      actors: [
        { id_actor: "ACT-001", nombre: "Estudiante", tipo: "humano" },
        { id_actor: "ACT-002", nombre: "Temporizador", tipo: "disparador_interno" },
        { id_actor: "ACT-003", nombre: "Banco", tipo: "sistema_externo" },
      ],
      system_boundary: "Sistema de Matrícula",
      areas: [{ nombre: "Matrícula" }, { nombre: "Pagos" }],
      use_cases: [
        { id_uc: "UC-001", nombre: "Matricular estudiante", area: "Matrícula" },
        { id_uc: "UC-002", nombre: "Validar prerrequisitos", area: "Matrícula" },
        { id_uc: "UC-003", nombre: "Generar orden de pago", area: "Pagos" },
        { id_uc: "UC-004", nombre: "Recordar pago pendiente", area: "Pagos", descripcion: "Recuerda el pago tres días antes del vencimiento." },
      ],
      relationships: [
        { type: "ASSOCIATION", source_id: "ACT-001", target_id: "UC-001" },
        { type: "ASSOCIATION", source_id: "ACT-002", target_id: "UC-004" },
        { type: "ASSOCIATION", source_id: "ACT-003", target_id: "UC-003" },
        { type: "INCLUDE", source_id: "UC-001", target_id: "UC-002", condition: null },
        { type: "EXTEND", source_id: "UC-003", target_id: "UC-001", condition: "cuando la matrícula tenga costo" },
      ],
    },
    phase3: {
      phase3_grouping: [
        { group_id: "GRP-1", service_name: "MatriculaService", use_case_ids: ["UC-001", "UC-002"] },
        { group_id: "GRP-2", service_name: "PagosService", use_case_ids: ["UC-003", "UC-004"] },
      ],
    },
    phase4: {
      phase4_associations: [
        { source_uc: "UC-001", target_uc: "UC-002", type: "include", scope: "internal", source_group: "GRP-1", target_group: "GRP-1" },
        { source_uc: "UC-001", target_uc: "UC-003", type: "extend", scope: "cross", source_group: "GRP-1", target_group: "GRP-2" },
      ],
      phase4_data_dependencies: [{ consumer_uc: "UC-004", related_uc: "UC-001", entity: "Matricula", consumer_group: "GRP-2", owner_group: "GRP-1", scope: "cross" }],
    },
    architecture: {
      service_architecture: [
        { contract_service: { name: "MatriculaServiceToPagosService", kind: "inter_service", participants: [{ id: "GRP-1", name: "MatriculaService", role: "consumer" }, { id: "GRP-2", name: "PagosService", role: "provider" }] } },
        { contract_service: { name: "GatewayToMatriculaService", kind: "public", participants: [{ id: "GATEWAY", name: "Gateway", role: "consumer" }, { id: "GRP-1", name: "MatriculaService", role: "provider" }] } },
      ],
    },
    specs: [
      {
        contract_name: "MatriculaServiceToPagosService",
        interfaces: [
          { interface_id: "IF-1", interface_name: "PagosProvider", role: "provider", methods: [{ name: "generarOrdenPago", parameters: [{ name: "req", type: "OrdenDto" }], return_type: "OrdenDto" }] },
          { interface_id: "IF-2", interface_name: "MatriculaConsumer", role: "consumer", methods: [] },
        ],
        dtos: [{ dto_id: "DTO-1", name: "OrdenDto", kind: "DTO", fields: [{ name: "monto", type: "Decimal" }] }],
        enums: [],
        relationships: [{ relation_id: "R1", type: "DEPENDENCY", source_id: "IF-1", target_id: "DTO-1", label: "uses" }],
      },
      {
        contract_name: "GatewayToMatriculaService",
        interfaces: [{ interface_id: "IF-1", interface_name: "MatriculaProvider", role: "provider", methods: [{ name: "matricular", parameters: [], return_type: "void" }, { name: "consultar", parameters: [], return_type: "void" }] }],
        dtos: [],
        enums: [],
        relationships: [],
      },
    ],
    sequence: {
      sequences: [
        {
          use_case_id: "UC-001",
          title: "Matricular estudiante",
          service_name: "MatriculaService",
          contracts: [{ contract_name: "GatewayToMatriculaService", role: "provider" }],
          participants: [{ alias: "GW", name: "Gateway" }, { alias: "MAT", name: "MatriculaProvider" }, { alias: "PAG", name: "PagosProvider" }],
          steps: [
            { type: "message", from: "GW", to: "MAT", kind: "sync", label: "matricular(): void" },
            { type: "fragment", operator: "opt", operands: [{ guard: "cuando la matrícula tenga costo", steps: [
              { type: "message", from: "MAT", to: "PAG", kind: "sync", label: "generarOrdenPago(req: OrdenDto): OrdenDto" },
              { type: "message", from: "PAG", to: "MAT", kind: "reply", label: "OrdenDto" },
            ] }] },
            { type: "message", from: "MAT", to: "GW", kind: "reply", label: "void" },
          ],
        },
      ],
    },
  };
}

test("wrap, slug y esc", () => {
  assert.deepEqual(wrap("Registrar la orden de pago de la matrícula", 18), ["Registrar la orden", "de pago de la", "matrícula"]);
  assert.equal(slug("Préstamos y Devoluciones"), "prestamos-y-devoluciones");
  assert.equal(esc('<a & "b">'), "&lt;a &amp; &quot;b&quot;&gt;");
});

test("useCaseViews: el rectángulo es el sistema, el tiempo va como nota y el sistema externo como «actor»", () => {
  const views = useCaseViews(fixture().model);
  assert.deepEqual(views.map((v) => v.file), ["casos-de-uso/00-areas.svg", "casos-de-uso/01-matricula.svg", "casos-de-uso/02-pagos.svg"]);
  assert.equal(views[0].groups[0].title, "Sistema de Matrícula");
  assert.ok(views[0].nodes.every((n) => n.id !== "A-ACT-002"), "el temporizador no es actor en la vista de áreas");
  assert.equal(views[0].nodes.find((n) => n.id === "AR-matricula").kind, "package");
  const pagos = views[2];
  assert.ok(!pagos.nodes.some((n) => n.id === "A-ACT-002"));
  const note = pagos.nodes.find((n) => n.id === "NOTE-UC-004");
  assert.equal(note.kind, "note");
  assert.match(note.lines.join(" "), /Evento de tiempo: Recuerda el pago/);
  assert.equal(pagos.nodes.find((n) => n.id === "A-ACT-003").kind, "actorbox");
  assert.equal(pagos.routing, "POLYLINE");
  const m = views[1];
  assert.equal(m.groups[0].title, "Sistema de Matrícula");
  assert.deepEqual(m.groups[0].members, ["UC-001", "UC-002"]);
  const actor = m.nodes.find((n) => n.id === "A-ACT-001");
  assert.equal(actor.layoutOptions["elk.layered.layering.layerConstraint"], "FIRST_SEPARATE");
  // El extend lo posee el extensor (UC-003, área Pagos): se dibuja solo en Pagos, con UC-001 como referencia.
  assert.ok(!m.nodes.some((n) => n.id === "UC-003"), "la relación no se repite en el área del caso base");
  assert.ok(m.edges.some((e) => e.kind === "include" && e.sources[0] === "UC-001" && e.targets[0] === "UC-002"));
  const ghost = pagos.nodes.find((n) => n.id === "UC-001");
  assert.equal(ghost.kind, "ghost", "el caso de otra área aparece como referencia");
  assert.match(pagos.notes.join(" "), /UC-003 extiende UC-001: cuando la matrícula tenga costo/);
  const ext = pagos.edges.find((e) => e.kind === "extend");
  assert.equal(ext.labels[0].text, "«extend» (1)");
  assert.equal(ext.reversed, true, "se dispone base → extensor y se dibuja del extensor al base");
  assert.deepEqual([ext.sources[0], ext.targets[0]], ["UC-001", "UC-003"]);
  assert.ok(!views.some((v) => v.deferKinds), "sin arcos");
});

test("useCaseViews parte un área que supera el máximo de casos", () => {
  const model = fixture().model;
  model.use_cases = Array.from({ length: 20 }, (_, i) => ({ id_uc: `UC-${100 + i}`, nombre: `Caso ${i}`, area: "Matrícula" }));
  model.relationships = [];
  const files = useCaseViews(model).map((v) => v.file);
  assert.ok(files.includes("casos-de-uso/01-matricula-parte-1.svg") && files.includes("casos-de-uso/01-matricula-parte-2.svg"));
});

test("architectureViews: general con métodos públicos, servicio como casos de uso UML, contrato como clases sin interfaz vacía", () => {
  const views = architectureViews(fixture());
  const files = views.map((v) => v.file);
  assert.ok(files.includes("arquitectura/00-resumen-dependencias.svg"));
  assert.ok(files.includes("arquitectura/01-soaml-arquitectura-de-servicios.svg"));
  assert.ok(files.includes("arquitectura/participantes/01-matriculaservice.svg"), "un diagrama por participante");
  assert.ok(files.includes("arquitectura/participantes/03-gateway.svg"));
  assert.ok(!files.some((f) => f.includes("contratos-publicos")), "los contratos públicos no tienen vista propia");
  assert.ok(files.includes("arquitectura/secuencias/uc-001-matricular-estudiante.svg"));
  assert.ok(files.includes("arquitectura/servicios/01-matriculaservice.svg"));
  assert.ok(files.includes("arquitectura/contratos/matriculaservicetopagosservice.svg"));
  const soaml = views.find((v) => v.file === "arquitectura/01-soaml-arquitectura-de-servicios.svg");
  assert.equal(soaml.groups[0].stereotype, "«ServicesArchitecture»");
  assert.equal(soaml.groups[0].kind, "collaboration", "la arquitectura de servicios es una colaboración (elipse)");
  assert.ok(soaml.nodes.some((n) => n.kind === "part" && n.title === "matricula : MatriculaService"), "partes «nombre : Tipo»");
  assert.deepEqual(soaml.nodes.find((n) => n.kind === "contract").lines, [": MatriculaService", "ToPagosService"]);
  assert.deepEqual(soaml.edges.map((e) => e.labels[0].text).sort(), ["consumer", "provider"]);
  const general = views.find((v) => v.file === "arquitectura/00-resumen-dependencias.svg");
  assert.match(general.nodes.find((n) => n.id === "GRP-1").lines.join(" "), /2 métodos públicos/);
  assert.equal(general.edges.length, 1, "el contrato público no se dibuja como línea");
  assert.equal(general.edges[0].labels[0].text, "1 método");
  const pagos = views.find((v) => v.file === "arquitectura/servicios/02-pagosservice.svg");
  assert.deepEqual(pagos.notes, [], "sin texto explicativo");
  assert.equal(pagos.title, "Servicio PagosService: casos de uso");
  const ext = pagos.edges.find((e) => e.kind === "extend");
  assert.equal(ext.labels[0].text, "«extend»");
  assert.equal(ext.reversed, true);
  assert.equal(pagos.nodes.find((n) => n.id === "UC-001").kind, "ghost", "el caso de otro servicio va como referencia");
  const matricula = views.find((v) => v.file === "arquitectura/servicios/01-matriculaservice.svg");
  assert.ok(!matricula.edges.some((e) => e.kind === "extend"), "el extend se dibuja solo en el servicio del extensor");
  const contrato = views.find((v) => v.file === "arquitectura/contratos/matriculaservicetopagosservice.svg");
  assert.deepEqual(contrato.nodes.find((n) => n.id === "IF-1").members, ["+ generarOrdenPago(req: OrdenDto): OrdenDto"]);
  assert.deepEqual(contrato.nodes.find((n) => n.id === "IF-1").header, ["«interface»", "«Provider»", "PagosProvider"]);
  assert.deepEqual(contrato.nodes.find((n) => n.id === "DTO-1").header, ["«dataType»", "OrdenDto"]);
  assert.equal(contrato.edges[0].labels[0].text, "«use»");
  assert.deepEqual(contrato.notes, []);
  assert.ok(!contrato.nodes.some((n) => n.kind === "servicecontract"), "el ServiceContract va en su propia vista");
  const scv = views.find((v) => v.file === "arquitectura/03-soaml-contratos.svg");
  assert.ok(scv, "vista con todos los ServiceContract");
  assert.match(scv.svg, />«ServiceContract»</);
  assert.match(scv.svg, />MatriculaServiceToPagosService</);
  assert.match(scv.svg, />provider : PagosProvider</);
  assert.match(scv.svg, />consumer</, "consumidor sin callbacks: rol sin tipo");
  assert.ok(scv.svg.indexOf("MatriculaServiceToPagosService") < scv.svg.indexOf("GatewayToMatriculaService"), "los públicos van al final");
  assert.ok(!contrato.nodes.some((n) => n.kind === "class" && n.header.includes("«Consumer»") && !n.members.length), "sin interfaz de consumidor vacía");
});

test("layout, measure y toSvg producen un SVG válido sin superposiciones", async () => {
  const v = useCaseViews(fixture().model)[2];
  const g = await layout(v);
  const m = measure(g);
  assert.equal(m.overlaps, 0);
  assert.equal(m.nodes, v.nodes.length);
  const svg = toSvg(g, v);
  assert.match(svg, /^<\?xml/);
  assert.match(svg, /<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.match(svg, /UC-001 Matricular/);
  assert.match(svg, /Condiciones de «extend»/);
  assert.ok(!/ C[\d.]+,[\d.]+ /.test(svg), "sin curvas");
  assert.equal((svg.match(/<svg/g) || []).length, 1);
});

test("render escribe archivos e informa avisos; CLI con --input", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vistas-"));
  const report = await render(useCaseViews(fixture().model), join(dir, "a"));
  assert.equal(report.length, 3);
  assert.ok(existsSync(join(dir, "a", "casos-de-uso", "01-matricula.svg")));
  const file = join(dir, "fx.json");
  writeFileSync(file, JSON.stringify(fixture()));
  const out = join(dir, "b");
  const p = spawnSync(process.execPath, [script, "--input", file, "--views", "todo", "--out", out], { encoding: "utf8" });
  assert.equal(p.status, 0, p.stderr);
  const summary = JSON.parse(readFileSync(join(out, "informe-vistas-todo.json"), "utf8"));
  assert.equal(summary.ok, true);
  assert.ok(summary.views >= 7);
  const bad = spawnSync(process.execPath, [script, "--input", file, "--views", "otra", "--out", out], { encoding: "utf8" });
  assert.equal(bad.status, 2);
});

test("arquitectura sin Fase 3 informa el error", () => {
  const dir = mkdtempSync(join(tmpdir(), "vistas-"));
  const fx = fixture();
  delete fx.phase3;
  const file = join(dir, "fx.json");
  writeFileSync(file, JSON.stringify(fx));
  const p = spawnSync(process.execPath, [script, "--input", file, "--views", "arquitectura", "--out", join(dir, "o")], { encoding: "utf8" });
  assert.equal(p.status, 1);
  assert.match(p.stdout, /No hay Fase 3/);
});

test("orderCost cuenta cruces de actores y arcos entrelazados; optimizeOrder no empeora el costo", () => {
  const edges = [
    { id: "a1", sources: ["A1"], targets: ["U3"] },
    { id: "a2", sources: ["A2"], targets: ["U1"] },
    { id: "r1", sources: ["U1"], targets: ["U3"] },
    { id: "r2", sources: ["U2"], targets: ["U4"] },
  ];
  const deferred = new Set(["r1", "r2"]);
  const base = orderCost(["A1", "A2"], ["U1", "U2", "U3", "U4"], edges, deferred);
  assert.ok(base >= 1 + 2, "un cruce de actores y un par de arcos entrelazados");
  const opt = optimizeOrder(["A1", "A2"], ["U1", "U2", "U3", "U4"], edges, deferred);
  assert.ok(opt.cost <= base);
  assert.equal(opt.cost, orderCost(opt.left, opt.column, edges, deferred));
});

test("include y extend van al lado del caso base, en línea recta, sin pisar casos", async () => {
  const views = useCaseViews(fixture().model);
  for (const v of [views[1], views[2]]) {
    const g = await layout(v);
    assert.ok(!g.edges.some((e) => e.custom), "sin arcos");
    assert.equal(measure(g, v).edges_over_nodes, 0);
    const pos = new Map(flatten(g).map((n) => [n.id, n]));
    for (const e of v.edges.filter((x) => x.kind === "include" || x.kind === "extend")) {
      const [a, b] = [pos.get(e.sources[0]), pos.get(e.targets[0])];
      if (a.kind === "ghost" || b.kind === "ghost") assert.ok((a.kind === "ghost" ? a : b).ax > (a.kind === "ghost" ? b : a).ax, "la referencia de otra área va a la derecha");
      else assert.ok(a.ax < b.ax, `${e.sources[0]} queda a la izquierda de ${e.targets[0]}`);
    }
  }
});

test("useCaseViews con pocos casos dibuja un solo diagrama completo, sin vista de áreas", () => {
  const prev = LIMITS.maxUseCasesSingleView;
  LIMITS.maxUseCasesSingleView = 16;
  try {
    const views = useCaseViews(fixture().model);
    assert.deepEqual(views.map((v) => v.file), ["casos-de-uso/00-modelo-completo.svg"]);
    assert.deepEqual(views[0].groups[0].members, ["UC-001", "UC-002", "UC-003", "UC-004"]);
    assert.ok(!views[0].nodes.some((n) => n.kind === "ghost"), "todos los casos están en la vista");
    assert.ok(views[0].nodes.some((n) => n.id === "NOTE-UC-004"));
  } finally {
    LIMITS.maxUseCasesSingleView = prev;
  }
});

test("participantsView: un diagrama por participante, puertos con tipo, bola en «Service» y enchufe en «Request»", () => {
  const fx = fixture();
  const contracts = fx.architecture.service_architecture.map((c) => c.contract_service);
  const svcName = new Map(fx.phase3.phase3_grouping.map((g) => [g.group_id, g.service_name]));
  const vs = participantsView(contracts, fx.specs, svcName, fx.phase3.phase3_grouping);
  assert.deepEqual(vs.map((v) => v.file), ["arquitectura/participantes/01-matriculaservice.svg", "arquitectura/participantes/02-pagosservice.svg", "arquitectura/participantes/03-gateway.svg"]);
  const m = vs[0];
  assert.equal(m.metrics.ports, 2, "un puerto por interfaz");
  assert.match(m.svg, />«Service»</);
  assert.match(m.svg, />: MatriculaProvider</);
  assert.match(m.svg, />«Request»</);
  assert.match(m.svg, />: PagosProvider</);
  assert.equal((m.svg.match(/<circle /g) || []).length, 1, "bola de la interfaz provista");
  assert.equal((m.svg.match(/ A8,8 /g) || []).length, 1, "enchufe de la interfaz requerida");
  assert.ok(!/MatriculaServiceToPagosService/.test(m.svg), "el puerto no lleva el nombre del contrato");
});

