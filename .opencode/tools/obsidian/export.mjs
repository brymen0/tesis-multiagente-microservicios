#!/usr/bin/env node
/**
 * obsidian/export.mjs
 *
 * Exporta los artefactos de trazabilidad de un proyecto (o de todos) desde
 * MongoDB (contenedor Docker `tesis_mongodb`) a un vault de Obsidian, generando
 * una nota .md por artefacto con enlaces [[wikilinks]] que alimentan el Graph View.
 *
 * Solo lectura sobre MongoDB. Idempotente: re-exportar sobrescribe por nombre.
 *
 * Uso:
 *   node .opencode/tools/obsidian/export.mjs --project <PROJECT_ID>
 *   node .opencode/tools/obsidian/export.mjs --all
 *   node .opencode/tools/obsidian/export.mjs --project <UUID> --out <DIR>
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { sequenceViews } from "../views/sequence-svg.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..", "..", "..");

const MONGO = {
  // Overrides solo para pruebas/aislamiento; en operacion normal, tesis_mongodb / tesis.
  container: process.env.OBSIDIAN_MONGO_CONTAINER || "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: process.env.OBSIDIAN_MONGO_DB || "tesis",
};

const UUID_RE = /^[0-9a-fA-F-]{1,64}$/;

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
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
  try {
    return deepPlain(JSON.parse(trimmed));
  } catch (err) {
    console.error("No se pudo parsear la salida de mongosh:\n", trimmed.slice(0, 500));
    throw err;
  }
}

function deepPlain(v) {
  if (Array.isArray(v)) return v.map(deepPlain);
  if (v && typeof v === "object") {
    if (typeof v.$date === "string" || typeof v.$date === "number") return v.$date;
    if (typeof v.$date === "object" && v.$date && typeof v.$date.$numberLong === "string") {
      return new Date(Number(v.$date.$numberLong)).toISOString();
    }
    if (typeof v.$oid === "string") return v.$oid;
    if (typeof v.$numberLong === "string") return Number(v.$numberLong);
    if (typeof v.$numberInt === "string") return Number(v.$numberInt);
    if (typeof v.$numberDouble === "string") return Number(v.$numberDouble);
    const o = {};
    for (const [k, val] of Object.entries(v)) {
      if (k === "_id") continue;
      o[k] = deepPlain(val);
    }
    return o;
  }
  return v;
}

const fetchProject = (pid) => runMongo(`db.getCollection("projects").findOne({ id: ${JSON.stringify(pid)} })`);
const fetchAll = (pid, col) =>
  runMongo(`db.getCollection(${JSON.stringify(col)}).find({ project_id: ${JSON.stringify(pid)} }).toArray()`) || [];
const fetchOne = (pid, col) =>
  runMongo(`db.getCollection(${JSON.stringify(col)}).findOne({ project_id: ${JSON.stringify(pid)} })`);

function slug(s) {
  return String(s ?? "")
    .replace(/[\\/:*?"<>|#^[\]]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function esc(s) {
  return String(s ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function arr(v) {
  return Array.isArray(v) ? v : [];
}

function mdTable(headers, rows) {
  if (!rows.length) return "_Sin datos._\n";
  let out = `| ${headers.join(" | ")} |\n| ${headers.map(() => ":---").join(" | ")} |\n`;
  for (const r of rows) out += `| ${r.map(esc).join(" | ")} |\n`;
  return out;
}

const HEX = {
  gray: "#8f8f8f",
  blue: "#3b82f6",
  green: "#22c55e",
  purple: "#a855f7",
  orange: "#f97316",
  teal: "#14b8a6",
  cyan: "#06b6d4",
  red: "#ef4444",
  yellow: "#eab308",
  pink: "#ec4899",
};
const rgbInt = (hex) => parseInt(hex.slice(1), 16);

// ---------------------------------------------------------------------------
// Modelo del vault
// ---------------------------------------------------------------------------
class Vault {
  constructor() {
    this.notes = new Map(); // key -> { title, folder, tag, frontmatter, body, links:Set<key> }
    this.nameByKey = new Map();
    this.usedNames = new Set();
    this.assets = []; // { path, content }: archivos que no son notas (SVG incrustados)
  }

  addAsset(path, content) {
    this.assets.push({ path, content });
  }

  add(key, { title, folder, tag, frontmatter = {}, body = "" }) {
    if (this.notes.has(key)) return this.notes.get(key);
    const note = { key, title: title || key, folder, tag, frontmatter, body, links: new Set() };
    this.notes.set(key, note);
    return note;
  }

  link(fromKey, toKey, label) {
    const from = this.notes.get(fromKey);
    if (!from) return;
    if (!this.notes.has(toKey)) return; // no crear nodos fantasma
    if (fromKey === toKey) return;
    from.links.add(JSON.stringify({ toKey, label: label || "" }));
  }

  resolveNames() {
    const base = new Map();
    for (const [key, note] of this.notes) {
      let name = slug(note.title) || key;
      base.set(key, name);
      let candidate = name;
      let i = 2;
      while (this.usedNames.has(candidate.toLowerCase())) {
        const suffix = ` (${note.folder})`;
        candidate = `${name}${suffix}${i > 2 ? " " + i : ""}`;
        i++;
      }
      this.usedNames.add(candidate.toLowerCase());
      this.nameByKey.set(key, candidate);
    }
    return base;
  }

  render() {
    const files = [];
    for (const [key, note] of this.notes) {
      const name = this.nameByKey.get(key);
      const fm = {
        id: note.frontmatter.id ?? key,
        tipo: note.frontmatter.type ?? "artefacto",
        project_id: note.frontmatter.project_id ?? "",
        ...note.frontmatter,
        tags: [note.tag],
      };
      const fmLines = ["---"];
      for (const [k, v] of Object.entries(fm)) {
        if (v === undefined) continue;
        if (Array.isArray(v)) fmLines.push(`${k}: [${v.map((x) => JSON.stringify(x)).join(", ")}]`);
        else fmLines.push(`${k}: ${JSON.stringify(v)}`);
      }
      fmLines.push("---", "");

      const outgoing = [...note.links].map((s) => JSON.parse(s));
      const parts = [`# ${note.title}`, "", note.body.trim(), ""];

      if (outgoing.length) {
        parts.push("## Trazabilidad");
        parts.push("");
        for (const { toKey, label } of outgoing) {
          const target = this.nameByKey.get(toKey);
          const lbl = label ? ` — ${label}` : "";
          parts.push(`- [[${target}]]${lbl}`);
        }
        parts.push("");
      }

      const backlinks = [];
      for (const [, other] of this.notes) {
        for (const s of other.links) {
          const l = JSON.parse(s);
          if (l.toKey === key) backlinks.push(this.nameByKey.get(other.key));
        }
      }
      if (backlinks.length) {
        parts.push("## Referenciado por");
        parts.push("");
        for (const b of [...new Set(backlinks)]) parts.push(`- [[${b}]]`);
        parts.push("");
      }

      files.push({ path: join(note.folder, `${name}.md`), content: fmLines.join("\n") + parts.join("\n") });
    }
    return files;
  }

  write(outDir) {
    this.resolveNames();
    const files = this.render();
    // Regeneración limpia del vault del proyecto: evita restos de artefactos
    // eliminados o de exportaciones previas. El vault es una vista derivada.
    rmSync(outDir, { recursive: true, force: true });
    for (const f of files) {
      const full = join(outDir, f.path);
      mkdirSync(resolve(full, ".."), { recursive: true });
      writeFileSync(full, f.content, "utf8");
    }
    for (const a of this.assets) {
      const full = join(outDir, a.path);
      mkdirSync(resolve(full, ".."), { recursive: true });
      writeFileSync(full, a.content, "utf8");
    }
    writeObsidianConfig(outDir);
    return files.length;
  }
}

function writeObsidianConfig(outDir) {
  const dir = join(outDir, ".obsidian");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "app.json"), JSON.stringify({ alwaysUpdateLinks: true, newLinkFormat: "shortest" }, null, 2));
  const groups = [
    ["pipeline/fuente", "gray"],
    ["pipeline/elicitacion", "gray"],
    ["pipeline/consolidado", "blue"],
    ["pipeline/dominio", "purple"],
    ["pipeline/actor", "orange"],
    ["pipeline/caso-de-uso", "teal"],
    ["pipeline/especificacion", "cyan"],
    ["pipeline/componente", "pink"],
    ["pipeline/paquete", "red"],
    ["pipeline/contrato", "red"],
    ["pipeline/secuencia", "cyan"],
    ["pipeline/participantes", "cyan"],
    ["pipeline/decision", "yellow"],
    ["pipeline/calidad", "yellow"],
  ].map(([q, c]) => ({ query: `tag:#${q}`, color: { a: 1, rgb: rgbInt(HEX[c]) } }));
  writeFileSync(join(dir, "graph.json"), JSON.stringify({ colorGroups: groups }, null, 2));
}

// ---------------------------------------------------------------------------
// Export de un proyecto
// ---------------------------------------------------------------------------
function exportProject(pid, outRoot, { flat = false } = {}) {
  const project = fetchProject(pid);
  if (!project) {
    console.error(`No existe el proyecto ${pid} en la colección projects.`);
    process.exitCode = 1;
    return;
  }
  const projectName = project.nombre || pid;
  const outDir = flat ? resolve(outRoot) : resolve(outRoot, slug(projectName));
  const V = new Vault();

  // --- Ingesta / fuentes ---------------------------------------------------
  const sources = fetchAll(pid, "sources");
  const sourceKeyById = new Map();
  for (const s of sources) {
    const key = `src:${s.fuente_id}`;
    sourceKeyById.set(s.fuente_id, key);
    V.add(key, {
      title: s.name_original,
      folder: "Ingesta",
      tag: "pipeline/fuente",
      frontmatter: {
        id: s.fuente_id,
        project_id: pid,
        tipo: "fuente-normalizada",
        tipo_archivo: s.tipo,
        modalidad: s.modality,
        estado: s.estado,
      },
      body: [
        `**Fuente original:** ${esc(s.ruta_original)}`,
        "",
        `**Documento normalizado:** ${esc(s.ruta_normalizada)}`,
        "",
        `**Tipo:** ${esc(s.tipo)} · **Modalidad:** ${esc(s.modality)} · **Estado:** ${esc(s.estado)}`,
      ].join("\n"),
    });
  }

  // --- Elicitación ---------------------------------------------------------
  const elicitations = fetchAll(pid, "elicitations");
  const latestByFuente = new Map();
  for (const e of elicitations) {
    const cur = latestByFuente.get(e.fuente_id);
    if (!cur || (e.iteracion || 0) > (cur.iteracion || 0)) latestByFuente.set(e.fuente_id, e);
  }
  const allQuestions = [];
  const questionReqLinks = new Map(); // "fuente|Q-id" -> [reqId]
  for (const e of elicitations) {
    for (const q of arr(e.preguntas)) {
      allQuestions.push({ ...q, _fuente: e.fuente_id, _iter: e.iteracion });
      const lk = `${e.fuente_id}|${q.id}`;
      if (!questionReqLinks.has(lk)) questionReqLinks.set(lk, []);
      for (const rid of arr(q.requisitos_relacionados)) {
        if (!questionReqLinks.get(lk).includes(rid)) questionReqLinks.get(lk).push(rid);
      }
    }
    for (const r of arr(e.requisitos)) {
      V.add(`req:${r.id}`, {
        title: r.id,
        folder: "Requerimientos",
        tag: "pipeline/elicitacion",
        frontmatter: {
          id: r.id,
          project_id: pid,
          tipo: "requisito-elicitado",
          estado: r.estado,
          origen_tipo: r.type,
          fuente: e.metadata?.fuente ?? e.fuente_id,
        },
        body: [
          `**Texto:** ${esc(r.texto)}`,
          "",
          `**Fragmento origen:** ${esc(r.fragmento_origen)}`,
          "",
          r.origen_pregunta ? `**Pregunta origen:** ${r.origen_pregunta}` : "",
        ].join("\n"),
      });
      if (sourceKeyById.has(e.fuente_id)) V.link(`req:${r.id}`, sourceKeyById.get(e.fuente_id), "elicitado de");
    }
  }

  // --- Consolidación -------------------------------------------------------
  const consolidations = fetchAll(pid, "consolidations");
  for (const c of consolidations) {
    for (const r of arr(c.requisitos)) {
      V.add(`cons:${r.id}`, {
        title: r.id,
        folder: "Requerimientos",
        tag: "pipeline/consolidado",
        frontmatter: {
          id: r.id,
          project_id: pid,
          tipo: "requisito-consolidado",
          estado_consolidacion: r.estado_consolidacion,
          clasificacion: r.clasificacion,
        },
        body: [`**Texto:** ${esc(r.texto)}`, "", r.justificacion_fusion ? `**Fusión:** ${esc(r.justificacion_fusion)}` : ""].join(
          "\n",
        ),
      });
      for (const oid of arr(r.requisitos_origen)) V.link(`cons:${r.id}`, `req:${oid}`, "consolida");
    }
    // El documento guarda el conflicto tal como se detectó (`estado: abierto`); la resolución vive en
    // human_decisions (append-only). El estado actual es el de la última decisión registrada para el conflicto.
    const conflictDecisions = fetchAll(pid, "human_decisions").filter((d) => d.subject_ref?.kind === "conflict");
    const lastDecision = (key) =>
      conflictDecisions
        .filter((d) => d.subject_ref?.key === key)
        .sort((x, y) => String(x.date?.$date ?? x.date).localeCompare(String(y.date?.$date ?? y.date)))
        .pop();
    const stateOf = (d) => (!d ? "abierto" : d.resolution === "RESOLVED" ? "resuelto" : d.resolution === "PENDING" ? "abierto" : String(d.resolution).toLowerCase());
    for (const cf of arr(c.conflictos)) {
      const id = `CONFLICTO-${cf.id}`;
      const last = lastDecision(cf.id);
      const answer = last?.resolution === "RESOLVED" ? last.decision?.answer : null;
      V.add(`conf:${cf.id}`, {
        title: id,
        folder: "Requerimientos",
        tag: "pipeline/consolidado",
        frontmatter: { id, project_id: pid, tipo: "conflicto", estado: stateOf(last), estado_al_detectar: cf.estado },
        body: [
          `**Descripción:** ${esc(cf.descripcion)}`,
          "",
          `**Requisitos:** ${arr(cf.requisitos_involucrados).join(", ")}`,
          "",
          `**Estado:** ${stateOf(last)}${last ? ` (decisión humana, iteración ${last.iteration ?? "—"})` : " (sin decisión registrada)"}`,
          ...(answer ? ["", `**Decisión:** ${esc(answer)}`] : []),
        ].join("\n"),
      });
      for (const rid of arr(cf.requisitos_involucrados)) V.link(`conf:${cf.id}`, `cons:${rid}`, "involucra");
    }
  }

  // --- Dominio -------------------------------------------------------------
  const domain = fetchOne(pid, "domain_model");
  if (domain) {
    for (const cl of arr(domain.clases)) {
      V.add(`class:${cl.nombre}`, {
        title: cl.nombre,
        folder: "Dominio",
        tag: "pipeline/dominio",
        frontmatter: { id: cl.nombre, project_id: pid, tipo: "clase-dominio" },
        body: [
          `**Definición:** ${esc(cl.definicion)}`,
          "",
          `**Atributos:** ${arr(cl.atributos).join(", ") || "—"}`,
        ].join("\n"),
      });
      for (const rid of arr(cl.requisitos_origen)) V.link(`class:${cl.nombre}`, `cons:${rid}`, "deriva de");
    }
  }

  // --- Casos de uso --------------------------------------------------------
  const ucm = fetchOne(pid, "use_case_model");
  const actorNameById = new Map();
  if (ucm) {
    for (const a of arr(ucm.actors)) {
      actorNameById.set(a.id_actor, a.nombre);
      V.add(`actor:${a.id_actor}`, {
        title: a.id_actor,
        folder: "CasosDeUso",
        tag: "pipeline/actor",
        frontmatter: { id: a.id_actor, project_id: pid, tipo: "actor", nombre: a.nombre },
        body: [`**Nombre:** ${esc(a.nombre)}`, "", `**Descripción:** ${esc(a.descripcion)}`].join("\n"),
      });
    }
    for (const uc of arr(ucm.use_cases)) {
      V.add(`uc:${uc.id_uc}`, {
        title: uc.id_uc,
        folder: "CasosDeUso",
        tag: "pipeline/caso-de-uso",
        frontmatter: { id: uc.id_uc, project_id: pid, tipo: "caso-de-uso", nombre: uc.nombre },
        body: [`**Nombre:** ${esc(uc.nombre)}`, "", `**Descripción:** ${esc(uc.descripcion)}`].join("\n"),
      });
      for (const rid of arr(uc.req_ids)) V.link(`uc:${uc.id_uc}`, `cons:${rid}`, "sustentado por");
      if (uc.parent_uc_id) V.link(`uc:${uc.id_uc}`, `uc:${uc.parent_uc_id}`, "especializa");
    }
    for (const rel of arr(ucm.relationships)) {
      if (rel.type === "ASSOCIATION") V.link(`actor:${rel.source_id}`, `uc:${rel.target_id}`, "asociado");
      else if (rel.type === "INCLUDE") V.link(`uc:${rel.source_id}`, `uc:${rel.target_id}`, "include");
      else if (rel.type === "EXTEND") V.link(`uc:${rel.source_id}`, `uc:${rel.target_id}`, `extend [${rel.condition ?? ""}]`);
    }
    if (ucm.system_boundary) {
      V.add("ucm", {
        title: `${projectName} — Casos de Uso`,
        folder: "CasosDeUso",
        tag: "pipeline/caso-de-uso",
        frontmatter: { id: "use_case_model", project_id: pid, tipo: "modelo-casos-de-uso" },
        body: [`**Sistema:** ${esc(ucm.system_boundary)}`, "", "Vistas en SVG: carpeta `diagramas/casos-de-uso/` del proyecto (las genera `render-views.mjs`)."].join("\n"),
      });
    }
  }

  // --- Especificación de casos de uso --------------------------------------
  const specs = fetchAll(pid, "use_case_specification");
  for (const s of specs) {
    const rows = arr(s.main_flow).map((p) => [p.step, p.actor, p.description, p.req_id || "—"]);
    const actorNames = arr(s.actors).map((a) => `[[${a}]]`).join(", ") || "_Ninguno._";
    const flujoBlock = (f) =>
      [
        `#### ${f.flow_id} — ${esc(f.name)} (disparado en paso ${f.triggered_at_step})`,
        "",
        f.condition ? `- Condición: ${esc(f.condition)}` : "",
        f.return_to_step != null ? `- Retorna al paso: ${f.return_to_step}` : "",
        "",
        mdTable(
          ["Paso", "Actor", "Descripción", "Requisito"],
          arr(f.steps).map((p) => [p.step, p.actor, p.description, p.req_id || "—"]),
        ),
      ]
        .filter(Boolean)
        .join("\n");
    const ramaBlock = (f) =>
      [
        `#### ${f.flow_id} — ${esc(f.name)} (disparado en paso ${f.triggered_at_step})`,
        f.return_to_step != null ? `- Retorna al paso: ${f.return_to_step}` : "",
        "",
        ...arr(f.branches).map((r) => {
          const cond = r.condition ? esc(r.condition) : "else";
          const table = mdTable(
            ["Paso", "Actor", "Descripción", "Requisito"],
            arr(r.steps).map((p) => [p.step, p.actor, p.description, p.req_id || "—"]),
          );
          return [`**Rama ${cond}**`, "", table].join("\n");
        }),
      ]
        .filter(Boolean)
        .join("\n");
    const flujosSeccion = (titulo, flujos, render) =>
      arr(flujos).length ? ["", `### ${titulo}`, "", ...arr(flujos).map(render).map((b) => `${b}\n`)] : [];
    V.add(`spec:${s.id}`, {
      title: s.id,
      folder: "CasosDeUso",
      tag: "pipeline/especificacion",
      frontmatter: { id: s.id, project_id: pid, tipo: "especificacion-caso-de-uso", id_uc: s.id_uc },
      body: [
        `**Caso de uso:** ${s.id_uc} — ${esc(s.name)}`,
        "",
        `**Actores:** ${actorNames}`,
        "",
        "### Disparadores",
        mdTable(["Tipo", "Actor", "Descripción", "Requisito"], arr(s.triggers).map(t => [t.kind, t.actor_id, t.description, t.req_id])),
        "### Interacciones externas",
        mdTable(["Sistema", "Dirección", "Flujo/paso", "Evidencia", "Requisito"], arr(s.external_interactions).map(x => [x.external_system, x.direction, `${x.flow}/${x.step}`, x.text, x.req_id])),
        "### Flujo principal",
        "",
        mdTable(["Paso", "Actor", "Descripción", "Requisito"], rows),
        ...flujosSeccion("Flujos opcionales", s.optional_flows, flujoBlock),
        ...flujosSeccion("Flujos alternativos", s.alternative_flows, ramaBlock),
        ...flujosSeccion("Flujos de excepción", s.exception_flows, flujoBlock),
        `### Precondiciones`,
        "",
        arr(s.preconditions).map((x) => `- ${esc(x)}`).join("\n") || "_Ninguna._",
        "",
        "### Poscondiciones",
        "",
        (arr(s.postconditions?.success).map((x) => `- Éxito: ${esc(x)}`).join("\n") || "") +
          (arr(s.postconditions?.failure).map((x) => `- Fallo: ${esc(x)}`).join("\n") || "") || "_Ninguna._",
        "",
        "### Relaciones",
        "",
        arr(s.relationships)
          .map(
            (r) =>
              `- ${esc(r.type)} → [[${r.related_uc_id}]]${r.condition ? ` [${esc(r.condition)}]` : ""}${r.triggered_at_step != null ? ` (paso ${r.triggered_at_step})` : ""}`,
          )
          .join("\n") || "_Ninguna._",
      ].join("\n"),
    });
    V.link(`spec:${s.id}`, `uc:${s.id_uc}`, "especifica");
    for (const a of arr(s.actors)) V.link(`spec:${s.id}`, `actor:${a}`, "actor");
    for (const rid of arr(s.req_ids)) V.link(`spec:${s.id}`, `cons:${rid}`, "cubre");
    for (const r of arr(s.relationships)) {
      V.link(`spec:${s.id}`, `uc:${r.related_uc_id}`, r.type === "extend" ? "extendido por" : "incluye");
    }
  }

  // --- Decisiones humanas (Compuerta Humana) -------------------------------
  // Se procesan al final de Requerimientos/Casos de uso para que las notas
  // destino (req/cons/uc/conf) ya existan y los wikilinks no se descarten.
  const decisions = fetchAll(pid, "human_decisions");
  const decisionKey = (d) => `hd:${d.id}`;
  const decisionTargetKey = (d) => {
    const ref = d.subject_ref || {};
    if (ref.kind === "use_case") return `uc:${ref.key}`;
    if (ref.kind === "ears_req") return `cons:${ref.key}`;
    if (ref.kind === "conflict") return `conf:${ref.key}`;
    return null;
  };
  // Última resolución por (kind, key, fuente, phase), para mostrar el estado vigente.
  const latestDecision = new Map();
  for (const d of decisions) {
    const ref = d.subject_ref || {};
    const k = `${ref.kind}|${ref.key}|${ref.fuente_id ?? ""}|${d.phase ?? ""}`;
    const cur = latestDecision.get(k);
    if (!cur || String(d.date ?? "") >= String(cur.date ?? "")) latestDecision.set(k, d);
  }
  for (const d of decisions) {
    const ref = d.subject_ref || {};
    const vigente = latestDecision.get(`${ref.kind}|${ref.key}|${ref.fuente_id ?? ""}|${d.phase ?? ""}`);
    const esVigente = vigente === d;
    V.add(decisionKey(d), {
      title: `DEC-${d.id}`,
      folder: "Decisiones",
      tag: "pipeline/decision",
      frontmatter: {
        id: d.id,
        project_id: pid,
        tipo: "decision-humana",
        kind: d.kind,
        estado: esVigente ? d.resolution : `${d.resolution} (histórico)`,
        fase: d.phase,
        agente: d.source_agent,
      },
      body: [
        `**Ítem:** ${esc(ref.kind)} · ${esc(ref.key)}${ref.fuente_id ? ` (fuente: ${esc(ref.fuente_id)})` : ""}`,
        "",
        d.question ? `**Pregunta:** ${esc(d.question)}` : "",
        "",
        `**Justificación:** ${esc(d.justification)}`,
        "",
        d.proposed_default ? `**Propuesta por defecto:** ${esc(JSON.stringify(d.proposed_default))}` : "",
        "",
        d.decision ? `**Decisión del usuario:** ${esc(JSON.stringify(d.decision))}` : "",
        "",
        `**Estado:** ${esc(d.resolution)} · **Iteración:** ${esc(d.iteration)}`,
      ]
        .filter((x) => x !== "")
        .join("\n"),
    });
    const tk = decisionTargetKey(d);
    if (tk && V.notes.has(tk)) V.link(decisionKey(d), tk, "decide");
    // Preguntas de elicitación: enlazar también al requisito directo si no hay cons.
    if (ref.kind === "requirement" && ref.fuente_id) {
      for (const rid of questionReqLinks.get(`${ref.fuente_id}|${ref.key}`) || []) {
        if (V.notes.has(`req:${rid}`)) V.link(decisionKey(d), `req:${rid}`, "relacionada");
      }
    }
  }

  // --- Componentes 4SRS-MSLA (Pasos 1-3) -----------------------------------
  const comps = fetchOne(pid, "components");
  const packageKeyById = new Map();
  const componentKeyById = new Map();
  if (comps) {
    for (const p of arr(comps.packages)) {
      const key = `pkg:${p.package_id}`;
      packageKeyById.set(p.package_id, key);
      V.add(key, {
        title: p.name,
        folder: "Arquitectura",
        tag: "pipeline/paquete",
        frontmatter: { id: p.package_id, project_id: pid, tipo: "paquete-4srs", bounded_context: p.bounded_context },
        body: [
          `**Package ID:** ${esc(p.package_id)}`,
          "",
          `**Contexto:** ${esc(p.bounded_context)}`,
          "",
          `**Caso de uso origen:** ${esc(p.origin_use_case || "—")}`,
          "",
          `**Componentes:** ${arr(p.component_ids).length}`,
        ].join("\n"),
      });
      if (p.origin_use_case) V.link(key, `uc:${p.origin_use_case}`, "originado por");
    }
    for (const c of arr(comps.components)) {
      const key = `comp:${c.id_component}`;
      componentKeyById.set(c.id_component, key);
      V.add(key, {
        title: c.id_component,
        folder: "Arquitectura",
        tag: "pipeline/componente",
        frontmatter: {
          id: c.id_component,
          project_id: pid,
          tipo: "componente-4srs",
          component_type: c.type,
          eliminado: c.eliminated,
        },
        body: [
          `**Nombre:** ${esc(c.name || "—")}`,
          "",
          `**Tipo:** ${esc(c.type)}`,
          "",
          `**Contexto:** ${esc(c.bounded_context)}`,
          "",
          `**Descripción:** ${esc(c.description || "—")}`,
          "",
          c.eliminated ? `**Eliminado:** ${esc(c.elimination_reason || "—")}` : "",
        ].join("\n"),
      });
      if (c.originating_uc) V.link(key, `uc:${c.originating_uc}`, "origina");
      if (c.package_id) {
        const pk = packageKeyById.get(c.package_id);
        if (pk) V.link(key, pk, "empaquetado en");
      }
    }
    if (arr(comps.components).length || arr(comps.packages).length) {
      V.add("components", {
        title: `${projectName} — Componentes 4SRS`,
        folder: "Arquitectura",
        tag: "pipeline/componente",
        frontmatter: { id: "components", project_id: pid, tipo: "componentes-4srs" },
        body: "Vistas en SVG: carpeta `diagramas/arquitectura/` del proyecto (las genera `render-views.mjs`).",
      });
    }
  }

  // --- Arquitectura --------------------------------------------------------
  const arch = fetchOne(pid, "service_architecture");
  const contractNotes = new Map(); // contract_name -> key
  if (arch) {
    const rows = [];
    for (const item of arr(arch.service_architecture)) {
      const c = item.contract_service || {};
      const prov = arr(c.participants).filter((p) => p.role === "provider").map((p) => p.name);
      const cons = arr(c.participants).filter((p) => p.role === "consumer").map((p) => p.name);
      rows.push([c.name, cons.join(", "), prov.join(", ")]);
    }
    V.add("arch", {
      title: `${projectName} — Arquitectura de Servicios`,
      folder: "Arquitectura",
      tag: "pipeline/contrato",
      frontmatter: { id: "service_architecture", project_id: pid, tipo: "arquitectura-servicios" },
      body: ["### Contratos de servicio", "", mdTable(["Contrato", "Consumidor", "Proveedor"], rows)].join("\n"),
    });
  }

  const contracts = fetchAll(pid, "service_contracts");
  for (const c of contracts) {
    const key = `contract:${c.contract_name}`;
    contractNotes.set(c.contract_name, key);
    const ifaceRows = (side) => {
      const i = c[side] || {};
      return [i.interface_name, i.service_name, i.role, arr(i.use_case_ids).join(", "), arr(i.requirements).join(", ")];
    };
    V.add(key, {
      title: c.contract_name,
      folder: "Arquitectura",
      tag: "pipeline/contrato",
      frontmatter: { id: c.contract_name, project_id: pid, tipo: "contrato-servicio" },
      body: [
        mdTable(["Interfaz", "Servicio", "Rol", "Casos de uso", "Requisitos"], [ifaceRows("provider_interface"), ifaceRows("consumer_interface")]),
      ].join("\n"),
    });
    for (const side of ["provider_interface", "consumer_interface"]) {
      for (const uc of arr(c[side]?.use_case_ids)) V.link(key, `uc:${uc}`, "caso de uso");
      for (const rid of arr(c[side]?.requirements)) V.link(key, `cons:${rid}`, "requisito");
    }
  }

  const contractSpecs = fetchAll(pid, "service_contract_specifications");
  for (const cs of contractSpecs) {
    const key = `cspec:${cs.service_contract_id || cs.contract_name}`;
    const rows = [];
    for (const i of arr(cs.interfaces)) {
      for (const m of arr(i.methods)) {
        const params = arr(m.parameters).map((p) => `${p.name}: ${p.type}`).join(", ");
        rows.push([i.interface_name, `${m.name}(${params}): ${m.return_type}`, arr(m.traceability?.requirements).join(", ")]);
      }
    }
    const dtoRows = arr(cs.dtos).map((d) => [d.name, d.kind, arr(d.fields).map((f) => `${f.name}: ${f.type}`).join(", ")]);
    V.add(key, {
      title: `${cs.contract_name} — Especificación`,
      folder: "Arquitectura",
      tag: "pipeline/contrato",
      frontmatter: { id: cs.service_contract_id || cs.contract_name, project_id: pid, tipo: "especificacion-contrato" },
      body: [
        "### Métodos",
        "",
        mdTable(["Interfaz", "Firma", "Requisito"], rows),
        "### DTOs",
        "",
        mdTable(["DTO", "Tipo", "Campos"], dtoRows),
      ].join("\n"),
    });
    for (const i of arr(cs.interfaces)) {
      for (const m of arr(i.methods)) {
        if (m.traceability?.use_case_id) V.link(key, `uc:${m.traceability.use_case_id}`, "método");
        for (const rid of arr(m.traceability?.requirements)) V.link(key, `cons:${rid}`, "método");
      }
    }
    const linked = contractNotes.get(cs.contract_name);
    if (linked) V.link(key, linked, "especifica contrato");
  }

  // Catálogo canónico: incluye operaciones internas y puertos fuera de contratos.
  const serviceCatalogs = fetchAll(pid, "service_specifications");
  for (const c of serviceCatalogs) {
    const key = `service-catalog:${c.group_id}`;
    const signature = op => `${op.name}(${arr(op.parameters).map(p => `${p.name}: ${p.type}`).join(", ")}): ${op.return_type}`;
    V.add(key, {
      title: `${c.service_name} — Catálogo de operaciones`, folder: "Arquitectura", tag: "pipeline/servicio",
      frontmatter: { id: c.group_id, project_id: pid, tipo: "catalogo-servicio" },
      body: ["### Operaciones de ejecución", mdTable(["Identidad", "Caso", "Firma", "Requisitos"], arr(c.operations).map(op => [op.operation_id, op.use_case_id, signature(op), arr(op.requirements).join(", ")])),
        "### Puertos externos", mdTable(["Puerto", "Sistema", "Dirección", "Firmas", "Interacciones"], arr(c.external_ports).map(p => [p.port_id, p.external_system_name, p.direction, arr(p.methods).map(signature).join("; "), arr(p.interaction_ids).join(", ")])),
        "### Tipos", mdTable(["Nombre", "Definición"], [...arr(c.dtos), ...arr(c.enums)].map(t => [t.name, JSON.stringify(t.fields || t.values)]))].join("\n\n"),
    });
    for (const op of arr(c.operations)) { V.link(key, `uc:${op.use_case_id}`, "ejecuta"); for (const id of arr(op.requirements)) V.link(key, `cons:${id}`, "requisito"); }
    for (const sp of contractSpecs) if (arr(sp.interfaces).some(i => i.service_name === c.service_name && i.role === "provider")) V.link(key, `cspec:${sp.service_contract_id || sp.contract_name}`, "contrato");
  }

  // --- Diagramas de secuencia ----------------------------------------------
  // Se dibujan en SVG con el mismo script de las vistas (sin PlantUML) y se incrustan en la nota.
  const seq = fetchOne(pid, "sequence_diagrams");
  if (seq) {
    const views = sequenceViews(seq.sequences);
    const sections = views.map((v) => {
      const file = v.file.split("/").pop();
      V.addAsset(join("Arquitectura", "secuencias", file), v.svg);
      return [`### ${v.title.replace(/^Secuencia /, "")}`, "", `![[${file}]]`, ...v.warnings.map((w) => `> Aviso del dibujo: ${w}`)].join("\n");
    });
    V.add("seq", {
      title: `${projectName} — Diagramas de Secuencia`,
      folder: "Arquitectura",
      tag: "pipeline/secuencia",
      frontmatter: { id: "sequence_diagrams", project_id: pid, tipo: "diagrama-secuencia", casos: views.length },
      body: sections.length ? sections.join("\n\n") : "_Sin diagramas de secuencia._",
    });
    const usedContracts = new Set((Array.isArray(seq.sequences) ? seq.sequences : []).flatMap((s) => (Array.isArray(s.contracts) ? s.contracts : []).map((c) => c.contract_name)));
    for (const [name, key] of contractNotes) {
      if (name && usedContracts.has(name)) V.link("seq", key, "contrato");
    }
  }

  // --- Calidad -------------------------------------------------------------
  const qevals = fetchAll(pid, "quality_evaluations");
  for (const q of qevals) {
    const key = `qe:${q.id}`;
    const rows = [];
    for (const ev of arr(q.evaluaciones_individuales)) {
      for (const c of arr(ev.criterios)) rows.push([ev.req_id, c.nombre, c.score]);
    }
    V.add(key, {
      title: q.id,
      folder: "Calidad",
      tag: "pipeline/calidad",
      frontmatter: { id: q.id, project_id: pid, tipo: "evaluacion-calidad", modelo: q.model, estado: q.estado ?? "completa" },
      body: [`**Modelo:** ${esc(q.model)}`, "", mdTable(["Requisito", "Criterio", "Cumple (0/1)"], rows)].join("\n"),
    });
    for (const ev of arr(q.evaluaciones_individuales)) V.link(key, `cons:${ev.req_id}`, "evalúa");
  }

  const consensus = fetchOne(pid, "quality_consensus");
  if (consensus) {
    const numFmt = (v) => (v === null || v === undefined ? "—" : v);
    const pctFmt = (v) => (v === null || v === undefined ? "—" : `${(Number(v) * 100).toFixed(1)}%`);
    const ac1Rows = arr(consensus.ac1_gwet_por_caracteristica).map((x) => [
      x.nombre,
      numFmt(x.ac1),
      pctFmt(x.acuerdo_bruto),
      numFmt(x.pabak),
    ]);
    const alphaRows = arr(consensus.alpha_krippendorff_por_caracteristica).map((x) => [x.nombre, numFmt(x.alpha)]);
    // Validez (OE3, escala binaria 0/1): veredicto por mayoria de jueces, sensibilidad a la regla y casos dudosos.
    const v = consensus.validez;
    const enunciado = Object.fromEntries(consolidations.flatMap((c) => arr(c.requisitos)).map((r) => [r.id, r.texto ?? ""]));
    const corto = (t) => (t.length > 110 ? `${t.slice(0, 107)}…` : t);
    const validezBody = v
      ? [
          "## Validez de los requisitos (OE3)",
          "",
          `**Requisitos válidos:** ${v.validos} de ${v.total} (${pctFmt(v.pct_validos)})  ·  no válidos: ${v.no_validos}  ·  indeterminados: ${v.indeterminados}`,
          "",
          `**Regla:** ${v.regla}`,
          "",
          "### Sensibilidad a la regla de veredicto",
          "",
          mdTable(
            ["Regla", "Descripción", "Válidos", "%"],
            arr(v.sensibilidad).map((r) => [r.principal ? `**${r.regla}**` : r.regla, r.descripcion, `${r.validos}/${r.total}`, pctFmt(r.pct_validos)]),
          ),
          "",
          `**Con algún 0 de algún juez:** ${v.con_algun_cero}/${v.total}  ·  **Unánimes en las 9:** ${v.unanimes}/${v.total}  ·  **Con desacuerdo:** ${arr(v.desacuerdos).length}`,
          "",
          "### Cumplimiento por característica",
          "",
          mdTable(
            ["Característica", "Cumplen (mayoría)", "% cumplen", "% de 1 (todas las celdas)", "Con algún 0"],
            arr(v.por_caracteristica).map((c) => [c.nombre, `${c.cumple}/${v.total}`, pctFmt(c.pct_cumple), pctFmt(c.pct_unos), c.con_algun_cero]),
          ),
          "",
          "### Lo que concluiría cada juez por separado",
          "",
          mdTable(["Juez", "Válidos", "%"], arr(v.por_juez).map((j) => [j.model, `${j.validos}/${j.evaluados}`, pctFmt(j.pct_validos)])),
          "",
          "### Requisitos no válidos",
          "",
          mdTable(
            ["Requisito", "Veredicto", "Características incumplidas", "Aceptadas por juez", "Enunciado"],
            arr(v.no_validos_detalle).map((r) => [
              `[[${r.req_id}]]`,
              r.veredicto,
              [...arr(r.incumple), ...arr(r.indeterminadas).map((x) => `${x} (indet.)`)].map((c) => `${c} ${r.votos?.[c.replace(" (indet.)", "")] ?? ""}`).join("; "),
              Object.entries(r.aceptadas_por_juez || {}).map(([m, x]) => `${m}: ${x}`).join("; "),
              corto(enunciado[r.req_id] ?? ""),
            ]),
          ),
          "",
          "### Requisitos con desacuerdo entre jueces",
          "",
          mdTable(
            ["Requisito", "Veredicto", "Características divididas", "Aceptadas por juez"],
            arr(v.desacuerdos).map((r) => [
              `[[${r.req_id}]]`,
              r.veredicto,
              arr(r.divididas).map((d) => `${d.nombre} ${d.votos}`).join("; "),
              Object.entries(r.aceptadas_por_juez || {}).map(([m, x]) => `${m}: ${x}`).join("; "),
            ]),
          ),
          "",
        ]
      : ["_El consenso no tiene veredicto de validez (calculado con una versión anterior de consensus.mjs)._", ""];
    V.add("consensus", {
      title: `${projectName} — Consenso de Calidad`,
      folder: "Calidad",
      tag: "pipeline/calidad",
      frontmatter: { id: "quality_consensus", project_id: pid, tipo: "consenso-calidad" },
      body: [
        ...validezBody,
        "## Acuerdo entre jueces",
        "",
        `**Métrica de acuerdo (principal):** ${consensus.metrica_acuerdo ?? "—"} (${consensus.nivel_medicion ?? "—"}, escala ${consensus.escala ?? "—"})`,
        "",
        `**AC1 del proyecto:** ${numFmt(consensus.ac1_gwet_proyecto)}  ·  **AC1 pooled:** ${numFmt(consensus.ac1_gwet_pooled)}`,
        "",
        `**Acuerdo bruto del proyecto:** ${pctFmt(consensus.acuerdo_bruto_proyecto)}  ·  **PABAK:** ${numFmt(consensus.pabak_proyecto)}`,
        "",
        `**AC1 de conjunto:** ${numFmt(consensus.ac1_gwet_conjunto)} (acuerdo bruto ${pctFmt(consensus.acuerdo_bruto_conjunto)})`,
        "",
        `**Modelos:** ${arr(consensus.modelos_evaluadores).join(", ")}`,
        "",
        "### AC1 por característica individual",
        "",
        mdTable(["Característica", "AC1", "%acuerdo", "PABAK"], ac1Rows),
        "",
        "### Contraste: alpha de Krippendorff (colapsa con la prevalencia)",
        "",
        `**Alpha del proyecto:** ${numFmt(consensus.alpha_krippendorff_proyecto)}  ·  **Alpha de conjunto:** ${numFmt(consensus.alpha_krippendorff_conjunto)}`,
        "",
        mdTable(["Característica", "α"], alphaRows),
      ].join("\n"),
    });
  }

  // --- Elicitación MOC (preguntas) -----------------------------------------
  const qRows = allQuestions.map((q) => [q.id, q._fuente, q._iter, q.bloqueante ? "sí" : "no", q.estado, q.pregunta]);
  V.add("elicit", {
    title: `${projectName} — Elicitación`,
    folder: "Requerimientos",
    tag: "pipeline/elicitacion",
    frontmatter: { id: "elicitations", project_id: pid, tipo: "elicitacion" },
    body: ["### Preguntas", "", mdTable(["ID", "Fuente", "Iter", "Bloqueante", "Estado", "Pregunta"], qRows)].join("\n"),
  });
  for (const q of allQuestions) for (const rid of arr(q.requisitos_relacionados)) V.link("elicit", `req:${rid}`, "relacionada");

  // --- MOC Decisiones Humanas ----------------------------------------------
  if (decisions.length) {
    const dRows = [...decisions]
      .sort((a, b) => String(a.date ?? "").localeCompare(String(b.date ?? "")))
      .map((d) => {
        const ref = d.subject_ref || {};
        const vigente = latestDecision.get(`${ref.kind}|${ref.key}|${ref.fuente_id ?? ""}|${d.phase ?? ""}`);
        return [d.kind, ref.key, ref.fuente_id ?? "—", d.phase, d.resolution, d.source_agent, vigente === d ? "vigente" : "histórico"];
      });
    V.add("decisions", {
      title: `${projectName} — Decisiones Humanas`,
      folder: "Decisiones",
      tag: "pipeline/decision",
      frontmatter: { id: "human_decisions", project_id: pid, tipo: "decisiones-humanas" },
      body: mdTable(["Kind", "Ítem", "Fuente", "Fase", "Resolución", "Agente", "Vigencia"], dRows),
    });
  }

  // --- Proyecto / índice ---------------------------------------------------
  const allReqIds = [];
  for (const c of consolidations) for (const r of arr(c.requisitos)) allReqIds.push(r.id);
  const uniqueElicited = new Set();
  for (const e of elicitations) for (const r of arr(e.requisitos)) uniqueElicited.add(r.id);

  const projectLinks = ["- [[Matriz de Trazabilidad]]"];
  if (V.notes.has("elicit")) projectLinks.push(`- [[${projectName} — Elicitación]]`);
  if (V.notes.has("ucm")) projectLinks.push(`- [[${projectName} — Casos de Uso]]`);
  if (V.notes.has("arch")) projectLinks.push(`- [[${projectName} — Arquitectura de Servicios]]`);
  if (V.notes.has("seq")) projectLinks.push(`- [[${projectName} — Diagramas de Secuencia]]`);
  if (V.notes.has("decisions")) projectLinks.push(`- [[${projectName} — Decisiones Humanas]]`);
  if (V.notes.has("consensus")) projectLinks.push(`- [[${projectName} — Consenso de Calidad]]`);

  V.add("project", {
    title: `${projectName} — Proyecto`,
    folder: ".",
    tag: "pipeline/proyecto",
    frontmatter: { id: pid, project_id: pid, tipo: "proyecto", estado: project.estado },
    body: [
      `**Project ID:** \`${pid}\``,
      "",
      `**Estado:** ${project.estado}`,
      "",
      "### Resumen",
      "",
      mdTable(
        ["Artefacto", "Cantidad"],
        [
          ["Fuentes normalizadas", sources.length],
          ["Requisitos elicitados", uniqueElicited.size],
          ["Requisitos consolidados", allReqIds.length],
          ["Clases de dominio", domain ? arr(domain.clases).length : 0],
          ["Casos de uso", ucm ? arr(ucm.use_cases).length : 0],
          ["Especificaciones", specs.length],
          ["Componentes 4SRS", comps ? arr(comps.components).length : 0],
          ["Paquetes (microservicios)", comps ? arr(comps.packages).length : 0],
          ["Contratos de servicio", contracts.length],
          ["Especificaciones de contrato", contractSpecs.length],
          ["Diagramas de secuencia", seq ? 1 : 0],
          ["Decisiones humanas", decisions.length],
          ["Evaluaciones de calidad", qevals.length],
        ],
      ),
      "### Grafos y matrices",
      "",
      ...projectLinks,
    ].join("\n"),
  });

  const matrixRows = [];
  for (const c of consolidations) {
    for (const r of arr(c.requisitos)) {
      if (r.estado_consolidacion === "descartado") continue; // descartado por decisión: no es un hueco de trazabilidad
      const noFunc = r.clasificacion === "no_funcional";
      const ucs = ucm ? arr(ucm.use_cases).filter((u) => arr(u.req_ids).includes(r.id)) : [];
      const spec = ucs.length ? specs.find((s) => s.id_uc === ucs[0].id_uc) : null;
      const contract = contracts.find((ct) =>
        ["provider_interface", "consumer_interface"].some((side) => arr(ct[side]?.requirements).includes(r.id)),
      );
      matrixRows.push([
        arr(r.requisitos_origen).join(", "),
        r.id,
        noFunc ? "no funcional" : ucs.length ? "cubierto" : "huérfano",
        domain ? arr(domain.clases).filter((cl) => arr(cl.requisitos_origen).includes(r.id)).map((cl) => cl.nombre).join(", ") : "",
        ucs.map((u) => u.id_uc).join(", "),
        spec ? spec.id : "",
        contract ? contract.contract_name : "",
      ]);
    }
  }
  V.add("matrix", {
    title: "Matriz de Trazabilidad",
    folder: ".",
    tag: "pipeline/matriz",
    frontmatter: { id: "matriz-trazabilidad", project_id: pid, tipo: "matriz" },
    body: mdTable(["Elicitado", "Consolidado", "Cobertura", "Dominio", "Caso de uso", "Especificación", "Contrato"], matrixRows),
  });
  for (const r of matrixRows) for (const id of r) {
    if (id.startsWith("REQ-C-")) V.link("matrix", `cons:${id}`, "");
    else if (id.startsWith("UC-")) V.link("matrix", `uc:${id}`, "");
    else if (id.startsWith("SPEC-")) V.link("matrix", `spec:${id}`, "");
  }

  const count = V.write(outDir);
  console.log(`✔ Vault exportado: ${outDir} (${count} notas)`);
}

// ---------------------------------------------------------------------------
const outArg = arg("--out");
const outRoot = resolve(REPO_ROOT, outArg || "obsidian");
if (outRoot === REPO_ROOT || REPO_ROOT.startsWith(outRoot + "/")) {
  console.error("Directorio de salida inseguro: el vault no puede ser la raíz del repositorio ni un ancestro.");
  process.exit(1);
}
mkdirSync(outRoot, { recursive: true });

if (process.argv.includes("--all")) {
  const projects = runMongo(`db.getCollection("projects").find({}).toArray()`) || [];
  for (const p of projects) exportProject(p.id, outRoot);
} else {
  const pid = arg("--project");
  if (!pid) {
    console.error("Uso: export.mjs --project <PROJECT_ID> [--out DIR] | --all [--out DIR]");
    process.exit(1);
  }
  if (!UUID_RE.test(pid)) {
    console.error("PROJECT_ID inválido.");
    process.exit(1);
  }
  // Con --out explícito, el vault se escribe directamente en ese directorio
  // (layout por proyecto: <proyecto>/obsidian). Sin --out, se anida por nombre.
  exportProject(pid, outRoot, { flat: Boolean(outArg) });
}
