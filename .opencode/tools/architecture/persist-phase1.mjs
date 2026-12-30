#!/usr/bin/env node
/**
 * architecture/persist-phase1.mjs
 *
 * Persistencia DETERMINISTA y ATOMICA de la entrada de UN caso de uso en la Fase 1 del 4SRS-MSLA
 * (`components_derivation`, `phase: 1`, arreglo `phase1_local_identification`).
 *
 * Por que existe (ARQ-03): la Fase 1 lanza un agente por caso de uso, hasta 3 a la vez, y todos escriben en
 * el MISMO documento. Un `$set` del arreglo completo hace que la ultima escritura pise a las demas. Este script
 * reemplaza o anade la entrada de un caso en UNA sola operacion atomica de MongoDB (actualizacion con pipeline),
 * asi que escrituras simultaneas de casos distintos no se pierden. Es idempotente: repetir el caso lo reemplaza.
 * El LLM no arma el comando de persistencia: solo entrega su entrada.
 *
 * Uso:
 *   # persistir la entrada de un caso (JSON por archivo o por stdin con "-")
 *   node .opencode/tools/architecture/persist-phase1.mjs --project <ID> --use-case UC-009 --entry-file entrada.json
 *   node .opencode/tools/architecture/persist-phase1.mjs --project <ID> --use-case UC-009 --entry-file - <<'JSON'
 *   { "id_uc": "UC-009", "pattern": "icd", "objects": [ { "type": "interfaz", "name": "...", "justification": "..." } ] }
 *   JSON
 *
 *   # verificar que hay exactamente una entrada por caso de uso del modelo
 *   node .opencode/tools/architecture/persist-phase1.mjs --mode check --project <ID>
 *
 * Variables de entorno (solo para pruebas): PHASE1_MONGO_CONTAINER, PHASE1_MONGO_DB.
 * Nunca elimina documentos.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const MONGO = {
  container: process.env.PHASE1_MONGO_CONTAINER || "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: process.env.PHASE1_MONGO_DB || "tesis",
};

const ID_RE = /^[0-9a-zA-Z_-]{1,64}$/;
const UC_RE = /^[0-9a-zA-Z_.-]{1,64}$/;
const TYPES = { interfaz: "i", control: "c", dato: "d" };
const ENTRY_KEYS = new Set(["id_uc", "pattern", "objects"]);
const OBJECT_KEYS = new Set(["type", "name", "justification"]);

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  if (i >= 0) {
    const v = process.argv[i + 1];
    return v !== undefined && (v === "-" || !v.startsWith("--")) ? v : true;
  }
  return fallback;
}

function fail(message, code = 1) {
  console.error(`persist-phase1: ${message}`);
  process.exit(code);
}

// --------------------------------------------------------------------------- //
// Validacion de la entrada (schema components_derivation, Fase 1)
// --------------------------------------------------------------------------- //

export function validateEntry(entry, useCase) {
  const errors = [];
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return ["La entrada debe ser un objeto JSON."];
  for (const k of Object.keys(entry)) if (!ENTRY_KEYS.has(k)) errors.push(`Campo no permitido en la entrada: "${k}".`);
  if (entry.id_uc !== useCase) errors.push(`id_uc "${entry.id_uc}" no coincide con --use-case "${useCase}".`);

  const objects = Array.isArray(entry.objects) ? entry.objects : null;
  if (!objects) errors.push("`objects` debe ser un arreglo (vacio si no sobrevive ningun objeto).");

  const letters = [];
  for (const [i, o] of (objects || []).entries()) {
    if (!o || typeof o !== "object") {
      errors.push(`objects[${i}] debe ser un objeto.`);
      continue;
    }
    for (const k of Object.keys(o)) if (!OBJECT_KEYS.has(k)) errors.push(`Campo no permitido en objects[${i}]: "${k}".`);
    if (!(o.type in TYPES)) errors.push(`objects[${i}].type "${o.type}" no es interfaz | control | dato.`);
    else letters.push(TYPES[o.type]);
    if (!String(o.name ?? "").trim()) errors.push(`objects[${i}].name vacio.`);
    if (!String(o.justification ?? "").trim()) errors.push(`objects[${i}].justification vacia.`);
  }
  if (new Set(letters).size !== letters.length) errors.push("Hay mas de un objeto del mismo tipo (se persiste uno por tipo).");

  // `pattern` es el espejo de los tipos que sobrevivieron (i, c, d) o "Ø" si no sobrevive ninguno.
  const pattern = entry.pattern;
  if (typeof pattern !== "string") errors.push("`pattern` debe ser una cadena.");
  else if (letters.length === 0) {
    if (pattern !== "Ø") errors.push('Sin objetos, `pattern` debe ser "Ø".');
  } else if ([...pattern].sort().join("") !== [...letters].sort().join("")) {
    errors.push(`pattern "${pattern}" no corresponde a los tipos persistidos (${[...letters].sort().join("")}).`);
  }
  return errors;
}

// Compara las entradas persistidas con los casos de uso esperados.
export function checkEntries(expectedIds, entries) {
  const seen = new Map();
  for (const e of entries || []) seen.set(e.id_uc, (seen.get(e.id_uc) || 0) + 1);
  const expected = new Set(expectedIds);
  const missing = expectedIds.filter((id) => !seen.has(id)).sort();
  const extra = [...seen.keys()].filter((id) => !expected.has(id)).sort();
  const duplicates = [...seen].filter(([, n]) => n > 1).map(([id]) => id).sort();
  return {
    ok: missing.length === 0 && extra.length === 0 && duplicates.length === 0,
    expected: expectedIds.length,
    entries: (entries || []).length,
    missing,
    extra,
    duplicates,
  };
}

// --------------------------------------------------------------------------- //
// MongoDB (mongosh via docker exec)
// --------------------------------------------------------------------------- //

function runMongo(expr) {
  const out = execFileSync(
    "docker",
    [
      "exec",
      "-i",
      MONGO.container,
      "mongosh",
      "-u",
      MONGO.user,
      "-p",
      MONGO.pass,
      "--authenticationDatabase",
      MONGO.authDb,
      MONGO.db,
      "--quiet",
      "--eval",
      `print(EJSON.stringify(${expr}))`,
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
  );
  const trimmed = out.trim();
  return trimmed ? JSON.parse(trimmed) : null;
}

// Una sola operacion atomica: quita la entrada previa del caso (si existe), anade la nueva y ordena por id_uc.
export function buildUpdateExpression(projectId, useCase, entry, newId) {
  const pid = JSON.stringify(projectId);
  const uc = JSON.stringify(useCase);
  return (
    `db.getCollection("components_derivation").updateOne(` +
    `{ project_id: ${pid}, module: "architecture", phase: 1 }, ` +
    `[ { $set: {` +
    ` project_id: { $literal: ${pid} }, module: "architecture", phase: 1,` +
    ` phase_label: "phase1_local_identification",` +
    ` id: { $ifNull: ["$id", { $literal: ${JSON.stringify(newId)} }] },` +
    ` date: "$$NOW",` +
    ` phase1_local_identification: { $sortArray: { sortBy: { id_uc: 1 }, input: { $concatArrays: [` +
    ` { $filter: { input: { $ifNull: ["$phase1_local_identification", []] }, as: "e",` +
    ` cond: { $ne: ["$$e.id_uc", { $literal: ${uc} }] } } },` +
    ` [ { $literal: ${JSON.stringify(entry)} } ] ] } } }` +
    ` } } ], { upsert: true })`
  );
}

function ensureUniqueIndex() {
  // Evita dos documentos de Fase 1 si dos agentes crean el documento a la vez. Idempotente.
  try {
    runMongo(
      `db.getCollection("components_derivation").createIndex(` +
        `{ project_id: 1, module: 1, phase: 1 }, { unique: true, name: "uniq_project_module_phase" })`,
    );
  } catch (err) {
    console.error(`persist-phase1: aviso: no se pudo crear el indice unico (${String(err.stderr || err.message).split("\n")[0]})`);
  }
}

function persist(projectId, useCase, entry) {
  ensureUniqueIndex();
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      return runMongo(buildUpdateExpression(projectId, useCase, entry, randomUUID()));
    } catch (err) {
      lastError = err;
      const text = String(err.stderr || "") + String(err.stdout || "") + String(err.message || "");
      if (!/E11000|duplicate key/i.test(text)) break; // solo se reintenta la carrera de creacion del documento
    }
  }
  throw lastError;
}

function readEntry(source) {
  const raw = source === "-" ? readFileSync(0, "utf8") : readFileSync(source, "utf8");
  try {
    return JSON.parse(raw);
  } catch (err) {
    fail(`la entrada no es JSON valido: ${err.message}`);
  }
}

// --------------------------------------------------------------------------- //
// main
// --------------------------------------------------------------------------- //

function main() {
  const projectId = arg("--project");
  if (!projectId || projectId === true || !ID_RE.test(projectId)) fail("falta --project <PROJECT_ID> valido.", 2);
  const mode = arg("--mode", "persist");

  if (mode === "check") {
    const pid = JSON.stringify(projectId);
    const model = runMongo(`db.getCollection("use_case_model").findOne({ project_id: ${pid} }, { "use_cases.id_uc": 1 }) || null`);
    if (!model) fail(`no hay modelo de casos de uso para project_id=${projectId}.`, 2);
    const doc = runMongo(
      `db.getCollection("components_derivation").findOne({ project_id: ${pid}, module: "architecture", phase: 1 }, ` +
        `{ "phase1_local_identification.id_uc": 1 }) || null`,
    );
    const expected = (model.use_cases || []).map((u) => u.id_uc).filter(Boolean);
    const result = checkEntries(expected, doc?.phase1_local_identification || []);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exit(1);
    return;
  }

  if (mode !== "persist") fail("--mode debe ser persist o check.", 2);
  const useCase = arg("--use-case");
  const entryFile = arg("--entry-file");
  if (!useCase || useCase === true || !UC_RE.test(useCase)) fail("falta --use-case <id_uc> valido.", 2);
  if (!entryFile || entryFile === true) fail("falta --entry-file <archivo | ->.", 2);

  const entry = readEntry(entryFile);
  const errors = validateEntry(entry, useCase);
  if (errors.length) {
    console.log(JSON.stringify({ ok: false, errors }, null, 2));
    process.exit(1);
  }
  const res = persist(projectId, useCase, entry);
  console.log(JSON.stringify({ ok: true, id_uc: useCase, pattern: entry.pattern, objects: entry.objects.length, matched: res?.matchedCount, upserted: Boolean(res?.upsertedId) }));
}

// Solo ejecuta main() al invocarlo por CLI (permite importar las funciones en pruebas).
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
