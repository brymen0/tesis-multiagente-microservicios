// Pruebas de judges.mjs con jueces simulados (sin LLM ni MongoDB, costo cero).
// Ejecutar: node --test .opencode/tools/requirements/tests/judges.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assessJudges, buildCommand, judgeDiagnostics, judgeEnv, resolveProfile, runJudges, selectModels, validateProfile } from "../judges.mjs";
import { CONJUNTO_ORDER, INDIVIDUAL_ORDER } from "../consensus.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "judges.mjs");
const IDS = ["REQ-C-001", "REQ-C-002", "REQ-C-003", "REQ-C-004"];

// Evaluacion completa; `zeroEvery` = cada cuantas celdas hay un 0 (0 = nunca).
function evaluacion(model, { ids = IDS, zeroEvery = 4, date = "2026-10-22T10:00:00Z", justificar = true } = {}) {
  let n = 0;
  const crit = (nombre) => {
    n += 1;
    const cero = zeroEvery && n % zeroEvery === 0;
    return { nombre, score: cero ? 0 : 1, justificacion: cero ? (justificar ? '"texto" falta la unidad' : "") : `cumple ${nombre} ${n}` };
  };
  return {
    model,
    date,
    evaluaciones_individuales: ids.map((id) => ({ req_id: id, criterios: INDIVIDUAL_ORDER.map(crit) })),
    evaluacion_conjunto: CONJUNTO_ORDER.map(crit),
  };
}

const MODELOS = ["m/a", "m/b", "m/c"];

test("perfil: exige 3 modelos distintos", () => {
  assert.deepEqual(validateProfile({ models: MODELOS }), []);
  assert.ok(validateProfile({ models: ["a", "b"] }).length);
  assert.ok(validateProfile({ models: ["a", "a", "b"] }).length);
  assert.throws(() => resolveProfile({ profiles: { x: { models: MODELOS } } }, "no-existe"));
});

test("comando: --model y params.model son la misma cadena", () => {
  const { args } = buildCommand("P1", "m/a");
  assert.equal(args[args.indexOf("--model") + 1], "m/a");
  assert.equal(JSON.parse(args.at(-1)).params.model, "m/a");
  assert.equal(args[args.indexOf("--agent") + 1], "r-validador");
});

test("diagnostico: juez normal es ok", () => {
  const d = judgeDiagnostics(evaluacion("m/a"), IDS);
  assert.equal(d.estado, "ok");
  assert.equal(d.requerimientos_evaluados, 4);
});

test("diagnostico: juez que siempre dice 1 es degenerado (caso de la corrida anterior)", () => {
  const d = judgeDiagnostics(evaluacion("m/a", { zeroEvery: 0 }), IDS);
  assert.equal(d.estado, "degenerado");
  assert.equal(d.pct_uno, 100);
});

test("diagnostico: casi sin variacion es sospechoso, no degenerado", () => {
  const ids = Array.from({ length: 30 }, (_, i) => `REQ-C-${String(i + 1).padStart(3, "0")}`);
  const d = judgeDiagnostics(evaluacion("m/a", { ids, zeroEvery: 100 }), ids);
  assert.equal(d.estado, "sospechoso");
});

test("diagnostico: juez que copia la misma justificacion en las 9 caracteristicas es plantilla y no es utilizable (BIT-018)", () => {
  const ev = evaluacion("m/a");
  for (const e of ev.evaluaciones_individuales) for (const c of e.criterios) { c.score = 1; c.justificacion = "El requisito cumple con todo."; }
  const d = judgeDiagnostics(ev, IDS);
  assert.equal(d.estado, "plantilla");
  assert.equal(d.reqs_plantilla, IDS.length);
  const r = assessJudges([ev, evaluacion("m/b"), evaluacion("m/c")], IDS, MODELOS);
  assert.deepEqual(r.usable, ["m/b", "m/c"]);
  assert.equal(r.ok, false);
});

test("diagnostico: justificaciones repetidas en pocos requisitos no descalifican", () => {
  const ev = evaluacion("m/a");
  for (const c of ev.evaluaciones_individuales[0].criterios) c.justificacion = "igual";
  const d = judgeDiagnostics(ev, IDS);
  assert.equal(d.reqs_plantilla, 1);
  assert.equal(d.estado, "ok");
});

test("diagnostico: faltan requerimientos, ausente y 0 sin justificacion", () => {
  assert.equal(judgeDiagnostics(evaluacion("m/a", { ids: IDS.slice(0, 2) }), IDS).estado, "incompleto");
  assert.equal(judgeDiagnostics(null, IDS).estado, "ausente");
  const sinJust = judgeDiagnostics(evaluacion("m/a", { justificar: false }), IDS);
  assert.ok(sinJust.ceros_sin_justificacion > 0);
  assert.equal(sinJust.estado, "sospechoso");
});

test("assess: marca modelos no configurados y toma la evaluacion mas reciente", () => {
  const docs = [evaluacion("m/a"), evaluacion("m/b"), evaluacion("m/c"), evaluacion("viejo/x"), evaluacion("m/c", { zeroEvery: 0, date: "2026-10-01T00:00:00Z" })];
  const r = assessJudges(docs, IDS, MODELOS);
  assert.deepEqual(r.extra_models, ["viejo/x"]);
  assert.equal(r.judges.find((j) => j.model === "m/c").estado, "ok"); // gana la mas reciente
  assert.equal(r.ok, false);
  assert.deepEqual(assessJudges(docs.slice(0, 3), IDS, MODELOS).usable, MODELOS);
});

test("run: reintenta al juez que no persistio y no cuenta evaluaciones anteriores al intento", async () => {
  let reloj = 1000;
  const db = [evaluacion("m/c", { date: new Date(0).toISOString() })]; // evaluacion VIEJA de m/c
  const llamadas = {};
  const runner = async (model, attempt) => {
    llamadas[model] = (llamadas[model] || 0) + 1;
    reloj += 10;
    const fechaNueva = new Date(reloj + 1).toISOString();
    if (model === "m/a") db.push(evaluacion("m/a", { date: fechaNueva }));
    if (model === "m/b" && attempt === 2) db.push(evaluacion("m/b", { date: fechaNueva })); // falla la 1a vez
    // m/c nunca persiste: la evaluacion vieja no debe darse por buena
    return { exit_code: 0 };
  };
  const r = await runJudges({ models: MODELOS, runner, fetchDocs: async () => db, expectedReqIds: IDS, thresholds: { suspicious_pct1: 0.99, max_attempts: 2, timeout_minutes: 1 }, now: () => reloj });
  assert.equal(llamadas["m/a"], 1);
  assert.equal(llamadas["m/b"], 2);
  assert.equal(llamadas["m/c"], 2);
  assert.equal(r.attempts["m/c"].at(-1).estado, "ausente");
  assert.deepEqual(r.assessment.usable.sort(), ["m/a", "m/b"]);
  assert.equal(r.assessment.ok, false);
  assert.ok(r.assessment.warnings.some((w) => w.includes("ANTERIOR") && w.includes("m/c")));
});

test("run: un juez degenerado no se reintenta", async () => {
  let reloj = 0;
  const db = [];
  const llamadas = { n: 0 };
  const runner = async (model) => {
    llamadas.n += 1;
    reloj += 10;
    db.push(evaluacion(model, { zeroEvery: 0, date: new Date(reloj + 1).toISOString() }));
    return { exit_code: 0 };
  };
  const r = await runJudges({ models: ["m/a"], runner, fetchDocs: async () => db, expectedReqIds: IDS, thresholds: { suspicious_pct1: 0.99, max_attempts: 3, timeout_minutes: 1 }, now: () => reloj });
  assert.equal(llamadas.n, 1);
  assert.equal(r.assessment.judges[0].estado, "degenerado");
});

test("CLI check con --input: codigo 1 si hay un juez degenerado y 0 si todos sirven", () => {
  const dir = mkdtempSync(join(tmpdir(), "judges-"));
  const cfg = join(dir, "cfg.json");
  writeFileSync(cfg, JSON.stringify({ default_profile: "p", profiles: { p: { models: MODELOS } } }));
  const run = (evals) => {
    const f = join(dir, "fx.json");
    writeFileSync(f, JSON.stringify({ quality_evaluations: evals, reqs: IDS }));
    return spawnSync("node", [script, "--mode", "check", "--input", f, "--config", cfg], { encoding: "utf8" });
  };
  assert.equal(run([evaluacion("m/a"), evaluacion("m/b"), evaluacion("m/c")]).status, 0);
  const malo = run([evaluacion("m/a"), evaluacion("m/b"), evaluacion("m/c", { zeroEvery: 0 })]);
  assert.equal(malo.status, 1);
  assert.equal(JSON.parse(malo.stdout).assessment.excluded[0].estado, "degenerado");
});

// D-017: el juez persiste por lotes; un documento que no llego al ultimo lote queda `en_curso`.
test("lotes: evaluacion a medias (en_curso) es incompleta aunque cubra todo; sin estado = anterior a D-017", () => {
  const medias = { ...evaluacion("m/a"), estado: "en_curso" };
  const d = judgeDiagnostics(medias, IDS);
  assert.equal(d.estado, "incompleto");
  assert.ok(d.motivos.some((m) => m.includes("en_curso")));
  assert.equal(judgeDiagnostics({ ...evaluacion("m/a"), estado: "completa" }, IDS).estado, "ok");
  assert.equal(judgeDiagnostics(evaluacion("m/a"), IDS).estado, "ok");
});

test("lotes: un juez que se corta a medias se reintenta y no se avisa de evaluacion ANTERIOR", async () => {
  let reloj = 1000;
  const db = [];
  const runner = async (model) => {
    reloj += 10;
    // reemplaza su documento (replaceOne con upsert) y se corta antes del ultimo lote
    db.splice(0, db.length, { ...evaluacion(model, { ids: IDS.slice(0, 2), date: new Date(reloj + 1).toISOString() }), estado: "en_curso", evaluacion_conjunto: [] });
    return { exit_code: 1 };
  };
  const r = await runJudges({ models: ["m/a"], runner, fetchDocs: async () => db, expectedReqIds: IDS, thresholds: { suspicious_pct1: 0.99, max_attempts: 2, timeout_minutes: 1 }, now: () => reloj });
  assert.equal(r.attempts["m/a"].length, 2);
  assert.equal(r.assessment.judges[0].estado, "incompleto");
  assert.ok(!r.assessment.warnings.some((w) => w.includes("ANTERIOR")));
});

test("judgeEnv fija PWD al repo aunque el lanzador corra desde otra carpeta", () => {
  const env = judgeEnv({ PWD: "/tmp/otra", HOME: "/h" }, "/repo");
  assert.equal(env.PWD, "/repo");
  assert.equal(env.HOME, "/h");
});

test("resolveProfile acepta el nombre que llega por JUDGES_PROFILE (pilot) y mantiene el predeterminado", () => {
  const cfg = { default_profile: "official", profiles: { official: { models: MODELOS }, pilot: { models: ["a/x", "b/y", "c/z"] } } };
  assert.equal(resolveProfile(cfg, null).name, "official");
  assert.equal(resolveProfile(cfg, "pilot").name, "pilot");
});

test("--only: lanza un solo modelo del perfil y rechaza uno que no pertenece", () => {
  const panel = ["a", "b", "c"];
  assert.deepEqual(selectModels(panel, null), panel);
  assert.deepEqual(selectModels(panel, "b"), ["b"]);
  assert.throws(() => selectModels(panel, "z"), /no esta en el perfil/);
});

test("perfiles reales de judges.json: official y official_sonnet son validos (3 modelos distintos)", () => {
  const config = JSON.parse(readFileSync(join(dirname(script), "..", "..", "config", "judges.json"), "utf8"));
  for (const name of ["official", "official_sonnet", "pilot"]) assert.deepEqual(validateProfile(config.profiles[name]), []);
  assert.ok(!config.profiles.official.models.some((m) => m.includes("sonnet")));
  assert.ok(config.profiles.official_sonnet.models.some((m) => m.includes("sonnet")));
});
