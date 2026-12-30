#!/usr/bin/env node
/**
 * architecture/validate-sequences.mjs
 *
 * Validacion DETERMINISTA de los diagramas de secuencia (Fase 8). No usa LLM y no escribe.
 *
 * 1. Estructura de `sequences` (esquema `sequence_diagrams.md`): una secuencia por caso, sin repetir; lineas de vida
 *    con alias unico; cada paso es un mensaje (`sync`, `async`, `reply`), una nota o un fragmento (`opt`, `alt`,
 *    `loop`, `break`, `par`, `critical`) con operandos; los alias usados estan declarados; las guardas de opt, alt,
 *    loop y break no estan vacias.
 * 2. "Doble retorno": en una misma secuencia, un participante que responde (`reply`) a dos o mas participantes
 *    distintos. Es una sola ejecucion del proveedor contestando a dos llamadas diferentes; cada llamada debe dibujarse
 *    en su propia secuencia, o la segunda mostrarse como nota.
 *
 * La correspondencia con el catalogo (operaciones, disparadores, interacciones externas) la comprueba
 * `validate-service-specifications.mjs --stage sequences`.
 *
 * Uso:
 *   node .opencode/tools/architecture/validate-sequences.mjs --project <ID>
 *   node .opencode/tools/architecture/validate-sequences.mjs --input fixture.json   # { sequences: [...] }
 * Salida: JSON { ok, blocks, errors }. Codigo 1 si hay errores.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { GUARDED, MESSAGE_KINDS, OPERATORS, messagesOf } from "./sequence-steps.mjs";

const MONGO = {
  container: process.env.SEQUENCES_MONGO_CONTAINER || "tesis_mongodb",
  db: process.env.SEQUENCES_MONGO_DB || "tesis",
};

const arr = (v) => (Array.isArray(v) ? v : []);
const text = (v) => typeof v === "string" && v.trim().length > 0;

function checkSteps(steps, aliases, where, errors) {
  if (!Array.isArray(steps) || !steps.length) {
    errors.push(`${where}: sin pasos.`);
    return;
  }
  steps.forEach((s, i) => {
    const at = `${where} paso ${i + 1}`;
    if (s?.type === "message") {
      for (const a of [s.from, s.to]) if (!aliases.has(a)) errors.push(`${at}: línea de vida "${a}" no declarada en participants.`);
      if (!MESSAGE_KINDS.includes(s.kind)) errors.push(`${at}: kind "${s.kind}" inválido (${MESSAGE_KINDS.join(", ")}).`);
      if (!text(s.label)) errors.push(`${at}: mensaje sin label.`);
    } else if (s?.type === "note") {
      if (!arr(s.over).length) errors.push(`${at}: nota sin over.`);
      for (const a of arr(s.over)) if (!aliases.has(a)) errors.push(`${at}: línea de vida "${a}" no declarada en participants.`);
      if (!text(s.text)) errors.push(`${at}: nota sin text.`);
    } else if (s?.type === "fragment") {
      if (!OPERATORS.includes(s.operator)) errors.push(`${at}: operator "${s.operator}" inválido (${OPERATORS.join(", ")}).`);
      if (!arr(s.operands).length) errors.push(`${at}: fragmento sin operands.`);
      arr(s.operands).forEach((o, k) => {
        if (GUARDED.includes(s.operator) && !text(o?.guard)) errors.push(`${at}: operando ${k + 1} de ${s.operator} sin guard.`);
        checkSteps(o?.steps, aliases, `${at} > ${s.operator} ${k + 1}`, errors);
      });
    } else errors.push(`${at}: type "${s?.type}" inválido (message, note, fragment).`);
  });
}

export function validateSequences(input) {
  const sequences = Array.isArray(input) ? input : arr(input?.sequences);
  const errors = [];
  if (!sequences.length) errors.push("No hay secuencias: el documento necesita el arreglo sequences.");
  const seen = new Set();
  for (const seq of sequences) {
    const id = seq?.use_case_id;
    const label = text(id) ? id : "(sin use_case_id)";
    if (!text(id)) errors.push("Secuencia sin use_case_id.");
    else if (seen.has(id)) errors.push(`${id}: más de una secuencia para el mismo caso.`);
    seen.add(id);
    if (!text(seq?.title)) errors.push(`${label}: sin title.`);
    if (!text(seq?.service_name)) errors.push(`${label}: sin service_name.`);
    if (!Array.isArray(seq?.contracts)) errors.push(`${label}: contracts debe ser un arreglo (vacío si el caso no participa en contratos).`);
    for (const c of arr(seq?.contracts)) if (!text(c?.contract_name) || !["provider", "consumer"].includes(c?.role)) errors.push(`${label}: contrato sin contract_name o con role distinto de provider/consumer.`);
    const aliases = new Set();
    for (const p of arr(seq?.participants)) {
      if (!text(p?.alias) || !text(p?.name)) errors.push(`${label}: línea de vida sin alias o name.`);
      else if (aliases.has(p.alias)) errors.push(`${label}: alias "${p.alias}" repetido.`);
      aliases.add(p?.alias);
    }
    checkSteps(seq?.steps, aliases, label, errors);

    const returns = new Map();
    for (const m of messagesOf(seq)) {
      if (m.kind !== "reply") continue;
      if (!returns.has(m.from)) returns.set(m.from, new Set());
      returns.get(m.from).add(m.to);
    }
    for (const [from, targets] of returns) {
      if (targets.size > 1) errors.push(`${label}: ${from} responde a ${[...targets].join(" y ")} en la misma secuencia. Dibuja cada llamada en su propia secuencia, o muestra la segunda como nota.`);
    }
  }
  return { ok: errors.length === 0, blocks: sequences.length, errors };
}

function runMongo(expr) {
  const out = execFileSync("docker", ["exec", "-i", MONGO.container, "mongosh", "-u", "admin", "-p", "admin", "--authenticationDatabase", "admin", MONGO.db, "--quiet", "--eval", `print(EJSON.stringify(${expr}))`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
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
  let doc;
  if (input) doc = JSON.parse(readFileSync(input, "utf8"));
  else {
    if (!project || !/^[0-9a-zA-Z_-]{1,64}$/.test(project)) { console.error("Uso: --project <PROJECT_ID> | --input fixture.json"); process.exit(2); }
    doc = runMongo(`db.getCollection("sequence_diagrams").findOne({ project_id: ${JSON.stringify(project)}, module: "architecture" })`);
    if (!doc) { console.log(JSON.stringify({ ok: false, blocks: 0, errors: ["no hay documento de secuencias para el proyecto"] }, null, 2)); process.exit(1); }
  }
  const report = validateSequences(doc);
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
