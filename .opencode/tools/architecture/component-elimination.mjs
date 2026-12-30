#!/usr/bin/env node
/**
 * architecture/component-elimination.mjs
 *
 * Parte DETERMINISTA de los Pasos 1 y 2 del 4SRS-MSLA (Santos et al., 2019; micro-pasos de Machado et al., 2005).
 * No usa LLM. El agente `d-component-elimination` hace la parte con juicio (excepciones, nombre, descripción,
 * representación, eliminación global y renombrado).
 *
 *   Paso 1 (creación): tres componentes por caso de uso, con id determinista C-<id_uc>-i|c|d.
 *   Micro-paso 2i (clasificación) y 2ii (eliminación local):
 *     - interfaz: sobrevive si el caso tiene un actor asociado o participa en un include/extend (origen o
 *       destino). Regla mecánica: el script la decide.
 *     - control y dato: el script los PROPONE como sobrevivientes con su evidencia. Cuando la evidencia es débil
 *       los marca `review` para que el agente confirme o los elimine (la única regla con juicio: «solo avisa o
 *       redirige, sin lógica ni datos persistentes»).
 *
 * Modos:
 *   --mode propose --project <ID> [--persist]   calcula la Fase 1; con --persist la guarda (reemplaza el arreglo
 *                                               completo de la Fase 1 del proyecto). Sin --persist no escribe.
 *   --mode check   --project <ID>               valida la Fase 1 contra el modelo y la cobertura de la Fase 2.
 *   --input fixture.json                        sin MongoDB (pruebas): { model, specs, phase1?, phase2? }
 *
 * Las excepciones que decide el agente se guardan con persist-phase1.mjs (una entrada por caso, atómica).
 * Variables de entorno (solo pruebas): ELIMINATION_MONGO_CONTAINER, ELIMINATION_MONGO_DB.
 * Salida: JSON. Código 1 si hay errores. Nunca elimina documentos.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { checkEntries } from "./persist-phase1.mjs";

const MONGO = {
  container: process.env.ELIMINATION_MONGO_CONTAINER || "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: process.env.ELIMINATION_MONGO_DB || "tesis",
};

const ID_RE = /^[0-9a-zA-Z_-]{1,64}$/;
const TYPES = { interfaz: "i", control: "c", dato: "d" };
const ORDER = ["interfaz", "control", "dato"];
const SUFFIX = { interfaz: "Interface", control: "Control", dato: "Data" };
const STOP = new Set(["de", "del", "la", "el", "los", "las", "y", "o", "por", "para", "a", "al", "en", "con", "un", "una", "su", "sus"]);
// Verbos de operación CRUD o de consulta (regla c del control) y de solo aviso (regla de no supervivencia).
const CRUD_RE = /^(registrar|crear|actualizar|modificar|eliminar|gestionar|configurar|asignar|programar|reservar|retirar|cargar|importar|consultar|listar|obtener|buscar|generar|exportar|clasificar|autorizar|verificar)\b/i;
const NOTIFY_RE = /^(notificar|enviar|avisar|recordar|alertar)\b/i;
const asArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

/** Nombre local mecánico: frase del caso en PascalCase sin acentos ni palabras vacías, más el sufijo del tipo. */
export function localName(ucName, type) {
  const words = String(ucName ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w && !STOP.has(w.toLowerCase()));
  const base = words.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join("") || "Caso";
  return `${base}${SUFFIX[type]}`;
}

/** Letras del patrón en el orden del método (i, c, d) o «Ø» si no sobrevive ninguno. */
export function patternOf(types) {
  const letters = ORDER.filter((t) => types.includes(t)).map((t) => TYPES[t]).join("");
  return letters || "Ø";
}

/**
 * Propone la Fase 1 de todos los casos del modelo.
 * Devuelve { entries, review, errors } donde `entries` cumple el esquema de la Fase 1 y `review` lista, por caso,
 * los objetos con evidencia débil que el agente debe confirmar.
 */
export function propose({ model, specs }) {
  const errors = [];
  const useCases = asArray(model?.use_cases);
  if (!useCases.length) errors.push("El modelo de casos de uso no tiene casos.");
  const rels = asArray(model?.relationships);
  const actorIds = new Set(asArray(model?.actors).map((a) => a.id_actor ?? a.id).filter(Boolean));
  const specOf = new Map(asArray(specs).map((s) => [s.id_uc, s]));

  // Quién produce datos que otros casos leen (dueño en data_dependencies ajenas).
  const producedFor = new Map();
  for (const s of asArray(specs)) {
    for (const d of asArray(s.data_dependencies)) {
      if (!d?.related_uc_id) continue;
      if (!producedFor.has(d.related_uc_id)) producedFor.set(d.related_uc_id, new Set());
      producedFor.get(d.related_uc_id).add(d.entity);
    }
  }

  const entries = [];
  const review = [];
  for (const uc of useCases) {
    const id = uc.id_uc;
    const spec = specOf.get(id);
    if (!spec) errors.push(`${id}: no tiene especificación; la Fase 1 necesita sus flujos.`);
    const objects = [];

    // Interfaz (regla mecánica).
    const actorRel = rels.filter((r) => r.type === "ASSOCIATION" && r.target_id === id && actorIds.has(r.source_id));
    const ucRel = rels.filter((r) => (r.type === "INCLUDE" || r.type === "EXTEND") && (r.source_id === id || r.target_id === id));
    if (actorRel.length || ucRel.length) {
      const ev = [];
      if (actorRel.length) ev.push(`asociado a ${actorRel.map((r) => r.source_id).join(", ")}`);
      if (ucRel.length) ev.push(`participa en ${ucRel.map((r) => `${r.type.toLowerCase()} ${r.source_id}→${r.target_id}`).join(", ")}`);
      objects.push({ type: "interfaz", name: localName(uc.nombre, "interfaz"), justification: `Sobrevive (regla de interfaz, 2ii): ${ev.join("; ")}.` });
    }

    // Control (propuesta con evidencia).
    const nAlt = asArray(spec?.alternative_flows).length;
    const nOpt = asArray(spec?.optional_flows).length;
    const nExc = asArray(spec?.exception_flows).length;
    const systemSteps = asArray(spec?.main_flow).filter((st) => String(st?.actor ?? "").toLowerCase() === "sistema").length;
    const consumes = asArray(spec?.data_dependencies).map((d) => d.entity).filter(Boolean);
    const produces = [...(producedFor.get(id) ?? [])];
    const verb = String(uc.nombre ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").trim();
    const crud = CRUD_RE.exec(verb)?.[1];
    const notifyOnly = NOTIFY_RE.test(verb) && !produces.length;
    const ctrlEv = [];
    if (nAlt + nOpt + nExc) ctrlEv.push(`${nAlt} alternativos, ${nOpt} opcionales y ${nExc} de excepción`);
    if (crud) ctrlEv.push(`operación CRUD o de consulta («${crud.toLowerCase()}»)`);
    if (systemSteps) ctrlEv.push(`${systemSteps} pasos del sistema en el flujo principal`);
    if (consumes.length || produces.length) ctrlEv.push("opera sobre datos persistentes");
    const weakControl = nAlt + nOpt + nExc === 0 && (notifyOnly || (!crud && systemSteps <= 1 && !consumes.length && !produces.length));
    objects.push({
      type: "control",
      name: localName(uc.nombre, "control"),
      justification: `Propuesto (regla de control, 2ii): ${ctrlEv.join("; ") || "sin evidencia de lógica ni de datos"}.`,
    });

    // Dato (propuesta con evidencia).
    const success = asArray(spec?.postconditions?.success).length;
    const datoEv = [];
    if (produces.length) datoEv.push(`otros casos leen ${[...new Set(produces)].join(", ")} que produce`);
    if (consumes.length) datoEv.push(`lee ${[...new Set(consumes)].join(", ")}`);
    if (success) datoEv.push(`${success} poscondiciones de éxito`);
    const weakDato = notifyOnly || (!produces.length && !consumes.length && !success);
    objects.push({
      type: "dato",
      name: localName(uc.nombre, "dato"),
      justification: `Propuesto (regla de dato, 2ii): ${datoEv.join("; ") || "sin evidencia de datos persistentes"}.`,
    });

    const flags = [];
    if (weakControl) flags.push({ object_id: `C-${id}-c`, type: "control", reason: notifyOnly ? "el caso parece solo avisar y ningún otro caso lee datos que produzca" : "sin flujos alternativos, opcionales ni de excepción, sin operación CRUD reconocible y sin datos" });
    if (weakDato) flags.push({ object_id: `C-${id}-d`, type: "dato", reason: notifyOnly ? "el caso parece solo avisar y ningún otro caso lee datos que produzca" : "sin dependencias de datos ni poscondiciones de éxito" });
    if (!actorRel.length && !ucRel.length) flags.push({ object_id: `C-${id}-i`, type: "interfaz", reason: "eliminada: sin actor ni include/extend (revisar el modelo)" });
    if (flags.length) review.push({ id_uc: id, name: uc.nombre, flags });

    entries.push({ id_uc: id, pattern: patternOf(objects.map((o) => o.type)), objects });
  }
  entries.sort((a, b) => a.id_uc.localeCompare(b.id_uc));
  return { entries, review, errors };
}

/**
 * Valida la Fase 2 contra la Fase 1: cada objeto sobreviviente (caso, tipo) queda representado por exactamente un
 * consolidado del mismo tipo; ningún consolidado cita un caso sin ese tipo en la Fase 1; el representante es uno
 * de sus casos de origen; nombres finales únicos.
 */
export function checkConsolidation(phase1Entries, phase2Objects) {
  const errors = [];
  const survivors = new Set();
  for (const e of asArray(phase1Entries)) for (const o of asArray(e.objects)) survivors.add(`${e.id_uc}|${o.type}`);

  const covered = new Map();
  const names = new Map();
  for (const [k, o] of asArray(phase2Objects).entries()) {
    const where = `phase2[${k}] (${o?.object_id ?? "sin object_id"})`;
    if (!(o?.type in TYPES)) {
      errors.push(`${where}: type "${o?.type}" no es interfaz | control | dato.`);
      continue;
    }
    const origin = asArray(o.origin);
    if (!origin.length) errors.push(`${where}: origin vacío.`);
    if (!String(o.name ?? "").trim()) errors.push(`${where}: nombre final vacío.`);
    const m = /^C-(.+)-([icd])$/.exec(String(o.object_id ?? ""));
    if (!m) errors.push(`${where}: object_id debe ser C-<id_uc>-i|c|d.`);
    else {
      if (m[2] !== TYPES[o.type]) errors.push(`${where}: la letra del object_id no corresponde al tipo ${o.type}.`);
      if (!origin.includes(m[1])) errors.push(`${where}: el representante ${m[1]} no está entre sus casos de origen.`);
    }
    for (const uc of origin) {
      const key = `${uc}|${o.type}`;
      if (!survivors.has(key)) errors.push(`${where}: ${uc} no tiene ${o.type} sobreviviente en la Fase 1.`);
      covered.set(key, (covered.get(key) ?? 0) + 1);
    }
    const nk = String(o.name ?? "").trim().toLowerCase();
    if (nk) names.set(nk, (names.get(nk) ?? 0) + 1);
  }
  const missing = [...survivors].filter((k) => !covered.has(k)).sort();
  const duplicated = [...covered].filter(([, n]) => n > 1).map(([k]) => k).sort();
  for (const k of missing) errors.push(`${k.replace("|", ": ")} de la Fase 1 no está representado en la Fase 2.`);
  for (const k of duplicated) errors.push(`${k.replace("|", ": ")} aparece en más de un consolidado.`);
  for (const [n, c] of names) if (c > 1) errors.push(`Nombre final repetido: "${n}" (${c} veces).`);
  return { ok: errors.length === 0, survivors: survivors.size, consolidated: asArray(phase2Objects).length, errors };
}

/** Comprobación completa: Fase 1 contra el modelo y, si existe, Fase 2 contra la Fase 1. */
export function check({ model, phase1, phase2 }) {
  const expected = asArray(model?.use_cases).map((u) => u.id_uc).filter(Boolean);
  const p1 = checkEntries(expected, asArray(phase1?.phase1_local_identification));
  const result = { ok: p1.ok, phase1: p1 };
  if (phase2) {
    result.phase2 = checkConsolidation(phase1?.phase1_local_identification, phase2?.phase2_global_consolidation);
    result.ok = result.ok && result.phase2.ok;
  } else {
    result.phase2 = { ok: false, errors: ["No existe el documento de la Fase 2."] };
    result.ok = false;
  }
  return result;
}

// --------------------------------------------------------------------------- //
// MongoDB (mongosh via docker exec)
// --------------------------------------------------------------------------- //

function runMongo(expr) {
  const out = execFileSync(
    "docker",
    ["exec", "-i", MONGO.container, "mongosh", "-u", MONGO.user, "-p", MONGO.pass, "--authenticationDatabase", MONGO.authDb, MONGO.db, "--quiet", "--eval", `print(EJSON.stringify(${expr}))`],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
  );
  const t = out.trim();
  return t ? JSON.parse(t) : null;
}

function loadProject(projectId) {
  const pid = JSON.stringify(projectId);
  const model = runMongo(`db.getCollection("use_case_model").findOne({ project_id: ${pid} }, { _id: 0, use_cases: 1, actors: 1, relationships: 1 })`);
  const specs = runMongo(
    `db.getCollection("use_case_specification").find({ project_id: ${pid} }, { _id: 0, id_uc: 1, main_flow: 1, alternative_flows: 1, optional_flows: 1, exception_flows: 1, postconditions: 1, data_dependencies: 1 }).toArray()`,
  );
  const phase1 = runMongo(`db.getCollection("components_derivation").findOne({ project_id: ${pid}, module: "architecture", phase: 1 }, { _id: 0, phase1_local_identification: 1 })`);
  const phase2 = runMongo(`db.getCollection("components_derivation").findOne({ project_id: ${pid}, module: "architecture", phase: 2 }, { _id: 0, phase2_global_consolidation: 1 })`);
  return { model, specs, phase1, phase2 };
}

/** Un solo escritor: reemplaza el arreglo completo de la Fase 1 del proyecto (upsert, sin borrar documentos). */
export function buildPersistExpression(projectId, entries, newId) {
  const pid = JSON.stringify(projectId);
  return (
    `db.getCollection("components_derivation").updateOne(` +
    `{ project_id: ${pid}, module: "architecture", phase: 1 }, ` +
    `{ $setOnInsert: { id: ${JSON.stringify(newId)} }, $set: { project_id: ${pid}, module: "architecture", phase: 1, ` +
    `phase_label: "phase1_local_identification", phase1_local_identification: ${JSON.stringify(entries)}, date: new Date() } }, ` +
    `{ upsert: true })`
  );
}

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  if (i >= 0) {
    const v = process.argv[i + 1];
    return v !== undefined && !v.startsWith("--") ? v : true;
  }
  return fallback;
}

function main() {
  const mode = arg("--mode", "propose");
  if (!["propose", "check"].includes(mode)) {
    console.error("component-elimination: --mode debe ser propose o check.");
    process.exit(2);
  }
  const input = arg("--input");
  const projectId = arg("--project");
  let data;
  if (input && input !== true) data = JSON.parse(readFileSync(input, "utf8"));
  else {
    if (!projectId || projectId === true || !ID_RE.test(projectId)) {
      console.error("Uso: --mode propose|check --project <PROJECT_ID> [--persist] | --input fixture.json");
      process.exit(2);
    }
    data = loadProject(projectId);
    if (!data.model) {
      console.error(`component-elimination: no hay modelo de casos de uso para project_id=${projectId}.`);
      process.exit(2);
    }
  }

  if (mode === "check") {
    const r = check(data);
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  }

  const r = propose(data);
  const out = { ok: r.errors.length === 0, use_cases: r.entries.length, review: r.review, errors: r.errors, persisted: false };
  if (out.ok && arg("--persist") === true) {
    if (input) out.errors.push("--persist no se usa con --input.");
    else {
      const res = runMongo(buildPersistExpression(projectId, r.entries, randomUUID()));
      out.persisted = Boolean(res?.acknowledged ?? res?.matchedCount ?? res?.upsertedId);
    }
  }
  if (arg("--show-entries") === true) out.entries = r.entries;
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.ok && out.errors.length === 0 ? 0 : 1);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
