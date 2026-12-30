#!/usr/bin/env node
/**
 * requirements/question-gate.mjs
 *
 * Compuerta Humana de PREGUNTAS y CONFLICTOS (kind "question" | "conflict") en lote. Es el equivalente de
 * review-gate.mjs para las decisiones que reportan los subagentes (r-elicitador, r-analista,
 * r-use-case-modelador). Motivo (BIT-085): pedirle al orquestador (LLM) que escriba a mano decenas de inserciones
 * hizo que se las saltara: en la corrida r2 las 45 preguntas y los 9 conflictos no quedaron en `human_decisions`.
 *
 * Conserva el esquema `human_decisions`: UN evento por pregunta/conflicto, append-only (apertura PENDING,
 * iteration 1; cierre RESOLVED | NO_RESUELTO, iteration 2). Solo inserta; nunca actualiza ni borra.
 * Los JSON de entrada se pasan por STDIN (heredoc), porque el orquestador no puede escribir archivos.
 *
 * `--module requirements|architecture` (por defecto requirements). En arquitectura la unica compuerta es la Fase 3
 * (`PHASE3-PROPOSALS`, con `subject_kind: "use_case"`); el `answer` del cierre es `{ strategy, selected_k, moves }` y la salida de
 * `close` trae `cierres[].id`, que se pasa como `params.human_decision_ref`.
 *
 * Modos:
 *   open   --project <ID> --phase <N>   stdin: [ { kind, key, fuente_id, source_agent, question, justification, proposed_default } ]
 *   close  --project <ID> --phase <N> [--rest default|no_response]
 *          stdin: [ { key, fuente_id, answer, resolution?, via? } ]   (las respuestas del usuario)
 *          Lo abierto que NO aparezca en stdin: con --rest default se cierra aceptando `proposed_default`
 *          (via "accepted_default"); con --rest no_response queda NO_RESUELTO; sin --rest el script falla y lista
 *          lo que falta (no se da por aceptado nada que la persona no haya dicho).
 *   status --project <ID> --phase <N>   cuenta abiertas / cerradas y lista las abiertas
 *
 * `kind`: "question" (subject_ref.kind "requirement") o "conflict" (subject_ref.kind "conflict").
 * `resolution` de una respuesta: "RESOLVED" (por defecto) o "NO_RESUELTO" (p. ej. "queda para el conflicto").
 */

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { insertEvents, runMongo } from "./review-gate.mjs";

const SUBJECT_KIND = { question: "requirement", conflict: "conflict" };
const SUBJECT_KINDS = ["requirement", "use_case", "conflict"];
const MODULES = ["requirements", "architecture"];
const subjectKind = (item) => item.subject_kind || SUBJECT_KIND[item.kind];
const idOf = (d) => `${d.subject_ref?.kind}|${d.subject_ref?.key}|${d.subject_ref?.fuente_id ?? ""}`;

// --------------------------------------------------------------------------- //
// Funciones puras (probadas en tests/question-gate.test.mjs)
// --------------------------------------------------------------------------- //

/** Eventos de preguntas/conflictos de una fase (kind question | conflict), por fecha. */
export function gateEvents(decisions, phase, module = "requirements") {
  return [...(decisions || [])]
    .filter((d) => (d.kind === "question" || d.kind === "conflict") && d.module === module && String(d.phase) === String(phase))
    .sort((a, b) => new Date(a.date) - new Date(b.date));
}

/** Abiertas: el ULTIMO evento de cada (subject_ref.kind, key, fuente_id) es PENDING. */
export function openItems(decisions, phase, module = "requirements") {
  const latest = new Map();
  for (const d of gateEvents(decisions, phase, module)) latest.set(idOf(d), d);
  return [...latest.values()].filter((d) => d.resolution === "PENDING");
}

function baseEvent(projectId, phase, item, now, module = "requirements") {
  return {
    id: randomUUID(),
    project_id: projectId,
    module,
    phase: String(phase),
    kind: item.kind,
    subject_ref: { kind: subjectKind(item), key: item.key, fuente_id: item.fuente_id ?? null },
    source_agent: item.source_agent,
    question: item.question,
    justification: item.justification ?? null,
    proposed_default: item.proposed_default ?? null,
    date: now,
  };
}

export function buildOpenings(projectId, phase, items, existingDecisions = [], now = new Date().toISOString(), module = "requirements") {
  if (!Array.isArray(items) || !items.length) throw new Error("open: stdin debe ser una lista no vacia de preguntas/conflictos.");
  const open = new Set(openItems(existingDecisions, phase, module).map(idOf));
  const seen = new Set();
  for (const it of items) {
    if (!SUBJECT_KIND[it.kind]) throw new Error(`kind invalido en ${it.key}: usar "question" o "conflict".`);
    for (const f of ["key", "source_agent", "question"]) if (!it[f]) throw new Error(`falta "${f}" en un item (${it.key ?? "sin key"}).`);
    if (it.subject_kind && !SUBJECT_KINDS.includes(it.subject_kind)) throw new Error(`subject_kind invalido en ${it.key}.`);
    const id = `${subjectKind(it)}|${it.key}|${it.fuente_id ?? ""}`;
    if (seen.has(id)) throw new Error(`item repetido en la entrada: ${it.key} (${it.fuente_id ?? "sin fuente"}).`);
    seen.add(id);
    if (open.has(id)) throw new Error(`ya tiene una apertura pendiente: ${it.key} (${it.fuente_id ?? "sin fuente"}).`);
  }
  return items.map((it) => ({ ...baseEvent(projectId, phase, it, now, module), decision: null, iteration: 1, resolution: "PENDING" }));
}

/**
 * Cierra lo abierto. `answers`: respuestas explicitas de la persona. `rest`: que hacer con lo abierto sin respuesta
 * ("default" = aceptar el supuesto propuesto; "no_response" = NO_RESUELTO; null = error).
 */
export function buildClosures(projectId, phase, open, answers, { rest = null, now = new Date().toISOString(), module = "requirements" } = {}) {
  if (!open.length) throw new Error(`no hay preguntas ni conflictos abiertos en la fase ${phase}.`);
  if (rest && !["default", "no_response"].includes(rest)) throw new Error('--rest debe ser "default" o "no_response".');
  const byKey = new Map();
  for (const o of open) {
    const k = `${o.subject_ref.key}|${o.subject_ref.fuente_id ?? ""}`;
    byKey.set(k, [...(byKey.get(k) || []), o]);
  }
  const answered = new Map();
  for (const a of answers || []) {
    if (!a.key) throw new Error("una respuesta no trae `key`.");
    const k = `${a.key}|${a.fuente_id ?? ""}`;
    const match = byKey.get(k);
    if (!match) throw new Error(`la respuesta ${a.key} (${a.fuente_id ?? "sin fuente"}) no corresponde a nada abierto.`);
    if (match.length > 1) throw new Error(`la respuesta ${a.key} (${a.fuente_id ?? "sin fuente"}) es ambigua: hay varios abiertos con esa clave.`);
    if (answered.has(k)) throw new Error(`respuesta repetida: ${a.key} (${a.fuente_id ?? "sin fuente"}).`);
    if (a.answer === undefined || a.answer === null || a.answer === "") throw new Error(`la respuesta ${a.key} no trae \`answer\`.`);
    if (a.resolution && !["RESOLVED", "NO_RESUELTO"].includes(a.resolution)) throw new Error(`resolution invalida en ${a.key}.`);
    answered.set(k, a);
  }
  const missing = open.filter((o) => !answered.has(`${o.subject_ref.key}|${o.subject_ref.fuente_id ?? ""}`));
  if (missing.length && !rest) {
    throw new Error(`faltan respuestas para: ${missing.map((m) => `${m.subject_ref.key} (${m.subject_ref.fuente_id ?? "sin fuente"})`).join(", ")}. Usa --rest default o --rest no_response.`);
  }
  return open.map((o) => {
    const k = `${o.subject_ref.key}|${o.subject_ref.fuente_id ?? ""}`;
    const a = answered.get(k);
    const ev = { ...baseEvent(projectId, phase, { kind: o.kind, subject_kind: o.subject_ref.kind, key: o.subject_ref.key, fuente_id: o.subject_ref.fuente_id, source_agent: o.source_agent, question: o.question, justification: o.justification, proposed_default: o.proposed_default }, now, module), iteration: 2 };
    if (a) {
      const resolution = a.resolution || "RESOLVED";
      return { ...ev, decision: { answer: a.answer, via: a.via || (resolution === "RESOLVED" ? "user_answer" : "deferred") }, resolution };
    }
    if (rest === "default") return { ...ev, decision: { answer: o.proposed_default, via: "accepted_default" }, resolution: "RESOLVED" };
    return { ...ev, decision: { answer: null, via: "no_response" }, resolution: "NO_RESUELTO" };
  });
}

export function summarize(decisions, phase, module = "requirements") {
  const latest = new Map();
  for (const d of gateEvents(decisions, phase, module)) latest.set(idOf(d), d);
  const out = { phase: String(phase), total: latest.size, pendientes: 0, resueltas: 0, no_resueltas: 0, por_via: {} };
  for (const d of latest.values()) {
    if (d.resolution === "PENDING") out.pendientes += 1;
    else if (d.resolution === "NO_RESUELTO") out.no_resueltas += 1;
    else out.resueltas += 1;
    const via = d.decision?.via;
    if (via) out.por_via[via] = (out.por_via[via] || 0) + 1;
  }
  return out;
}

// --------------------------------------------------------------------------- //
// main
// --------------------------------------------------------------------------- //

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v !== undefined && !v.startsWith("--") ? v : true;
}

function die(msg, code = 1) {
  console.error(`question-gate: ${msg}`);
  process.exit(code);
}

function readStdin() {
  let raw;
  try {
    raw = readFileSync(0, "utf8");
  } catch {
    die("no se pudo leer stdin; pasa el JSON con un heredoc <<'JSON'.", 2);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    die(`stdin no es JSON valido: ${err.message}`, 2);
  }
}

function main() {
  const mode = process.argv[2];
  const project = arg("--project");
  const phase = String(arg("--phase", ""));
  if (!["open", "close", "status"].includes(mode)) die("modo: open | close | status.", 2);
  if (!project || project === true) die("falta --project <PROJECT_ID>.", 2);
  if (!/^[0-9]+$/.test(phase)) die("--phase debe ser el numero de fase (ej. 1, 2, 3, 5).", 2);
  const module = String(arg("--module", "requirements"));
  if (!MODULES.includes(module)) die(`--module debe ser ${MODULES.join(" | ")}.`, 2);

  const decisions =
    runMongo(`db.getCollection("human_decisions").find({ project_id: ${JSON.stringify(project)}, module: ${JSON.stringify(module)}, kind: { $in: ["question", "conflict"] }, phase: ${JSON.stringify(phase)} }).toArray()`) || [];

  if (mode === "status") {
    console.log(JSON.stringify({ ...summarize(decisions, phase, module), module, abiertas: openItems(decisions, phase, module).map((d) => ({ key: d.subject_ref.key, fuente_id: d.subject_ref.fuente_id })) }, null, 2));
    return;
  }

  try {
    if (mode === "open") {
      const events = buildOpenings(project, phase, readStdin(), decisions, undefined, module);
      console.log(JSON.stringify({ module, phase, abiertas: insertEvents(events) }, null, 2));
      return;
    }
    const rest = arg("--rest");
    const events = buildClosures(project, phase, openItems(decisions, phase, module), readStdin(), { rest: rest === true ? null : rest, module });
    const by = {};
    for (const e of events) by[e.decision.via] = (by[e.decision.via] || 0) + 1;
    console.log(JSON.stringify({ module, phase, cerradas: insertEvents(events), por_via: by, no_resueltas: events.filter((e) => e.resolution === "NO_RESUELTO").length, cierres: events.map((e) => ({ key: e.subject_ref.key, fuente_id: e.subject_ref.fuente_id, id: e.id })) }, null, 2));
  } catch (err) {
    die(err.message, 1);
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
