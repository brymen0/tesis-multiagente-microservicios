#!/usr/bin/env node
/**
 * requirements/judges.mjs
 *
 * Lanzamiento y comprobacion DETERMINISTAS de los 3 jueces de calidad (Fase 7, REQ-02 / DA-01).
 * Los jueces siguen siendo LLM (`opencode run --agent r-validador --model <M>`); lo que deja de hacer un LLM
 * es decidir con que modelos se lanzan, comprobar que cada uno persistio y detectar a un juez degenerado.
 *
 * Por que existe: en la corrida anterior un juez puso 1 en 1179 de 1179 puntajes y el AC1 daba 0,976 (con
 * alfa = -0,02): cuando un juez nunca varia, los coeficientes de acuerdo dejan de informar. Este script revisa
 * cada juez ANTES del consenso y reporta el % de 1 por juez junto al acuerdo.
 *
 * Modos:
 *   --mode run    lanza los 3 jueces en paralelo, reintenta los que no persistieron y luego comprueba (def.)
 *   --mode check  solo comprueba las evaluaciones ya persistidas (no usa LLM)
 *
 * Uso:
 *   node .opencode/tools/requirements/judges.mjs --project <ID> [--profile pilot|official] [--dry-run]
 *   node .opencode/tools/requirements/judges.mjs --mode check --project <ID>
 *   node .opencode/tools/requirements/judges.mjs --mode check --input fixture.json      # sin MongoDB
 *
 * Opciones:
 *   --config <FILE>    configuracion (def. .opencode/config/judges.json). Perfiles: `pilot` (modelos gratuitos,
 *                      por defecto, para depurar sin gastar) y `official`.
 *   --profile <P>      perfil de modelos (si falta: variable de entorno JUDGES_PROFILE; si tampoco, `default_profile`).
 *   --only <MODELO>    (run) lanza SOLO ese modelo del perfil (p. ej. para completar a un juez que quedo en_curso sin
 *                      volver a pagar a los demas). La comprobacion final evalua el panel completo del perfil.
 *   --dry-run          (run) muestra los comandos y no lanza nada.
 *
 * Codigos de salida: 0 todo bien · 1 hay jueces ausentes, incompletos, degenerados o en plantilla · 2 uso incorrecto.
 * No escribe en MongoDB: las evaluaciones las persiste cada juez; el consenso lo calcula consensus.mjs.
 */

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONJUNTO_ORDER, INDIVIDUAL_ORDER } from "./consensus.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const OPENCODE_DIR = resolve(here, "..", "..");
const REPO_DIR = resolve(OPENCODE_DIR, "..");
const DEFAULT_CONFIG = join(OPENCODE_DIR, "config", "judges.json");

const MONGO = {
  container: process.env.JUDGES_MONGO_CONTAINER || "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: process.env.JUDGES_MONGO_DB || "tesis",
};

// template_group_min: cuantas de las 9 justificaciones individuales de un requisito deben ser identicas para
// considerarlo "plantilla"; template_req_share: fraccion de requisitos en plantilla que descalifica al juez (BIT-018).
const DEFAULT_THRESHOLDS = { suspicious_pct1: 0.99, max_attempts: 2, timeout_minutes: 30, template_group_min: 6, template_req_share: 0.5 };

const SCHEMAS = {
  input: [".opencode/refs/schemas/consolidations.md", ".opencode/refs/schemas/elicitations.md", ".opencode/refs/schemas/human_decisions.md"],
  output: [".opencode/refs/schemas/quality_evaluations.md"],
};

// --------------------------------------------------------------------------- //
// Funciones puras (probadas en tests/judges.test.mjs)
// --------------------------------------------------------------------------- //

/** Valida el perfil: exactamente 3 modelos, cadenas no vacias y distintas (consensus.mjs deduplica por modelo). */
export function validateProfile(profile) {
  const errors = [];
  const models = profile?.models;
  if (!Array.isArray(models) || models.length !== 3) errors.push("El perfil debe declarar exactamente 3 modelos.");
  else {
    for (const m of models) if (typeof m !== "string" || !m.trim()) errors.push("Todo modelo debe ser una cadena no vacia.");
    if (new Set(models).size !== models.length) errors.push("Los 3 modelos deben ser distintos (el consenso deduplica por modelo).");
  }
  return errors;
}

/** Modelos a lanzar: todo el perfil, o solo `only` (que debe pertenecer al perfil). */
export function selectModels(profileModels, only) {
  if (!only) return profileModels;
  if (!profileModels.includes(only)) throw new Error(`--only "${only}" no esta en el perfil. Modelos del perfil: ${profileModels.join(", ")}.`);
  return [only];
}

export function resolveProfile(config, profileName) {
  const name = profileName || config.default_profile;
  const profile = config.profiles?.[name];
  if (!profile) throw new Error(`Perfil "${name}" no existe. Disponibles: ${Object.keys(config.profiles || {}).join(", ")}.`);
  const errors = validateProfile(profile);
  if (errors.length) throw new Error(`Perfil "${name}" invalido: ${errors.join(" ")}`);
  return { name, models: profile.models, thresholds: { ...DEFAULT_THRESHOLDS, ...(config.thresholds || {}) } };
}

/** Payload de invocacion (contrato refs/pipeline/invocation-contract.md) para un juez. */
export function buildPayload(projectId, model) {
  return {
    project_id: projectId,
    module: "requirements",
    phase: "7",
    iteration: null,
    params: { model },
    input_schemas: SCHEMAS.input,
    output_schemas: SCHEMAS.output,
  };
}

/** `--model` y `params.model` deben ser la MISMA cadena: consensus.mjs deduplica por el `model` persistido. */
export function buildCommand(projectId, model) {
  return { cmd: "opencode", args: ["run", "--agent", "r-validador", "--model", model, JSON.stringify(buildPayload(projectId, model))] };
}

const toMs = (v) => {
  if (!v) return 0;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : 0;
};

/**
 * Diagnostico de la evaluacion de UN juez.
 * estado: ausente | incompleto | degenerado | plantilla | sospechoso | ok
 */
export function judgeDiagnostics(doc, expectedReqIds, thresholds = DEFAULT_THRESHOLDS) {
  if (!doc) return { estado: "ausente", motivos: ["No hay evaluacion persistida."] };
  const motivos = [];
  const individuales = Array.isArray(doc.evaluaciones_individuales) ? doc.evaluaciones_individuales : [];
  const conjunto = Array.isArray(doc.evaluacion_conjunto) ? doc.evaluacion_conjunto : [];

  let cells = 0;
  let ones = 0;
  let invalid = 0;
  let zerosWithoutJustification = 0;
  const reqsEvaluated = new Set();
  const incompleteReqs = [];
  const templateReqs = [];
  const normJust = (c) => String(c.justificacion ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const tally = (c) => {
    if (c.score === 0 || c.score === 1) {
      cells += 1;
      if (c.score === 1) ones += 1;
      else if (!String(c.justificacion ?? "").trim()) zerosWithoutJustification += 1;
    } else invalid += 1;
  };

  for (const e of individuales) {
    reqsEvaluated.add(e.req_id);
    const names = new Set((e.criterios || []).map((c) => c.nombre));
    if (INDIVIDUAL_ORDER.some((n) => !names.has(n))) incompleteReqs.push(e.req_id);
    for (const c of e.criterios || []) tally(c);
    // Plantilla: el juez copia la misma justificacion en casi todas las caracteristicas en vez de evaluar cada una.
    const counts = new Map();
    for (const c of e.criterios || []) counts.set(normJust(c), (counts.get(normJust(c)) || 0) + 1);
    if (Math.max(0, ...counts.values()) >= thresholds.template_group_min) templateReqs.push(e.req_id);
  }
  for (const c of conjunto) tally(c);

  const expected = expectedReqIds || [];
  const missing = expected.filter((id) => !reqsEvaluated.has(id));
  const conjuntoNames = new Set(conjunto.map((c) => c.nombre));
  const missingConjunto = CONJUNTO_ORDER.filter((n) => !conjuntoNames.has(n));

  // Persistencia por lotes (D-017): un documento que no llego al ultimo lote queda `en_curso`.
  const unfinished = doc.estado === "en_curso";
  if (unfinished) motivos.push("La evaluacion quedo a medias: no se guardo el ultimo lote (estado en_curso).");
  if (missing.length) motivos.push(`Faltan ${missing.length} de ${expected.length} requerimientos.`);
  if (incompleteReqs.length) motivos.push(`${incompleteReqs.length} requerimientos sin las 9 caracteristicas individuales.`);
  if (missingConjunto.length) motivos.push(`Faltan caracteristicas de conjunto: ${missingConjunto.join(", ")}.`);
  if (invalid) motivos.push(`${invalid} puntajes que no son 0 ni 1.`);
  if (zerosWithoutJustification) motivos.push(`${zerosWithoutJustification} puntajes 0 sin justificacion.`);

  const templateShare = individuales.length ? templateReqs.length / individuales.length : 0;
  const isTemplate = templateShare >= thresholds.template_req_share;
  if (templateReqs.length) {
    motivos.push(
      `${templateReqs.length} de ${individuales.length} requerimientos con la misma justificacion en ${thresholds.template_group_min}+ de las 9 caracteristicas (${(templateShare * 100).toFixed(1)} %).`,
    );
  }

  const pct1 = cells ? ones / cells : null;
  let estado = "ok";
  if (unfinished || missing.length || incompleteReqs.length || missingConjunto.length || invalid) estado = "incompleto";
  else if (cells === 0) estado = "incompleto";
  else if (pct1 === 1 || pct1 === 0) {
    estado = "degenerado";
    motivos.push(`Nunca varia: ${ones} de ${cells} puntajes son ${pct1 === 1 ? "1" : "0"}.`);
  } else if (isTemplate) {
    estado = "plantilla";
    motivos.push("El juez rellena una plantilla: no evalua cada caracteristica por separado. Se excluye.");
  } else if (pct1 >= thresholds.suspicious_pct1 || pct1 <= 1 - thresholds.suspicious_pct1) {
    estado = "sospechoso";
    motivos.push(`Casi no varia: ${(pct1 * 100).toFixed(1)} % de puntajes en 1.`);
  } else if (zerosWithoutJustification) estado = "sospechoso";

  return {
    estado,
    requerimientos_evaluados: reqsEvaluated.size,
    requerimientos_esperados: expected.length,
    puntajes: cells,
    pct_uno: pct1 === null ? null : Math.round(pct1 * 10000) / 100,
    ceros_sin_justificacion: zerosWithoutJustification,
    reqs_plantilla: templateReqs.length,
    fecha: doc.date ?? null,
    motivos,
  };
}

/**
 * Comprueba los jueces configurados contra lo persistido.
 * - Se toma el documento mas reciente por modelo (igual que consensus.mjs).
 * - `extra_models`: evaluaciones de modelos NO configurados (p. ej. de una corrida anterior): entrarian al consenso.
 * - `usable`: jueces ok o sospechosos (los degenerados, plantilla, incompletos y ausentes se excluyen y requieren decision humana).
 */
export function assessJudges(docs, expectedReqIds, models, thresholds = DEFAULT_THRESHOLDS) {
  const latest = new Map();
  for (const d of [...(docs || [])].sort((a, b) => toMs(b.date ?? b.fecha) - toMs(a.date ?? a.fecha))) {
    if (d.model !== undefined && d.model !== null && !latest.has(d.model)) latest.set(d.model, d);
  }
  const judges = models.map((model) => ({ model, ...judgeDiagnostics(latest.get(model), expectedReqIds, thresholds) }));
  const extra = [...latest.keys()].filter((m) => !models.includes(m)).sort();
  const usable = judges.filter((j) => j.estado === "ok" || j.estado === "sospechoso").map((j) => j.model);
  const excluded = judges.filter((j) => !usable.includes(j.model)).map((j) => ({ model: j.model, estado: j.estado }));
  const warnings = [];
  if (extra.length) warnings.push(`Hay evaluaciones de modelos no configurados que entrarian al consenso: ${extra.join(", ")}.`);
  if (judges.some((j) => j.estado === "sospechoso")) warnings.push("Hay jueces sospechosos (casi sin variacion): reportar su % de 1 junto al acuerdo.");
  return { ok: excluded.length === 0 && extra.length === 0, usable, excluded, extra_models: extra, judges, warnings };
}

/**
 * Lanza los jueces en paralelo y reintenta a los que no persistieron una evaluacion NUEVA y completa.
 * Una evaluacion anterior al inicio del intento no cuenta (evita dar por bueno a un juez cuya corrida fallo).
 * `runner(model, attempt)` y `fetchDocs()` son inyectables para probar sin LLM ni MongoDB.
 */
export async function runJudges({ models, runner, fetchDocs, expectedReqIds, thresholds = DEFAULT_THRESHOLDS, now = () => Date.now() }) {
  const runStart = now();
  const attemptsLog = {};
  await Promise.all(
    models.map(async (model) => {
      attemptsLog[model] = [];
      for (let attempt = 1; attempt <= thresholds.max_attempts; attempt++) {
        const startedAt = now();
        let outcome;
        try {
          outcome = await runner(model, attempt);
        } catch (err) {
          outcome = { exit_code: -1, error: String(err.message || err) };
        }
        const docs = (await fetchDocs()).filter((d) => d.model === model && toMs(d.date ?? d.fecha) >= startedAt);
        const diag = judgeDiagnostics(docs[0], expectedReqIds, thresholds);
        attemptsLog[model].push({ attempt, exit_code: outcome.exit_code ?? null, error: outcome.error ?? null, estado: diag.estado });
        // Un juez degenerado no se reintenta: el modelo responde asi; reintentar solo gasta tokens.
        if (diag.estado !== "ausente" && diag.estado !== "incompleto") break;
      }
    }),
  );
  // Evaluacion final: de los modelos configurados solo cuentan las de ESTA corrida (una anterior de un juez que
  // acaba de fallar no se da por buena). Los modelos no configurados se conservan para advertir del consenso.
  const all = await fetchDocs();
  const fresh = all.filter((d) => !models.includes(d.model) || toMs(d.date ?? d.fecha) >= runStart);
  const assessment = assessJudges(fresh, expectedReqIds, models, thresholds);
  const stale = assessment.excluded
    .map((e) => e.model)
    .filter((m) => all.some((d) => d.model === m && d.estado !== "en_curso" && toMs(d.date ?? d.fecha) < runStart));
  if (stale.length) {
    assessment.warnings.push(`consensus.mjs usaria la evaluacion ANTERIOR de: ${stale.join(", ")}. Reemplazarla o documentar la exclusion antes del consenso.`);
  }
  return { attempts: attemptsLog, assessment };
}

// --------------------------------------------------------------------------- //
// Entradas externas
// --------------------------------------------------------------------------- //

function runMongo(expr) {
  const out = execFileSync(
    "docker",
    ["exec", "-i", MONGO.container, "mongosh", "-u", MONGO.user, "-p", MONGO.pass, "--authenticationDatabase", MONGO.authDb, MONGO.db, "--quiet", "--eval", `print(EJSON.stringify(${expr}))`],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  const t = out.trim();
  return t ? plain(JSON.parse(t)) : null;
}

function plain(v) {
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") {
    if (typeof v.$date === "string") return v.$date;
    if (v.$date && typeof v.$date === "object" && typeof v.$date.$numberLong === "string") return new Date(Number(v.$date.$numberLong)).toISOString();
    if (typeof v.$numberLong === "string") return Number(v.$numberLong);
    if (typeof v.$numberInt === "string") return Number(v.$numberInt);
    if (typeof v.$numberDouble === "string") return Number(v.$numberDouble);
    const o = {};
    for (const [k, val] of Object.entries(v)) if (k !== "_id") o[k] = plain(val);
    return o;
  }
  return v;
}

const fetchEvaluations = (projectId) =>
  runMongo(`db.getCollection("quality_evaluations").find({ project_id: ${JSON.stringify(projectId)} }, { model: 1, estado: 1, evaluaciones_individuales: 1, evaluacion_conjunto: 1, date: 1 }).toArray()`) || [];

/** Requisitos vigentes: REQ-C funcionales no descartados (consolidations.requisitos[]). */
const fetchReqIds = (projectId) =>
  (runMongo(`db.getCollection("consolidations").aggregate([{ $match: { project_id: ${JSON.stringify(projectId)} } }, { $unwind: "$requisitos" }, { $match: { "requisitos.clasificacion": "funcional", "requisitos.estado_consolidacion": { $ne: "descartado" } } }, { $project: { _id: 0, id: "$requisitos.id" } }]).toArray()`) || []).map((d) => d.id).filter(Boolean).sort();

/**
 * Entorno del juez: opencode toma el directorio de trabajo de la variable PWD, no del
 * `cwd` del proceso. Si el lanzador corre desde otra carpeta, PWD apunta alli y el juez
 * falla en ~1 s con "Unexpected server error" (BIT-044). Se fija PWD al repo.
 */
export function judgeEnv(baseEnv = process.env, repoDir = REPO_DIR) {
  return { ...baseEnv, PWD: repoDir };
}

/** Ejecuta un juez por CLI. No imprime el payload ni la conversacion; solo devuelve el codigo de salida. */
function spawnJudge(projectId, model, timeoutMinutes) {
  const { cmd, args } = buildCommand(projectId, model);
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, { cwd: REPO_DIR, env: judgeEnv(), stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (c) => (stderr = (stderr + c).slice(-2000)));
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMinutes * 60000);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolvePromise({ exit_code: -1, error: String(err.message) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ exit_code: code, error: code === 0 ? null : stderr.trim().split("\n").slice(-2).join(" | ") });
    });
  });
}

// --------------------------------------------------------------------------- //
// main
// --------------------------------------------------------------------------- //

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  if (i >= 0) {
    const v = process.argv[i + 1];
    return v !== undefined && !v.startsWith("--") ? v : true;
  }
  return fallback;
}

function die(msg, code = 2) {
  console.error(`judges: ${msg}`);
  process.exit(code);
}

function render(report) {
  const L = ["", "============================================================", ` Jueces de calidad · perfil ${report.profile}`, "============================================================"];
  for (const j of report.assessment.judges) {
    L.push(` ${j.estado.toUpperCase().padEnd(11)} ${j.model}`);
    if (j.puntajes !== undefined) L.push(`             reqs ${j.requerimientos_evaluados}/${j.requerimientos_esperados} · puntajes ${j.puntajes} · % de 1: ${j.pct_uno ?? "-"}`);
    for (const m of j.motivos) L.push(`             - ${m}`);
  }
  for (const w of report.assessment.warnings) L.push(` * ${w}`);
  L.push(report.assessment.ok ? " RESULTADO: los 3 jueces son utilizables." : " RESULTADO: hay jueces que requieren decision (ver arriba). No calcular el consenso sin documentarlo.");
  L.push("");
  return L.join("\n");
}

async function main() {
  const mode = arg("--mode", "run");
  if (!["run", "check"].includes(mode)) die("--mode debe ser run o check.");
  const configFile = arg("--config", DEFAULT_CONFIG);
  const config = JSON.parse(readFileSync(configFile, "utf8"));
  let profile;
  try {
    const flag = arg("--profile", null);
    profile = resolveProfile(config, (flag === true ? null : flag) || process.env.JUDGES_PROFILE || null);
  } catch (err) {
    die(err.message);
  }

  const input = arg("--input");
  let projectId = arg("--project", null);
  let fetchDocs;
  let expected;
  if (input && input !== true) {
    const fx = JSON.parse(readFileSync(input, "utf8"));
    fetchDocs = async () => fx.quality_evaluations || [];
    expected = (fx.reqs || []).map((e) => (typeof e === "string" ? e : e.id));
  } else {
    if (!projectId || projectId === true) die("falta --project <PROJECT_ID> (o --input fixture.json).");
    fetchDocs = async () => fetchEvaluations(projectId);
    expected = fetchReqIds(projectId);
    if (!expected.length) die(`no hay requisitos consolidados vigentes (funcionales, no descartados) para project_id=${projectId}.`, 1);
  }

  const promptHash = existsSync(join(OPENCODE_DIR, "agents", "r-validador.md")) ? createHash("sha256").update(readFileSync(join(OPENCODE_DIR, "agents", "r-validador.md"))).digest("hex") : null;
  const report = { profile: profile.name, mode, validator_prompt_sha256: promptHash, models: profile.models };
  const onlyFlag = arg("--only", null);
  let toRun = profile.models;
  try {
    toRun = selectModels(profile.models, onlyFlag === true ? null : onlyFlag);
  } catch (err) {
    die(err.message);
  }
  if (toRun.length !== profile.models.length) report.only = toRun[0];

  if (mode === "run") {
    if (input && input !== true) die("--mode run no admite --input.");
    if (arg("--dry-run") === true) {
      report.dry_run = toRun.map((m) => {
        const { cmd, args } = buildCommand(projectId, m);
        return `${cmd} ${args.slice(0, 5).join(" ")} '<payload>'`;
      });
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    const result = await runJudges({
      models: toRun,
      runner: (model) => spawnJudge(projectId, model, profile.thresholds.timeout_minutes),
      fetchDocs,
      expectedReqIds: expected,
      thresholds: profile.thresholds,
    });
    report.attempts = result.attempts;
    // Con --only los demas jueces no se relanzaron: se comprueba el panel completo con lo ya persistido.
    report.assessment = report.only ? assessJudges(await fetchDocs(), expected, profile.models, profile.thresholds) : result.assessment;
  } else {
    report.assessment = assessJudges(await fetchDocs(), expected, profile.models, profile.thresholds);
  }

  console.error(render(report));
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.assessment.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
