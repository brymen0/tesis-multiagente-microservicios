#!/usr/bin/env node
/**
 * requirements/review-gate.mjs
 *
 * Compuertas de REVISION HUMANA en lote del modulo de Requerimientos (REQ-05 / DA-04):
 *   Fase 5-bis (phase "5"): modelo de casos de uso, COMPLETO.
 *   Fase 6-bis (phase "6"): especificaciones, por MUESTRA elegida con reglas fijas.
 *
 * Problema que resuelve: la revision caso por caso (57 + 57 = 114 decisiones) es inviable y degrada en
 * aprobacion ciega. Aqui la persona ve UNA presentacion y responde por excepcion ("aprobar todos salvo UC-012").
 * Se conserva la trazabilidad del esquema `human_decisions`: sigue habiendo UN evento por caso de uso
 * (apertura PENDING y cierre RESOLVED / NO_RESUELTO, append-only); lo que cambia es que los abre y cierra
 * este script en una sola operacion y que el cierre registra COMO se aprobo (`decision.via`):
 *   - "batch_default": aprobado por omision (la persona no lo objeto).
 *   - "batch_exception": la persona lo objeto y dio cambios.
 *   - "no_response": sin respuesta (resolution NO_RESUELTO).
 *
 * Modos:
 *   open    --project <ID> --phase 5|6 [--sample-size N] [--uc UC-1,UC-2]   abre las PENDING del alcance
 *   status  --project <ID> --phase 5|6                                       cuenta aprobadas/excepciones/pendientes
 *   close   --project <ID> --phase 5|6 [--except UC-1,UC-2 --changes-file f.json] [--no-response]
 *   relations --project <ID>                                             tabla Markdown de include/extend (solo lectura)
 *   granularity --project <ID>                                           tabla Markdown de casos posiblemente gruesos (B4; solo lectura)
 *   sample  --project <ID> [--sample-size N]                                 muestra base + casos con avisos de prohibición o
 *                                                                            verificaciones sin rama de fallo (A3) (no escribe)
 *
 * `--changes-file`: JSON { "UC-012": [ { "field": "nombre", "value": "..." } ] } con los cambios pedidos.
 * Con `--input fixture.json` (use_case_model + decisions) los modos `sample`, `relations` y `status` funcionan sin MongoDB.
 * Solo INSERTA eventos (append-only); nunca actualiza ni borra.
 */

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { unbranchedChecks } from "./spec-checks.mjs";

const MONGO = {
  container: process.env.REVIEW_MONGO_CONTAINER || "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: process.env.REVIEW_MONGO_DB || "tesis",
};

const PHASES = {
  "5": { label: "modelo de casos de uso", justification: "Revision humana obligatoria del modelo de casos de uso antes de especificar." },
  "6": { label: "especificacion", justification: "Revision humana por muestra de la especificacion de casos de uso." },
};

// --------------------------------------------------------------------------- //
// Funciones puras (probadas en tests/review-gate.test.mjs)
// --------------------------------------------------------------------------- //

/** Tabla de relaciones sin inferir evidencia ni alterar el modelo (direccion UML y ejecucion, D-001). */
export function renderRelations(model) {
  const cases = new Map((model.use_cases || []).map((u) => [u.id_uc, u]));
  const relations = (model.relationships || []).filter((r) => ["INCLUDE", "EXTEND"].includes(r.type))
    .slice().sort((a, b) => String(a.id_rel || "").localeCompare(String(b.id_rel || "")) ||
      a.source_id.localeCompare(b.source_id) || a.target_id.localeCompare(b.target_id) || a.type.localeCompare(b.type));
  if (!relations.length) return "No hay relaciones INCLUDE ni EXTEND en el modelo.";
  const cell = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\|/g, "&#124;").replace(/[\r\n]+/g, " ");
  const label = (id) => `${id}: ${cases.get(id)?.nombre || "[caso ausente del modelo]"}`;
  const refs = (id) => `${id}: ${(cases.get(id)?.req_ids || []).join(", ") || "sin REQ-C vinculados"}`;
  const rows = relations.map((r) => {
    const source = label(r.source_id), target = label(r.target_id);
    const condition = r.type === "INCLUDE" ? "Siempre (sin condición)" : (r.condition || "[condición no registrada]");
    const meaning = r.type === "INCLUDE"
      ? `Al ejecutar «${source}», siempre se ejecuta «${target}» como parte de su flujo.`
      : `Durante «${target}», se ejecuta «${source}» si se cumple: ${condition}.`;
    return [r.id_rel || "sin id", r.type, `${source} → ${target}`, meaning, condition, `${refs(r.source_id)}; ${refs(r.target_id)}`];
  });
  return [
    "Relaciones del modelo: la flecha es UML; la frase explica quién ejecuta a quién.",
    "REQ-C por caso: contexto vinculado a ambos casos; el modelo no guarda evidencia específica por relación.",
    "",
    "| Relación | Tipo | Flecha UML (origen → destino) | Significado durante la ejecución | Condición | REQ-C por caso |",
    "|---|---|---|---|---|---|",
    ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
  ].join("\n");
}

/** Grado de cada caso de uso: relaciones INCLUDE/EXTEND en las que participa (las mas conectadas arrastran mas errores). */
export function degreeByUc(model) {
  const degree = Object.fromEntries((model.use_cases || []).map((u) => [u.id_uc, 0]));
  for (const r of model.relationships || []) {
    if (r.type !== "INCLUDE" && r.type !== "EXTEND") continue;
    if (r.source_id in degree) degree[r.source_id] += 1;
    if (r.target_id in degree) degree[r.target_id] += 1;
  }
  return degree;
}

/** Tamano por defecto de la muestra: el mayor entre el numero de areas y el 20 % de los casos (tope: todos). */
export function defaultSampleSize(model) {
  const n = (model.use_cases || []).length;
  const areas = (model.areas || []).length;
  return Math.min(n, Math.max(areas, Math.ceil(0.2 * n)));
}

/**
 * Muestra determinista de casos de uso para la revision de especificaciones.
 * Regla: (1) el caso mas conectado de CADA area (ninguna area queda sin revisar); (2) se completa con los
 * casos mas conectados de todo el modelo hasta `size`. Empates por id_uc.
 */
export function pickSample(model, size = defaultSampleSize(model)) {
  const degree = degreeByUc(model);
  const byRank = [...(model.use_cases || [])].sort((a, b) => degree[b.id_uc] - degree[a.id_uc] || a.id_uc.localeCompare(b.id_uc));
  const chosen = new Map();
  const seenAreas = new Set();
  for (const u of byRank) {
    if (!seenAreas.has(u.area)) {
      seenAreas.add(u.area);
      chosen.set(u.id_uc, { id_uc: u.id_uc, area: u.area, grado: degree[u.id_uc], motivo: "mas conectado de su area" });
    }
  }
  for (const u of byRank) {
    if (chosen.size >= Math.max(size, seenAreas.size)) break;
    if (!chosen.has(u.id_uc)) chosen.set(u.id_uc, { id_uc: u.id_uc, area: u.area, grado: degree[u.id_uc], motivo: "alto grado de relaciones" });
  }
  return [...chosen.values()].sort((a, b) => a.id_uc.localeCompare(b.id_uc));
}

/**
 * B4: casos posiblemente gruesos, para la 5-bis. Señal para la persona, no veredicto.
 * Separa los REQ-C de cada caso en «reglas» (restricciones que el caso aplica; AG-01 las pone ahí a propósito y no
 * cuentan como objetivos) y «capacidades» (lo demás). Marca un caso si su nombre es del tipo «Gestionar X» o junta
 * dos acciones («Registrar y resolver…»), o si tiene muchas capacidades. Lista los marcados y los de más REQ-C.
 */
const RULE_RE = /\b(?:imped\w*|bloque\w*|limit\w*|unicamente|solo|exig\w*|deneg\w*|rechaz\w*|restring\w*|aplic\w*|no\s+(?:se\s+)?permit\w*|no\s+deb\w+|no\s+pued\w*|maximo|minimo|plazo|configurad\w*|requier\w*|autorizacion\s+previa)\b/;
const UMBRELLA_RE = /^(?:gestionar|administrar|manejar|mantener)\b/;
const TWO_ACTIONS_RE = /^\p{L}+(?:ar|er|ir)\b.*\by\s+\p{L}+(?:ar|er|ir)\b/u;
export function granularityReview(model, requirements = [], { top = 6, maxCapacities = 4 } = {}) {
  const norm = (v) => String(v ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const reqs = new Map(requirements.filter((r) => r.clasificacion === "funcional" && r.estado_consolidacion !== "descartado").map((r) => [r.id, r]));
  const rows = (model.use_cases || []).map((uc) => {
    const own = [...new Set(uc.req_ids || [])].map((id) => reqs.get(id)).filter(Boolean);
    const reglas = own.filter((r) => RULE_RE.test(norm(r.texto)));
    const capacidades = own.filter((r) => !RULE_RE.test(norm(r.texto)));
    const name = norm(uc.nombre);
    const motivos = [];
    if (UMBRELLA_RE.test(name)) motivos.push("nombre del tipo «Gestionar X»");
    if (TWO_ACTIONS_RE.test(name)) motivos.push("el nombre junta dos acciones");
    if (capacidades.length > maxCapacities) motivos.push(`${capacidades.length} capacidades`);
    return { id_uc: uc.id_uc, nombre: uc.nombre, area: uc.area, total: own.length, reglas: reglas.map((r) => r.id),
      capacidades: capacidades.map((r) => ({ id: r.id, texto: r.texto })), motivos };
  });
  const flagged = rows.filter((r) => r.motivos.length);
  const biggest = [...rows].sort((a, b) => b.total - a.total || a.id_uc.localeCompare(b.id_uc)).slice(0, top);
  const shown = [...new Map([...flagged, ...biggest].map((r) => [r.id_uc, r])).values()]
    .sort((a, b) => b.total - a.total || a.id_uc.localeCompare(b.id_uc));
  return { rows: shown, flagged: flagged.map((r) => r.id_uc) };
}

export function renderGranularity(review) {
  const lines = [
    "| Caso | REQ-C | Reglas | Capacidades (lo que el caso hace) | Señal |",
    "|---|---|---|---|---|",
  ];
  for (const r of review.rows) {
    const caps = r.capacidades.map((c) => `${c.id}: ${c.texto.replace(/\|/g, "/").slice(0, 90)}`).join("<br>");
    lines.push(`| ${r.id_uc} ${r.nombre} | ${r.total} | ${r.reglas.length} | ${caps || "—"} | ${r.motivos.join("; ") || "—"} |`);
  }
  lines.push("", "Las reglas (restricciones que el caso aplica) no cuentan como objetivos distintos. Pregunta: ¿alguno de estos casos junta objetivos, momentos o actores distintos y conviene dividirlo?");
  return lines.join("\n");
}

/** Señales léxicas para revisión humana, no diagnóstico de incumplimiento. */
export function prohibitionWarnings(model, specs = [], requirements = []) {
  const text = (value) => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const prohibition = /\b(?:imped(?:ir|ira|iran)|bloque(?:ar|ara|aran)|no\s+(?:se\s+)?permit(?:ir|ira|iran|e|en)|no\s+debe(?:ra|ran|n)?\s+permitir)\b/;
  const reqs = new Map(requirements.filter((r) => r.clasificacion === "funcional" && r.estado_consolidacion !== "descartado").map((r) => [r.id, r]));
  const byUc = new Map(specs.map((s) => [s.id_uc, s]));
  return (model.use_cases || []).flatMap((uc) => {
    const spec = byUc.get(uc.id_uc);
    if (!spec) return []; // la existencia de especificaciones se verifica por separado
    const hasPreconditions = (spec.preconditions || []).some((p) => {
      const normalized = text(p).trim().replace(/[.]+$/, "");
      return normalized && !["ninguna", "ninguno", "no aplica", "n/a", "sin precondiciones"].includes(normalized);
    });
    if (hasPreconditions || (spec.exception_flows || []).length) return [];
    const matches = [...new Set(uc.req_ids || [])].map((id) => reqs.get(id)).filter((r) => r && prohibition.test(text(r.texto)));
    return matches.length ? [{ id_uc: uc.id_uc, nombre: uc.nombre, req_ids: matches.map((r) => r.id),
      requisitos: matches.map((r) => ({ id: r.id, texto: r.texto })),
      aviso: "Requisito de prohibición sin precondiciones ni excepciones registradas.",
      revisar: "¿El flujo contempla la restricción? Puede estar en un paso o en un caso incluido; este aviso no demuestra un error." }] : [];
  }).sort((a, b) => a.id_uc.localeCompare(b.id_uc));
}

export function specificationReview(model, specs = [], requirements = [], size) {
  const warnings = prohibitionWarnings(model, specs, requirements);
  const selected = new Map(pickSample(model, size).map((row) => [row.id_uc, row]));
  const degree = degreeByUc(model);
  for (const warning of warnings) {
    const uc = (model.use_cases || []).find((u) => u.id_uc === warning.id_uc);
    const existing = selected.get(uc.id_uc);
    selected.set(uc.id_uc, { ...(existing || { id_uc: uc.id_uc, area: uc.area, grado: degree[uc.id_uc] }),
      motivo: existing ? `${existing.motivo}; aviso de prohibición sin precondiciones ni excepciones` : "aviso de prohibición sin precondiciones ni excepciones" });
  }
  // A3: las verificaciones que siguen sin rama de fallo tras la autovalidación del especificador entran en la muestra.
  const inModel = new Set((model.use_cases || []).map((u) => u.id_uc));
  const unbranched = unbranchedChecks(specs).filter((u) => inModel.has(u.id_uc));
  for (const u of unbranched) {
    const uc = (model.use_cases || []).find((x) => x.id_uc === u.id_uc);
    const existing = selected.get(u.id_uc);
    const motivo = "verificación sin rama de fallo";
    selected.set(u.id_uc, { ...(existing || { id_uc: uc.id_uc, area: uc.area, grado: degree[uc.id_uc] }),
      motivo: existing ? `${existing.motivo}; ${motivo}` : motivo });
  }
  return { sample: [...selected.values()].sort((a, b) => a.id_uc.localeCompare(b.id_uc)), warnings, unbranched_checks: unbranched };
}

/** Casos de uso con revision abierta: el ULTIMO evento (por fecha) de cada (fase, caso) es PENDING. */
export function pendingByPhase(decisions, phase) {
  const latest = new Map();
  const sorted = [...(decisions || [])]
    .filter((d) => d.kind === "review" && d.module === "requirements" && String(d.phase) === phase)
    .sort((a, b) => new Date(a.date) - new Date(b.date));
  for (const d of sorted) latest.set(d.subject_ref?.key, d);
  return [...latest.values()].filter((d) => d.resolution === "PENDING");
}

function baseEvent(projectId, phase, key, now) {
  return {
    id: randomUUID(),
    project_id: projectId,
    module: "requirements",
    phase,
    kind: "review",
    subject_ref: { kind: "use_case", key, fuente_id: null },
    source_agent: "r-orquestador",
    question: `Revise el caso de uso ${key} (${PHASES[phase].label}): ¿es correcto?`,
    justification: PHASES[phase].justification,
    proposed_default: { approved: true },
    date: now,
  };
}

export function buildOpenings(projectId, phase, ucIds, now = new Date().toISOString()) {
  return ucIds.map((key) => ({ ...baseEvent(projectId, phase, key, now), decision: null, iteration: 1, resolution: "PENDING" }));
}

/**
 * Cierra las revisiones abiertas. Los casos en `except` llevan los cambios pedidos (approved: false); el resto se
 * aprueba por omision. Con `noResponse` todo queda NO_RESUELTO (sin aprobar nada que nadie haya visto).
 */
export function buildClosures(projectId, phase, pending, { except = [], changes = {}, noResponse = false, now = new Date().toISOString() } = {}) {
  const keys = pending.map((p) => p.subject_ref.key);
  const unknown = except.filter((k) => !keys.includes(k));
  if (unknown.length) throw new Error(`Excepciones fuera del alcance abierto: ${unknown.join(", ")}.`);
  if (noResponse && except.length) throw new Error("--no-response no se combina con --except.");
  const noChanges = except.filter((k) => !(changes[k] && changes[k].length));
  if (noChanges.length) throw new Error(`Cada excepcion necesita sus cambios en --changes-file: ${noChanges.join(", ")}.`);
  return keys.map((key) => {
    const ev = { ...baseEvent(projectId, phase, key, now), iteration: 2 };
    if (noResponse) return { ...ev, decision: { approved: false, changes: [], via: "no_response" }, resolution: "NO_RESUELTO" };
    if (except.includes(key)) return { ...ev, decision: { approved: false, changes: changes[key], via: "batch_exception" }, resolution: "RESOLVED" };
    return { ...ev, decision: { approved: true, changes: [], via: "batch_default" }, resolution: "RESOLVED" };
  });
}

/**
 * Cobertura de una fase: cuantos casos tuvieron revision y cuantos se aprobaron por omision o con excepcion.
 * `ucs` es la lista de ids del modelo ACTUAL (o, por compatibilidad, solo su cantidad). Con la lista, las revisiones
 * de casos que ya no existen (eliminados o fusionados en la reinyeccion) no cuentan y se informan aparte, y los casos
 * nuevos sin revision aparecen en `sin_revision_ids`.
 */
export function coverage(decisions, phase, ucs) {
  const ids = Array.isArray(ucs) ? new Set(ucs) : null;
  const totalUcs = ids ? ids.size : ucs;
  const all = new Map();
  for (const d of [...(decisions || [])]
    .filter((x) => x.kind === "review" && x.module === "requirements" && String(x.phase) === phase)
    .sort((a, b) => new Date(a.date) - new Date(b.date))) all.set(d.subject_ref?.key, d);
  const latest = ids ? new Map([...all].filter(([k]) => ids.has(k))) : all;
  const out = { total_ucs: totalUcs, con_revision: latest.size, pendientes: 0, aprobados_por_omision: 0, con_excepcion: 0, no_resueltos: 0, sin_revision: totalUcs - latest.size };
  if (ids) {
    out.sin_revision_ids = [...ids].filter((k) => !latest.has(k)).sort();
    out.fuera_del_modelo = [...all.keys()].filter((k) => !ids.has(k)).sort();
  }
  for (const d of latest.values()) {
    if (d.resolution === "PENDING") out.pendientes += 1;
    else if (d.resolution === "NO_RESUELTO") out.no_resueltos += 1;
    else if (d.decision?.approved) out.aprobados_por_omision += 1;
    else out.con_excepcion += 1;
  }
  return out;
}

// --------------------------------------------------------------------------- //
// MongoDB
// --------------------------------------------------------------------------- //

export function runMongo(expr) {
  const out = execFileSync(
    "docker",
    ["exec", "-i", MONGO.container, "mongosh", "-u", MONGO.user, "-p", MONGO.pass, "--authenticationDatabase", MONGO.authDb, MONGO.db, "--quiet", "--eval", `print(EJSON.stringify(${expr}))`],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const t = out.trim();
  return t ? plain(JSON.parse(t)) : null;
}

export function plain(v) {
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") {
    if (typeof v.$date === "string") return v.$date;
    if (v.$date && typeof v.$date === "object" && typeof v.$date.$numberLong === "string") return new Date(Number(v.$date.$numberLong)).toISOString();
    if (typeof v.$numberLong === "string") return Number(v.$numberLong);
    if (typeof v.$numberInt === "string") return Number(v.$numberInt);
    const o = {};
    for (const [k, val] of Object.entries(v)) if (k !== "_id") o[k] = plain(val);
    return o;
  }
  return v;
}

const pid = (p) => JSON.stringify(p);
const loadModel = (p) => runMongo(`db.getCollection("use_case_model").findOne({ project_id: ${pid(p)} }) || null`);
const loadDecisions = (p, phase) =>
  runMongo(`db.getCollection("human_decisions").find({ project_id: ${pid(p)}, module: "requirements", kind: "review", phase: ${JSON.stringify(phase)} }).toArray()`) || [];

export function insertEvents(events) {
  const docs = events.map((e) => ({ ...e, date: "__DATE__" }));
  const json = JSON.stringify(docs).replaceAll('"__DATE__"', `new Date(${JSON.stringify(events[0]?.date ?? new Date().toISOString())})`);
  return runMongo(`Object.keys(db.getCollection("human_decisions").insertMany(${json}, { ordered: true }).insertedIds).length`);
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
const list = (v) => (v && v !== true ? String(v).split(",").map((s) => s.trim()).filter(Boolean) : []);

function die(msg, code = 2) {
  console.error(`review-gate: ${msg}`);
  process.exit(code);
}

function main() {
  const mode = process.argv[2];
  const project = arg("--project");
  const phase = String(arg("--phase", ""));
  const input = arg("--input");
  if (!["open", "status", "close", "sample", "relations", "granularity"].includes(mode)) die("modo: open | status | close | sample | relations | granularity.");
  if (!["sample", "relations", "granularity"].includes(mode) && !(phase in PHASES)) die("--phase debe ser 5 (modelo) o 6 (especificacion).");

  let model;
  let decisions;
  let specs = [], requirements = [];
  const needsSignals = mode === "sample" || mode === "granularity" || (mode === "open" && phase === "6" && !arg("--uc"));
  if (input && input !== true) {
    const fx = JSON.parse(readFileSync(input, "utf8"));
    model = fx.use_case_model;
    specs = fx.specs || [];
    requirements = fx.consolidations?.requisitos || fx.requirements || [];
    decisions = (fx.decisions || []).filter((d) => !phase || String(d.phase) === phase);
  } else {
    if (!project || project === true) die("falta --project <PROJECT_ID>.");
    model = loadModel(project);
    if (needsSignals) {
      specs = runMongo(`db.getCollection("use_case_specification").find({ project_id: ${pid(project)} }).toArray()`) || [];
      requirements = runMongo(`db.getCollection("consolidations").findOne({ project_id: ${pid(project)} })`)?.requisitos || [];
    }
    decisions = !["relations", "granularity"].includes(mode) && phase ? loadDecisions(project, phase) : [];
  }
  if (!model) die("no hay modelo de casos de uso para el proyecto.", 1);
  const ids = (model.use_cases || []).map((u) => u.id_uc);
  const sizeArg = arg("--sample-size");

  if (mode === "relations") {
    console.log(renderRelations(model));
    return;
  }

  if (mode === "granularity") {
    console.log(renderGranularity(granularityReview(model, requirements)));
    return;
  }

  if (mode === "sample") {
    const size = sizeArg && sizeArg !== true ? Number(sizeArg) : undefined;
    console.log(JSON.stringify({ total: ids.length, areas: (model.areas || []).length, ...specificationReview(model, specs, requirements, size) }, null, 2));
    return;
  }

  if (mode === "status") {
    console.log(JSON.stringify({ phase, ...coverage(decisions, phase, ids), pendientes_ids: pendingByPhase(decisions, phase).map((d) => d.subject_ref.key) }, null, 2));
    return;
  }

  if (mode === "open") {
    const only = list(arg("--uc"));
    const pending = pendingByPhase(decisions, phase).map((d) => d.subject_ref.key);
    let scope;
    if (only.length) {
      const bad = only.filter((k) => !ids.includes(k));
      if (bad.length) die(`casos de uso inexistentes: ${bad.join(", ")}.`);
      const dup = only.filter((k) => pending.includes(k));
      if (dup.length) die(`ya tienen una revision abierta: ${dup.join(", ")}.`, 1);
      scope = only;
    } else {
      if (decisions.length) die(`la fase ${phase} ya tiene eventos de revision; para reabrir casos usar --uc.`, 1);
      scope = phase === "5" ? ids : specificationReview(model, specs, requirements, sizeArg && sizeArg !== true ? Number(sizeArg) : undefined).sample.map((s) => s.id_uc);
    }
    const events = buildOpenings(project, phase, scope);
    const inserted = insertEvents(events);
    console.log(JSON.stringify({ phase, abiertas: inserted, alcance: scope.length === ids.length ? "todos" : "muestra", casos: scope }, null, 2));
    return;
  }

  // close
  const pending = pendingByPhase(decisions, phase);
  if (!pending.length) die(`no hay revisiones abiertas en la fase ${phase}.`, 1);
  const changesFile = arg("--changes-file");
  const changes = changesFile && changesFile !== true ? JSON.parse(readFileSync(changesFile, "utf8")) : {};
  let events;
  try {
    events = buildClosures(project, phase, pending, { except: list(arg("--except")), changes, noResponse: arg("--no-response") === true });
  } catch (err) {
    die(err.message, 1);
  }
  const inserted = insertEvents(events);
  const rejected = events.filter((e) => e.decision.via === "batch_exception").map((e) => e.subject_ref.key);
  console.log(JSON.stringify({ phase, cerradas: inserted, aprobadas_por_omision: events.filter((e) => e.decision.via === "batch_default").length, con_excepcion: rejected, no_resueltas: events.filter((e) => e.resolution === "NO_RESUELTO").length }, null, 2));
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
