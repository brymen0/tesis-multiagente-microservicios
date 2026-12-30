// Pruebas de review-gate.mjs. Las puras no necesitan MongoDB; las de BD son opt-in con REVIEW_TEST_CONTAINER
// (un contenedor mongo AISLADO, nunca el real).
// Ejecutar: node --test .opencode/tools/requirements/tests/review-gate.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildClosures, buildOpenings, coverage, defaultSampleSize, degreeByUc, pendingByPhase, pickSample, renderRelations, prohibitionWarnings, specificationReview } from "../review-gate.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "review-gate.mjs");

// 20 casos en 4 areas; UC-020 es el mas conectado de todos y UC-003 el de su area.
function modelo() {
  const areas = ["Agenda", "Pacientes", "Pagos", "Reportes"].map((nombre) => ({ nombre, descripcion: "d" }));
  const use_cases = Array.from({ length: 20 }, (_, i) => ({ id_uc: `UC-${String(i + 1).padStart(3, "0")}`, nombre: `Hacer ${i + 1}`, area: areas[i % 4].nombre }));
  const rel = (s, t, type = "INCLUDE") => ({ id_rel: `R-${s}-${t}`, type, source_id: s, target_id: t, condition: type === "EXTEND" ? "c" : null });
  const relationships = [rel("UC-020", "UC-001"), rel("UC-020", "UC-002"), rel("UC-020", "UC-003"), rel("UC-003", "UC-007", "EXTEND"), rel("UC-005", "UC-006", "ASSOCIATION")];
  return { areas, use_cases, relationships };
}

test("grado: cuenta include/extend y no las asociaciones", () => {
  const g = degreeByUc(modelo());
  assert.equal(g["UC-020"], 3);
  assert.equal(g["UC-003"], 2);
  assert.equal(g["UC-005"], 0);
});

test("muestra: cubre todas las areas, es determinista y respeta el tamano", () => {
  const m = modelo();
  assert.equal(defaultSampleSize(m), 4); // max(4 areas, 20 % de 20 = 4)
  const s = pickSample(m, 6);
  assert.equal(s.length, 6);
  assert.deepEqual(new Set(s.map((x) => x.area)), new Set(["Agenda", "Pacientes", "Pagos", "Reportes"]));
  assert.ok(s.some((x) => x.id_uc === "UC-020"));
  assert.deepEqual(pickSample(m, 6), s);
  // con tamano menor que las areas, igual se cubre cada area
  assert.equal(pickSample(m, 2).length, 4);
});

test("apertura: un evento PENDING por caso de uso, con propuesta por defecto aprobada", () => {
  const ev = buildOpenings("P1", "5", ["UC-001", "UC-002"], "2026-10-22T10:00:00Z");
  assert.equal(ev.length, 2);
  assert.ok(ev.every((e) => e.kind === "review" && e.resolution === "PENDING" && e.iteration === 1 && e.proposed_default.approved === true && e.phase === "5"));
});

test("cierre en lote: aprueba por omision, registra la excepcion con sus cambios", () => {
  const pend = buildOpenings("P1", "5", ["UC-001", "UC-002", "UC-003"], "2026-10-22T10:00:00Z");
  const cambios = { "UC-002": [{ field: "area", value: "Pagos" }] };
  const ev = buildClosures("P1", "5", pend, { except: ["UC-002"], changes: cambios, now: "2026-10-22T11:00:00Z" });
  const por = Object.fromEntries(ev.map((e) => [e.subject_ref.key, e]));
  assert.equal(por["UC-001"].decision.via, "batch_default");
  assert.equal(por["UC-001"].decision.approved, true);
  assert.equal(por["UC-002"].decision.approved, false);
  assert.deepEqual(por["UC-002"].decision.changes, cambios["UC-002"]);
  assert.ok(ev.every((e) => e.iteration === 2));
});

test("cierre: rechaza excepciones fuera del alcance o sin cambios, y no aprueba sin respuesta", () => {
  const pend = buildOpenings("P1", "5", ["UC-001", "UC-002"], "2026-10-22T10:00:00Z");
  assert.throws(() => buildClosures("P1", "5", pend, { except: ["UC-999"], changes: { "UC-999": [{}] } }));
  assert.throws(() => buildClosures("P1", "5", pend, { except: ["UC-001"], changes: {} }));
  const sinResp = buildClosures("P1", "5", pend, { noResponse: true });
  assert.ok(sinResp.every((e) => e.resolution === "NO_RESUELTO" && e.decision.approved === false));
});

test("pendientes y cobertura: el ultimo evento manda y se distingue omision de excepcion", () => {
  const a = buildOpenings("P1", "6", ["UC-001", "UC-002", "UC-003"], "2026-10-22T10:00:00Z");
  assert.equal(pendingByPhase(a, "6").length, 3);
  const cierre = buildClosures("P1", "6", a, { except: ["UC-003"], changes: { "UC-003": [{ field: "f", value: "v" }] }, now: "2026-10-22T11:00:00Z" });
  const todos = [...a, ...cierre];
  assert.equal(pendingByPhase(todos, "6").length, 0);
  const c = coverage(todos, "6", 20);
  assert.equal(c.con_revision, 3);
  assert.equal(c.aprobados_por_omision, 2);
  assert.equal(c.con_excepcion, 1);
  assert.equal(c.sin_revision, 17);
});

test("CLI sample con --input: no necesita MongoDB", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-"));
  const f = join(dir, "fx.json");
  writeFileSync(f, JSON.stringify({ use_case_model: modelo(), decisions: [] }));
  const r = spawnSync("node", [script, "sample", "--input", f, "--sample-size", "6"], { encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).sample.length, 6);
});

// ---- BD aislada (opt-in) ----
const DB = process.env.REVIEW_TEST_CONTAINER;
const dbTest = DB ? test : test.skip;

dbTest("BD: abrir, estado y cerrar en lote con una excepcion; no reabre ni cierra dos veces", () => {
  const env = { ...process.env, REVIEW_MONGO_CONTAINER: DB, REVIEW_MONGO_DB: "tesis_test_review" };
  const mongo = (js) => spawnSync("docker", ["exec", "-i", DB, "mongosh", "-u", "admin", "-p", "admin", "--authenticationDatabase", "admin", "tesis_test_review", "--quiet", "--eval", js], { encoding: "utf8" });
  const run = (...a) => spawnSync("node", [script, ...a, "--project", "PT"], { encoding: "utf8", env });
  mongo(`db.dropDatabase(); db.use_case_model.insertOne(Object.assign(${JSON.stringify(modelo())}, { project_id: "PT" }))`);

  const open = run("open", "--phase", "5");
  assert.equal(open.status, 0, open.stderr);
  assert.equal(JSON.parse(open.stdout).abiertas, 20);
  assert.equal(run("open", "--phase", "5").status, 1); // no se abre dos veces

  const changes = join(mkdtempSync(join(tmpdir(), "rv-")), "c.json");
  writeFileSync(changes, JSON.stringify({ "UC-012": [{ field: "area", value: "Pagos" }] }));
  const close = run("close", "--phase", "5", "--except", "UC-012", "--changes-file", changes);
  assert.equal(close.status, 0, close.stderr);
  const out = JSON.parse(close.stdout);
  assert.equal(out.cerradas, 20);
  assert.equal(out.aprobadas_por_omision, 19);
  assert.deepEqual(out.con_excepcion, ["UC-012"]);
  assert.equal(run("close", "--phase", "5").status, 1); // nada abierto

  const st = JSON.parse(run("status", "--phase", "5").stdout);
  assert.equal(st.pendientes, 0);
  assert.equal(st.con_excepcion, 1);

  // Fase 6: solo la muestra
  const o6 = JSON.parse(run("open", "--phase", "6", "--sample-size", "6").stdout);
  assert.equal(o6.abiertas, 6);
  assert.equal(o6.alcance, "muestra");
  // reabrir solo el caso con excepcion en la fase 5
  assert.equal(JSON.parse(run("open", "--phase", "5", "--uc", "UC-012").stdout).abiertas, 1);
  assert.equal(JSON.parse(run("status", "--phase", "5").stdout).pendientes_ids[0], "UC-012");
  mongo("db.dropDatabase()");
});


test("tabla: distingue flecha UML de ejecución y no atribuye evidencia a la relación", () => {
  const m = { use_cases: [
    { id_uc: "A", nombre: "Matricular", req_ids: ["REQ-C-001"] },
    { id_uc: "B", nombre: "Validar", req_ids: ["REQ-C-002"] },
    { id_uc: "C", nombre: "Aplicar beca", req_ids: ["REQ-C-003"] },
  ], relationships: [
    { id_rel: "R2", type: "EXTEND", source_id: "C", target_id: "A", condition: "Beca | activa\ny < 2" },
    { id_rel: "R1", type: "INCLUDE", source_id: "A", target_id: "B", condition: null },
    { type: "ASSOCIATION", source_id: "ACT", target_id: "A" },
  ] };
  const out = renderRelations(m);
  assert.match(out, /Al ejecutar «A: Matricular», siempre se ejecuta «B: Validar»/);
  assert.match(out, /C: Aplicar beca → A: Matricular/);
  assert.match(out, /Durante «A: Matricular», se ejecuta «C: Aplicar beca»/);
  assert.match(out, /Beca &#124; activa y &lt; 2/);
  assert.match(out, /no guarda evidencia específica por relación/);
  assert.match(out, /A: REQ-C-001; B: REQ-C-002/);
  assert.ok(out.indexOf("| R1 |") < out.indexOf("| R2 |"));
  assert.equal(out.split("\n").filter((line) => /^\| R/.test(line)).length, 3); // encabezado + dos relaciones
  assert.equal(out, renderRelations({ ...m, relationships: [...m.relationships].reverse() }));
});

test("tabla: modelo vacío y referencias incompletas se muestran sin inventar", () => {
  assert.match(renderRelations({}), /No hay relaciones/);
  const out = renderRelations({ relationships: [{ type: "EXTEND", source_id: "X", target_id: "Y" }] });
  assert.match(out, /caso ausente del modelo/);
  assert.match(out, /condición no registrada/);
  assert.match(out, /sin REQ-C vinculados/);
});

test("CLI relations funciona con fixture sin proyecto, fase, Mongo ni decisiones", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-relations-"));
  const input = join(dir, "fixture.json");
  writeFileSync(input, JSON.stringify({ use_case_model: modelo() }));
  const result = spawnSync(process.execPath, [script, "relations", "--input", input], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), renderRelations(modelo()));
});


function riskFixture() {
  const model = modelo();
  model.use_cases.find((u) => u.id_uc === "UC-009").req_ids = ["REQ-C-1", "REQ-C-1", "REQ-C-2", "REQ-C-3"];
  return { model, specs: [{ id_uc: "UC-009", preconditions: [], exception_flows: [] }], requirements: [
    { id: "REQ-C-1", texto: "No se permitirá inscribir a quien tenga deuda", clasificacion: "funcional", estado_consolidacion: "unico" },
    { id: "REQ-C-2", texto: "Bloquear la matrícula", clasificacion: "funcional", estado_consolidacion: "descartado" },
    { id: "REQ-C-3", texto: "No permitir acceso sin cifrado", clasificacion: "no_funcional" },
  ] };
}

test("avisos: restricción vigente sin comprobaciones, conservando texto e ids sin duplicar", () => {
  const { model, specs, requirements } = riskFixture();
  const warnings = prohibitionWarnings(model, specs, requirements);
  assert.equal(warnings.length, 1);
  assert.deepEqual(warnings[0].req_ids, ["REQ-C-1"]);
  assert.equal(warnings[0].requisitos[0].texto, requirements[0].texto);
  assert.match(warnings[0].revisar, /no demuestra un error/);
  assert.deepEqual(prohibitionWarnings(model, [], requirements), []);
  for (const value of ["impedir", "impedirá", "bloquear", "bloqueará", "no permitir", "no se permite", "no debe permitir"]) {
    assert.equal(prohibitionWarnings(model, specs, [{ ...requirements[0], texto: `${value} la operación` }]).length, 1, value);
  }
  assert.equal(prohibitionWarnings(model, specs, [{ ...requirements[0], texto: "Consultar el bloqueo histórico" }]).length, 0);
});

test("avisos: precondición o excepción evita señal; marcadores vacíos no la ocultan", () => {
  const { model, specs, requirements } = riskFixture();
  for (const preconditions of [["Sin deudas"], ["La cuenta está activa"]]) {
    assert.deepEqual(prohibitionWarnings(model, [{ ...specs[0], preconditions }], requirements), []);
  }
  assert.deepEqual(prohibitionWarnings(model, [{ ...specs[0], exception_flows: [{ condition: "Deuda" }] }], requirements), []);
  for (const preconditions of [["Ninguna."], ["   "], ["No aplica"]]) {
    assert.equal(prohibitionWarnings(model, [{ ...specs[0], preconditions }], requirements).length, 1);
  }
});

test("muestra ampliada conserva base, añade riesgo poco conectado y no duplica", () => {
  const { model, specs, requirements } = riskFixture();
  const baseline = pickSample(model, 4);
  assert.ok(!baseline.some((r) => r.id_uc === "UC-009"));
  const result = specificationReview(model, specs, requirements, 4);
  assert.equal(result.sample.length, baseline.length + 1);
  for (const row of baseline) assert.ok(result.sample.some((r) => r.id_uc === row.id_uc));
  assert.match(result.sample.find((r) => r.id_uc === "UC-009").motivo, /aviso/);
  const expanded = specificationReview(model, specs, requirements, 20);
  assert.equal(expanded.sample.length, 20);
  assert.match(expanded.sample.find((r) => r.id_uc === "UC-009").motivo, /alto grado.*aviso/);
  assert.deepEqual(result, specificationReview({ ...model, use_cases: [...model.use_cases].reverse() }, specs, requirements, 4));
});

test("CLI sample incluye avisos y selección ampliada desde fixture sin Mongo", () => {
  const { model, specs, requirements } = riskFixture();
  const dir = mkdtempSync(join(tmpdir(), "review-risk-"));
  const input = join(dir, "fixture.json");
  writeFileSync(input, JSON.stringify({ use_case_model: model, specs, consolidations: { requisitos: requirements } }));
  const result = spawnSync(process.execPath, [script, "sample", "--input", input, "--sample-size", "4"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.ifError(result.error);
  const out = JSON.parse(result.stdout);
  assert.equal(out.warnings[0].id_uc, "UC-009");
  assert.ok(out.sample.some((r) => r.id_uc === "UC-009"));
});

test("coverage con la lista del modelo actual: ignora casos eliminados y señala los nuevos sin revisión", () => {
  const ev = (key, resolution, approved, date) => ({ kind: "review", module: "requirements", phase: "5", subject_ref: { key }, resolution, decision: approved === undefined ? undefined : { approved }, date });
  const decisiones = [
    ev("UC-001", "RESOLVED", true, "2026-01-01"),
    ev("UC-002", "RESOLVED", false, "2026-01-01"), // se fusionó en UC-001 y desapareció del modelo
    ev("UC-003", "RESOLVED", true, "2026-01-01"),
  ];
  const c = coverage(decisiones, "5", ["UC-001", "UC-003", "UC-010"]); // UC-010 es nuevo (división)
  assert.equal(c.total_ucs, 3);
  assert.equal(c.con_revision, 2);
  assert.equal(c.sin_revision, 1);
  assert.deepEqual(c.sin_revision_ids, ["UC-010"]);
  assert.deepEqual(c.fuera_del_modelo, ["UC-002"]);
  assert.equal(c.con_excepcion, 0, "la excepción del caso eliminado no cuenta");
});

// B4: casos posiblemente gruesos en la 5-bis (dominio ficticio de biblioteca).
import { granularityReview, renderGranularity } from "../review-gate.mjs";
test("B4: marca «Gestionar X», nombres con dos acciones y muchas capacidades; las reglas no cuentan", () => {
  const req = (id, texto) => ({ id, texto, clasificacion: "funcional", estado_consolidacion: "unico" });
  const requirements = [
    req("R1", "El sistema debe registrar libros."), req("R2", "El sistema debe imprimir etiquetas de cada libro."),
    req("R3", "El sistema debe armar colecciones."), req("R4", "El sistema debe fotografiar la portada."),
    req("R5", "El sistema debe consultar el catálogo."),
    req("R6", "El sistema debe impedir el préstamo a socios con multas."), req("R7", "El sistema debe limitar a tres los préstamos."),
    req("R8", "El sistema debe aplicar el plazo configurado."), req("R9", "El sistema debe registrar el préstamo."),
    req("R10", "El sistema debe registrar el reclamo."),
  ];
  const model = { use_cases: [
    { id_uc: "UC-001", nombre: "Gestionar catálogo", req_ids: ["R1", "R2", "R3", "R4", "R5"] },
    { id_uc: "UC-002", nombre: "Prestar libro", req_ids: ["R6", "R7", "R8", "R9"] },
    { id_uc: "UC-003", nombre: "Registrar y resolver reclamo", req_ids: ["R10"] },
  ] };
  const r = granularityReview(model, requirements, { top: 3, maxCapacities: 4 });
  assert.deepEqual(r.flagged.sort(), ["UC-001", "UC-003"]);
  const prestar = r.rows.find((x) => x.id_uc === "UC-002");
  assert.equal(prestar.reglas.length, 3);   // impedir, limitar, aplicar el plazo
  assert.deepEqual(prestar.motivos, []);
  const cat = r.rows.find((x) => x.id_uc === "UC-001");
  assert.ok(cat.motivos.some((m) => m.includes("Gestionar")) && cat.motivos.some((m) => m.includes("5 capacidades")));
  assert.match(renderGranularity(r), /¿alguno de estos casos junta objetivos/);
});
