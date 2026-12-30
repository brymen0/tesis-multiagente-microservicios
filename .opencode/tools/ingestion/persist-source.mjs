#!/usr/bin/env node
/**
 * ingestion/persist-source.mjs
 *
 * Persistencia DETERMINISTA de una fuente normalizada en la colección `sources`.
 * Evita que el texto del documento pase por el modelo: el agente `i-normalizador`
 * produce el `.md` con la herramienta CLI correspondiente (pdftotext, soffice,
 * whisper, cp) y luego invoca este helper, que lee el archivo y construye el
 * documento del schema `sources` (un doc por (project_id, fuente_id)).
 *
 * Es idempotente: hace upsert por (project_id, fuente_id) con `mongoimport
 * --mode upsert`, conservando el `id` (UUID) ya asignado si la fuente existe.
 * Nunca elimina documentos.
 *
 * Uso:
 *   node .opencode/tools/ingestion/persist-source.mjs \
 *     --project <PROJECT_ID> \
 *     --fuente  <fuente_id> \
 *     --nombre  <nombre_original> \
 *     --tipo    <pdf|docx|txt|md|audio> \
 *     --modality <texto|audio> \
 *     --src     "refs/<nombre_original>" \
 *     --out     "docs/<base>.md" \
 *     --file    "<ruta absoluta o relativa del .md normalizado>" \
 *     --estado  <DONE|FAILED> \
 *     [--motivo "<motivo del fallo>"]
 *
 * Salida: un JSON con { ok, fuente_id, estado, chars } por stdout.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, resolve } from "node:path";

const MONGO = {
  container: "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: "tesis",
  collection: "sources",
};

const TIPOS = new Set(["pdf", "docx", "txt", "md", "audio"]);
const MODALITIES = new Set(["texto", "audio"]);
const ESTADOS = new Set(["DONE", "FAILED"]);

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function fail(message) {
  console.error(`persist-source: ${message}`);
  process.exit(1);
}

function existingId(projectId, fuenteId) {
  const expr = `db.getCollection(${JSON.stringify(MONGO.collection)}).findOne(${JSON.stringify(
    { project_id: projectId, fuente_id: fuenteId },
  )}, { id: 1 })`;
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
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
  if (!out || out === "null") return null;
  try {
    const parsed = JSON.parse(out);
    return parsed && parsed.id ? parsed.id : null;
  } catch {
    return null;
  }
}

function main() {
  const projectId = arg("--project");
  const fuenteId = arg("--fuente");
  const nombreOriginal = arg("--nombre");
  const tipo = arg("--tipo");
  const modality = arg("--modality");
  const estado = arg("--estado", "DONE");
  const motivo = arg("--motivo", null);
  const file = arg("--file", null);
  const src = arg("--src", null);
  const out = arg("--out", null);

  if (!projectId) fail("falta --project");
  if (!fuenteId) fail("falta --fuente");
  if (!nombreOriginal) fail("falta --nombre");
  if (!tipo || !TIPOS.has(tipo)) fail(`--tipo inválido (usa uno de: ${[...TIPOS].join(", ")})`);
  if (!modality || !MODALITIES.has(modality)) fail("--modality inválido (texto | audio)");
  if (!ESTADOS.has(estado)) fail("--estado inválido (DONE | FAILED)");

  let texto = "";
  if (file) {
    const path = resolve(file);
    if (!existsSync(path)) {
      if (estado === "DONE") fail(`el archivo normalizado no existe: ${path}`);
    } else {
      texto = readFileSync(path, "utf8");
    }
  }
  if (estado === "DONE" && !texto.trim()) {
    fail("estado DONE requiere un archivo normalizado con contenido no vacío");
  }

  const base = file ? basename(resolve(file)) : `${nombreOriginal.replace(/\.[^.]+$/, "")}.md`;
  const doc = {
    id: existingId(projectId, fuenteId) || randomUUID(),
    project_id: projectId,
    fuente_id: fuenteId,
    nombre_original: nombreOriginal,
    tipo,
    modality,
    ruta_original: src || `refs/${nombreOriginal}`,
    ruta_normalizada: out || `docs/${base}`,
    texto,
    estado,
    motivo_fallo: estado === "FAILED" ? motivo || "fallo no especificado" : null,
  };

  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      MONGO.container,
      "mongoimport",
      "--db",
      MONGO.db,
      "--collection",
      MONGO.collection,
      "--username",
      MONGO.user,
      "--password",
      MONGO.pass,
      "--authenticationDatabase",
      MONGO.authDb,
      "--mode",
      "upsert",
      "--upsertFields",
      "project_id,fuente_id",
    ],
    { encoding: "utf8", input: `${JSON.stringify(doc)}\n`, maxBuffer: 16 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] },
  );

  process.stdout.write(
    `${JSON.stringify({ ok: true, fuente_id: fuenteId, estado, chars: texto.length })}\n`,
  );
}

main();
