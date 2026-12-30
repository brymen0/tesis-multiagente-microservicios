#!/usr/bin/env node
/**
 * requirements/validate-areas.mjs
 *
 * Validacion DETERMINISTA de las areas funcionales del modelo de casos de uso (D-007).
 * Solo lectura sobre MongoDB: nunca escribe ni elimina documentos.
 *
 * Errores (ok = false, exit 1):
 *   - un caso de uso sin area, o con un area que no esta en la lista `areas`;
 *   - un area de la lista sin ningun caso de uso;
 *   - nombres de area repetidos (sin distinguir mayusculas ni acentos);
 *   - un area con un solo caso de uso.
 * Avisos (no bloquean):
 *   - un area con menos de 3 o mas de 12 casos de uso.
 *
 * Uso:
 *   node .opencode/tools/requirements/validate-areas.mjs --project <PROJECT_ID>
 *   node .opencode/tools/requirements/validate-areas.mjs --project <ID> --input modelo.json
 *
 * Opcion:
 *   --input <FILE>  Lee el documento del modelo de casos de uso (use_cases, areas) de un JSON local
 *                   en vez de MongoDB. Solo para pruebas: ver tools/requirements/tests/.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const MONGO = {
  container: "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: process.env.AREAS_MONGO_DB || "tesis",
};

// Umbrales de aviso por area individual.
const AREA_OUTLIER_LOW = 3;
const AREA_OUTLIER_HIGH = 12;

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  if (i >= 0) {
    const v = process.argv[i + 1];
    return v !== undefined && !v.startsWith("--") ? v : true;
  }
  return fallback;
}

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
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const trimmed = out.trim();
  if (!trimmed) return null;
  return JSON.parse(trimmed);
}

// Clave de comparacion: sin mayusculas, sin acentos y sin espacios sobrantes.
function norm(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function validate(model) {
  const errors = [];
  const warnings = [];
  const useCases = Array.isArray(model?.use_cases) ? model.use_cases : [];
  const areas = Array.isArray(model?.areas) ? model.areas : [];
  const n = useCases.length;

  if (n === 0) errors.push("El modelo no tiene casos de uso.");
  if (areas.length === 0) errors.push("El modelo no tiene lista de areas (`areas`).");

  // Lista de areas: nombres unicos.
  const byKey = new Map();
  for (const a of areas) {
    const key = norm(a?.nombre);
    if (!key) {
      errors.push("Hay un area sin nombre en la lista `areas`.");
      continue;
    }
    if (byKey.has(key)) errors.push(`Area repetida en la lista: "${a.nombre}" y "${byKey.get(key).nombre}".`);
    else byKey.set(key, { nombre: a.nombre, casos: [] });
  }

  // Asignacion de casos de uso.
  for (const uc of useCases) {
    const id = uc?.id_uc ?? "?";
    const key = norm(uc?.area);
    if (!key) {
      errors.push(`${id}: caso de uso sin area.`);
      continue;
    }
    const entry = byKey.get(key);
    if (!entry) {
      errors.push(`${id}: el area "${uc.area}" no esta en la lista de areas.`);
      continue;
    }
    entry.casos.push(id);
  }

  const sizes = {};
  for (const { nombre, casos } of byKey.values()) {
    sizes[nombre] = casos.length;
    if (casos.length === 0) errors.push(`El area "${nombre}" no tiene casos de uso.`);
    else if (casos.length === 1) errors.push(`El area "${nombre}" tiene un solo caso de uso (${casos[0]}).`);
    else if (casos.length < AREA_OUTLIER_LOW) warnings.push(`El area "${nombre}" tiene solo ${casos.length} casos de uso.`);
    else if (casos.length > AREA_OUTLIER_HIGH) warnings.push(`El area "${nombre}" tiene ${casos.length} casos de uso (mas de ${AREA_OUTLIER_HIGH}).`);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: { use_cases: n, areas: byKey.size, sizes },
  };
}

function main() {
  const projectId = arg("--project");
  const input = arg("--input");
  if (!input && (!projectId || projectId === true)) {
    console.error("Uso: --project <PROJECT_ID> [--input modelo.json]");
    process.exit(2);
  }
  let model;
  if (input && input !== true) {
    model = JSON.parse(readFileSync(input, "utf8"));
  } else {
    const pid = JSON.stringify(projectId);
    model = runMongo(`db.getCollection("use_case_model").findOne({ project_id: ${pid} }) || null`);
    if (!model) {
      console.error(`No hay modelo de casos de uso para project_id=${projectId}.`);
      process.exit(2);
    }
  }
  const result = validate(model);
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exit(1);
}

// Solo ejecuta main() al invocarlo por CLI (permite importar `validate` en pruebas).
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
