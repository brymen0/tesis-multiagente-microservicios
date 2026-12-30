#!/usr/bin/env node
/**
 * requirements/validate-dependencies.mjs
 *
 * Validacion DETERMINISTA de las dependencias de datos que el especificador registra en cada caso de uso
 * (`use_case_specification.data_dependencies`, ARQ-17 / D-016). Una dependencia dice: "en este paso, este
 * caso de uso usa un dato (entidad del modelo de dominio) que pertenece a otro caso de uso". La arquitectura
 * las convierte despues, sin LLM, en `phase4_data_dependencies` de la Fase 4.
 *
 * Se ejecuta al CERRAR la Fase 6 (con todas las especificaciones guardadas) y tras la reinyeccion de la 6-bis:
 * el caso destino solo tiene que existir en el modelo de casos de uso, no hace falta que este especificado.
 *
 * Comprobaciones por dependencia:
 *   - `related_uc_id` existe en el modelo y no es el propio caso;
 *   - `entity` es una clase del modelo de dominio;
 *   - `flow` + `step` existen en la especificacion del propio caso y `text` aparece en ese paso
 *     (sin acentos ni mayusculas);
 *   - sin duplicados (mismo caso relacionado, entidad, flujo y paso).
 * Ademas avisa (sin error) de verificaciones sin rama de fallo (`unbranched_checks`, A3; ver spec-checks.mjs).
 * D-029: include/extend no demuestra redundancia. El juicio sobre lectura independiente pertenece
 * al especificador; este script valida lo registrado, no descubre omisiones semánticas.
 *
 * Uso:
 *   node .opencode/tools/requirements/validate-dependencies.mjs --project <ID>
 *   node .opencode/tools/requirements/validate-dependencies.mjs --input fixture.json   # sin MongoDB
 *
 * Fixture: { use_case_model, specs: [...], domain_model }. Salida JSON; codigo 1 si hay errores. No escribe.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { norm, stepsIndex } from "../architecture/validate-flow.mjs";
import { unbranchedChecks } from "./spec-checks.mjs";

const MONGO = {
  container: process.env.DEPS_MONGO_CONTAINER || "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: process.env.DEPS_MONGO_DB || "tesis",
};

const asArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

export function validateDependencies({ useCaseModel, specs, domainModel }) {
  const errors = [];
  const warnings = [];
  const ucIds = new Set(asArray(useCaseModel?.use_cases).map((u) => u.id_uc));
  const entities = new Set(asArray(domainModel?.clases).map((c) => norm(c.nombre)));
  // D-026: el modelo de dominio es obligatorio; sin el no se puede comprobar ninguna entidad.
  if (!entities.size) errors.push("falta el modelo de dominio (o no tiene clases): r-dominio es obligatorio y sin el no se pueden validar las entidades de las dependencias de datos.");

  let total = 0;
  let withDeps = 0;
  for (const spec of asArray(specs)) {
    const deps = asArray(spec.data_dependencies);
    if (!deps.length) continue;
    withDeps += 1;
    const steps = stepsIndex(spec);
    const seen = new Set();
    for (const d of deps) {
      total += 1;
      const id = `${spec.id_uc} -> ${d.related_uc_id} (${d.entity})`;
      const err = (m) => errors.push(`${id}: ${m}`);
      if (!ucIds.has(d.related_uc_id)) err(`el caso destino ${d.related_uc_id} no existe en el modelo de casos de uso.`);
      if (d.related_uc_id === spec.id_uc) err("un caso de uso no depende de si mismo.");
      if (!entities.has(norm(d.entity))) err(`la entidad "${d.entity}" no es una clase del modelo de dominio.`);
      const desc = steps.get(`${d.flow}|${d.step}`);
      if (desc === undefined) err(`el paso ${d.flow}/${d.step} no existe en la especificacion de ${spec.id_uc}.`);
      else if (!String(d.text ?? "").trim() || !norm(desc).includes(norm(d.text))) err(`la cita no aparece en el paso ${d.flow}/${d.step}.`);
      const key = JSON.stringify([d.related_uc_id, norm(d.entity), d.flow, d.step]);
      if (seen.has(key)) err("dependencia duplicada (mismo caso relacionado, entidad, flujo y paso).");
      seen.add(key);
    }
  }
  // A3: verificaciones sin rama de fallo. Avisos para que el especificador agregue la excepción mínima o lo justifique;
  // no cambian `ok`.
  const unbranched = unbranchedChecks(specs);
  for (const u of unbranched) {
    const donde = [...u.pasos.map((p) => `paso ${p.step}`), ...u.externos.map((x) => `consulta a ${x.external_system} (paso ${x.step})`)];
    warnings.push(`${u.id_uc}: verificación sin rama de fallo en ${donde.join(", ")}.`);
  }
  return { ok: errors.length === 0, dependencies: total, use_cases_with_dependencies: withDeps, errors, warnings, unbranched_checks: unbranched };
}

function runMongo(expr) {
  const out = execFileSync(
    "docker",
    ["exec", "-i", MONGO.container, "mongosh", "-u", MONGO.user, "-p", MONGO.pass, "--authenticationDatabase", MONGO.authDb, MONGO.db, "--quiet", "--eval", `print(EJSON.stringify(${expr}))`],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const t = out.trim();
  return t ? JSON.parse(t) : null;
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : null;
}

function main() {
  const input = arg("--input");
  const project = arg("--project");
  let data;
  if (input) {
    const fx = JSON.parse(readFileSync(input, "utf8"));
    data = { useCaseModel: fx.use_case_model, specs: fx.specs, domainModel: fx.domain_model };
  } else {
    if (!project || !/^[0-9a-zA-Z_-]{1,64}$/.test(project)) {
      console.error("Uso: --project <PROJECT_ID> | --input fixture.json");
      process.exit(2);
    }
    const pid = JSON.stringify(project);
    data = {
      useCaseModel: runMongo(`db.getCollection("use_case_model").findOne({ project_id: ${pid} }) || null`),
      specs: runMongo(`db.getCollection("use_case_specification").find({ project_id: ${pid} }).toArray()`) || [],
      domainModel: runMongo(`db.getCollection("domain_model").findOne({ project_id: ${pid} }) || null`),
    };
  }
  const result = validateDependencies(data);
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exit(1);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
