// Pruebas de persist-phase1.mjs.
// Puras (sin base de datos):   node --test .opencode/tools/architecture/tests/persist-phase1.test.mjs
// Con MongoDB de pruebas (escrituras simultaneas), en un contenedor APARTE del de trabajo:
//   docker run -d --name tmp_mongo_phase1 -e MONGO_INITDB_ROOT_USERNAME=admin -e MONGO_INITDB_ROOT_PASSWORD=admin mongo:6.0
//   PHASE1_TEST_CONTAINER=tmp_mongo_phase1 node --test .opencode/tools/architecture/tests/persist-phase1.test.mjs
//   docker rm -f tmp_mongo_phase1

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildUpdateExpression, checkEntries, validateEntry } from "../persist-phase1.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "..", "persist-phase1.mjs");

const entrada = (uc, extra = {}) => ({
  id_uc: uc,
  pattern: "ic",
  objects: [
    { type: "interfaz", name: `${uc}Controller`, justification: "frontera de entrada" },
    { type: "control", name: `Gestionar${uc}`, justification: "logica de negocio" },
  ],
  ...extra,
});

// ---------------------------------------------------------------- puras

test("una entrada valida no tiene errores", () => {
  assert.deepEqual(validateEntry(entrada("UC-009"), "UC-009"), []);
  assert.deepEqual(validateEntry({ id_uc: "UC-010", pattern: "Ø", objects: [] }, "UC-010"), []);
});

test("el pattern debe ser el espejo de los tipos persistidos", () => {
  assert.match(validateEntry(entrada("UC-009", { pattern: "icd" }), "UC-009").join("\n"), /no corresponde/);
  assert.match(validateEntry({ id_uc: "UC-010", pattern: "i", objects: [] }, "UC-010").join("\n"), /"Ø"/);
  assert.deepEqual(validateEntry(entrada("UC-009", { pattern: "ci" }), "UC-009"), []); // el orden no importa
});

test("rechaza id distinto, campos extra, tipos invalidos y vacios", () => {
  assert.match(validateEntry(entrada("UC-001"), "UC-002").join("\n"), /no coincide/);
  assert.match(validateEntry(entrada("UC-001", { nota: "x" }), "UC-001").join("\n"), /Campo no permitido/);
  const mala = entrada("UC-001");
  mala.objects[0].type = "servicio";
  mala.objects[1].justification = " ";
  const e = validateEntry(mala, "UC-001").join("\n");
  assert.match(e, /no es interfaz/);
  assert.match(e, /justification vacia/);
});

test("rechaza dos objetos del mismo tipo", () => {
  const dup = entrada("UC-001");
  dup.objects.push({ type: "interfaz", name: "Otra", justification: "x" });
  assert.match(validateEntry(dup, "UC-001").join("\n"), /mismo tipo/);
});

test("la verificacion detecta faltantes, sobrantes y duplicados", () => {
  const ok = checkEntries(["UC-1", "UC-2"], [{ id_uc: "UC-1" }, { id_uc: "UC-2" }]);
  assert.equal(ok.ok, true);
  const mal = checkEntries(["UC-1", "UC-2", "UC-3"], [{ id_uc: "UC-1" }, { id_uc: "UC-1" }, { id_uc: "UC-9" }]);
  assert.equal(mal.ok, false);
  assert.deepEqual(mal.missing, ["UC-2", "UC-3"]);
  assert.deepEqual(mal.extra, ["UC-9"]);
  assert.deepEqual(mal.duplicates, ["UC-1"]);
});

test("el comando es una sola actualizacion con pipeline y protege los textos con $literal", () => {
  const e = entrada("UC-001");
  e.objects[0].justification = "$no debe interpretarse como campo";
  const expr = buildUpdateExpression("p1", "UC-001", e, "id-1");
  assert.equal((expr.match(/updateOne\(/g) || []).length, 1);
  assert.match(expr, /\$sortArray/);
  assert.match(expr, /\$filter/);
  assert.match(expr, /\{ \$literal: \{"id_uc":"UC-001"/); // la entrada va dentro de $literal
});

// ---------------------------------------------------------------- con MongoDB de pruebas (opt-in)

const CONTAINER = process.env.PHASE1_TEST_CONTAINER;
const dbTest = CONTAINER ? { skip: false } : { skip: "defina PHASE1_TEST_CONTAINER para probar contra MongoDB" };
const env = { ...process.env, PHASE1_MONGO_CONTAINER: CONTAINER, PHASE1_MONGO_DB: "tesis_test_phase1" };

function mongo(expr) {
  return execFileSync(
    "docker",
    ["exec", "-i", CONTAINER, "mongosh", "-u", "admin", "-p", "admin", "--authenticationDatabase", "admin", "tesis_test_phase1", "--quiet", "--eval", `print(EJSON.stringify(${expr}))`],
    { encoding: "utf8" },
  ).trim();
}

function persistir(project, uc, entry) {
  return new Promise((resolve) => {
    const p = spawn("node", [script, "--project", project, "--use-case", uc, "--entry-file", "-"], { env });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, out, err }));
    p.stdin.end(JSON.stringify(entry));
  });
}

test("20 escrituras simultaneas de casos distintos no se pierden y dejan un solo documento", dbTest, async () => {
  const project = `test-${Date.now()}`;
  const ids = Array.from({ length: 20 }, (_, i) => `UC-${String(i + 1).padStart(3, "0")}`);
  const resultados = await Promise.all(ids.map((uc) => persistir(project, uc, entrada(uc))));
  for (const r of resultados) assert.equal(r.code, 0, r.err || r.out);

  const docs = JSON.parse(mongo(`db.components_derivation.find({ project_id: "${project}", module: "architecture", phase: 1 }).toArray()`));
  assert.equal(docs.length, 1, "debe haber un unico documento de Fase 1");
  const guardados = docs[0].phase1_local_identification.map((e) => e.id_uc);
  assert.deepEqual(guardados, ids, "las 20 entradas, ordenadas por id_uc");
});

test("repetir un caso lo reemplaza sin duplicarlo, y --mode check lo verifica", dbTest, async () => {
  const project = `test-${Date.now()}-b`;
  await persistir(project, "UC-001", entrada("UC-001"));
  await persistir(project, "UC-002", entrada("UC-002"));
  const nueva = entrada("UC-001", { pattern: "c", objects: [{ type: "control", name: "SoloControl", justification: "nuevo" }] });
  assert.equal((await persistir(project, "UC-001", nueva)).code, 0);

  const doc = JSON.parse(mongo(`db.components_derivation.findOne({ project_id: "${project}", phase: 1 })`));
  assert.equal(doc.phase1_local_identification.length, 2);
  assert.equal(doc.phase1_local_identification[0].objects[0].name, "SoloControl");

  mongo(`db.use_case_model.insertOne({ project_id: "${project}", use_cases: [{ id_uc: "UC-001" }, { id_uc: "UC-002" }, { id_uc: "UC-003" }] })`);
  const chk = (extra = {}) => spawn("node", [script, "--mode", "check", "--project", project], { env: { ...env, ...extra } });
  const salida = await new Promise((resolve) => {
    const p = chk();
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("close", (code) => resolve({ code, out }));
  });
  assert.equal(salida.code, 1);
  assert.deepEqual(JSON.parse(salida.out).missing, ["UC-003"]);
});

test("una entrada invalida no se escribe", dbTest, async () => {
  const project = `test-${Date.now()}-c`;
  const r = await persistir(project, "UC-001", entrada("UC-001", { pattern: "icd" }));
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(mongo(`db.components_derivation.countDocuments({ project_id: "${project}" })`)), 0);
});
