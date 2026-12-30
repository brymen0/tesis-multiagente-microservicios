#!/usr/bin/env node
/**
 * tools/status.mjs
 *
 * Estado de avance del pipeline en modo LECTURA (nunca escribe). Resume en una
 * linea o en un panel lo que ya esta registrado en MongoDB: el proyecto, el
 * modulo y la fase activas (workflows), el plan de tareas (tasks) y los
 * artefactos producidos por la fase actual. Todo en una sola consulta.
 *
 * Uso:
 *   node .opencode/tools/status.mjs --line --step "<que se esta haciendo>"
 *   node .opencode/tools/status.mjs --panel
 *   node .opencode/tools/status.mjs --watch [--interval <ms>]
 *   Opciones: --project <id|latest> (por defecto latest), --interval <ms>
 *
 * Si el contenedor o MongoDB no responden, imprime "—" y sale con codigo 0:
 * es una lectura de estado y nunca debe romper el pipeline.
 */

import { execFileSync } from "node:child_process";
import { writeSync } from "node:fs";

function out(text) {
  try {
    writeSync(1, `${text}\n`);
  } catch {
    console.log(text);
  }
}

const MONGO = {
  container: "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: "tesis",
};

const COLLECTIONS = [
  "sources",
  "consolidations",
  "use_case_specification",
  "domain_model",
  "quality_consensus",
  "components_derivation",
  "service_contracts",
  "service_contract_specifications",
  "service_specifications",
  "sequence_diagrams",
];

const ARTIFACTS = {
  ingestion: [["fuentes", "fuentes", "sources", null]],
  requirements: [
    ["requisitos consolidados", "REQ-C", "consolidations", null],
    ["especificaciones", "spec", "use_case_specification", null],
    ["clases de dominio", "dominio", "domain_model", null],
    ["consenso de calidad", "consenso", "quality_consensus", null],
  ],
  architecture: [
    ["fases 4SRS", "4SRS", "components_derivation", "architecture"],
    ["contratos", "contratos", "service_contracts", null],
    ["catálogos por servicio", "servicios", "service_specifications", "architecture"],
    ["espec. de contratos", "spec", "service_contract_specifications", null],
    ["diagramas de secuencia", "secuencias", "sequence_diagrams", null],
  ],
};

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function flag(name) {
  return process.argv.includes(name);
}

function plain(v) {
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") {
    if (typeof v.$date === "string") return v.$date;
    if (typeof v.$oid === "string") return v.$oid;
    if (typeof v.$numberLong === "string") return Number(v.$numberLong);
    if (typeof v.$numberInt === "string") return Number(v.$numberInt);
    if (typeof v.$numberDouble === "string") return Number(v.$numberDouble);
    const o = {};
    for (const [k, val] of Object.entries(v)) o[k] = plain(val);
    return o;
  }
  return v;
}

/** Conteos de presentación desde los artefactos, sin sumar snapshots de reinyección. */
export function presentationSummary(elicitations = [], actors = []) {
  const latest = new Map();
  for (const doc of elicitations) {
    const previous = latest.get(doc.fuente_id);
    if (!previous || Number(doc.iteracion) > Number(previous.iteracion)) latest.set(doc.fuente_id, doc);
  }
  const questions = [...latest.values()].flatMap((doc) => doc.preguntas || []);
  const blocking = questions.filter((q) => q.bloqueante === true).length;
  const optional = questions.filter((q) => q.bloqueante === false).length;
  const human = actors.filter((a) => a.tipo === "humano").length;
  const external = actors.filter((a) => a.tipo === "sistema_externo").length;
  const internal = actors.filter((a) => a.tipo === "disparador_interno").length;
  return {
    preguntas_elicitacion: {
      total: questions.length,
      bloqueantes: blocking,
      opcionales: optional,
      sin_clasificar: questions.length - blocking - optional,
    },
    actores: {
      total: actors.length,
      humanos: human,
      sistemas_externos: external,
      disparadores_internos: internal,
      sin_clasificar: actors.length - human - external - internal,
    },
  };
}

function query(projectExpr) {
  const expr = `(() => {
    const pid = ${projectExpr};
    const counts = {};
    for (const c of ${JSON.stringify(COLLECTIONS)}) counts[c] = db.getCollection(c).countDocuments({ project_id: pid });
    // B1: conteo por módulo para todo artefacto que lo declare (antes solo components_derivation).
    for (const [c, m] of ${JSON.stringify(Object.values(ARTIFACTS).flat().filter((a) => a[3]).map((a) => [a[2], a[3]]))})
      counts[c + "@" + m] = db.getCollection(c).countDocuments({ project_id: pid, module: m });
    // B2: cifras de requisitos para los resúmenes de cierre (el orquestador las copia; no las calcula).
    const reqs = ((db.getCollection("consolidations").findOne({ project_id: pid }) || {}).requisitos) || [];
    const ucm = db.getCollection("use_case_model").findOne({ project_id: pid }) || {};
    const requirements = {
      total: reqs.length,
      funcionales_vigentes: reqs.filter((r) => r.clasificacion === "funcional" && r.estado_consolidacion !== "descartado").length,
      no_funcionales_vigentes: reqs.filter((r) => r.clasificacion !== "funcional" && r.estado_consolidacion !== "descartado").length,
      descartados: reqs.filter((r) => r.estado_consolidacion === "descartado").length,
      casos_de_uso: (ucm.use_cases || []).length,
      areas: (ucm.areas || []).length,
      especificaciones: counts["use_case_specification"],
    };
    return {
      pid,
      requirements,
      elicitations: db.getCollection("elicitations").find({ project_id: pid }, { fuente_id: 1, iteracion: 1, "preguntas.bloqueante": 1 }).toArray(),
      actors: ucm.actors || [],
      project: db.getCollection("projects").findOne({ id: pid }, { nombre: 1 }),
      log: db.getCollection("workflows").find({ project_id: pid }).sort({ date: -1 }).limit(12).toArray(),
      plans: db.getCollection("tasks").find({ project_id: pid }).toArray(),
      counts,
    };
  })()`;
  const res = execFileSync(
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
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
  );
  let trimmed = res.trim();
  if (trimmed.startsWith("`") && trimmed.endsWith("`")) trimmed = trimmed.slice(1, -1).trim();
  return trimmed ? plain(JSON.parse(trimmed)) : null;
}

function latestProjectExpr() {
  return `(db.getCollection("workflows").find({}).sort({ date: -1 }).limit(1).toArray()[0] || {}).project_id
    || (db.getCollection("projects").find({}, { id: 1 }).sort({ _id: -1 }).limit(1).toArray()[0] || {}).id
    || null`;
}

function collect(raw) {
  if (!raw || !raw.pid) return null;
  const log = raw.log || [];
  const last = log[0] || null;
  const module = last && last.module ? last.module : null;
  const plans = raw.plans || [];
  const doc = plans.find((t) => t.module === module) || plans[plans.length - 1] || null;

  const tasks = [].concat(doc && doc.tasks ? doc.tasks : []);
  const done = tasks.filter((t) => t.state === "DONE").length;
  const running = tasks.filter((t) => t.state === "IN_PROGRESS");

  const artifacts = [];
  for (const [label, short, coll, scope] of ARTIFACTS[module] || []) {
    const key = scope ? `${coll}@${scope}` : coll;
    artifacts.push({ label, short, count: Number(raw.counts && raw.counts[key]) || 0 });
  }

  return {
    project_id: raw.pid,
    project_name: (raw.project && raw.project.nombre) || null,
    module,
    phase: last ? last.agent : null,
    last_action: last ? last.action : null,
    last_state: last ? last.state : null,
    tasks: {
      total: tasks.length,
      done,
      running: running.length,
      pending: tasks.filter((t) => t.state === "PENDING").length,
      current: running[0]
        ? { id_task: running[0].id_task, agent: running[0].agent, descripcion: running[0].descripcion }
        : null,
    },
    artifacts,
    requirements: raw.requirements || null,
    presentation: presentationSummary(raw.elicitations, raw.actors),
    progress: tasks.length ? Math.round((done / tasks.length) * 100) : 0,
    log: log.map((e) => ({ date: e.date, state: e.state, agent: e.agent, action: e.action })),
  };
}

function snapshot() {
  try {
    const requested = arg("--project", "latest");
    const expr = requested && requested !== "latest" ? JSON.stringify(requested) : latestProjectExpr();
    return collect(query(expr));
  } catch {
    return null;
  }
}

function bar(pct, width = 20) {
  const filled = Math.max(0, Math.min(width, Math.round((pct / 100) * width)));
  return `[${"█".repeat(filled)}${"░".repeat(width - filled)}]`;
}

function hhmm(value) {
  if (!value) return "--:--";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "--:--";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function now() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

function clip(text, width) {
  const s = String(text ?? "");
  return s.length > width ? `${s.slice(0, Math.max(0, width - 1))}…` : s;
}

const WIDTH = 74;

function box(content) {
  return `│ ${clip(content, WIDTH - 2).padEnd(WIDTH - 2)} │`;
}

function detail(s) {
  const pieces = [];
  for (const a of s.artifacts) {
    if (a.count > 0) pieces.push(`${a.short} ${a.count}`);
    if (pieces.length === 3) break;
  }
  if (s.tasks.total) pieces.push(`tareas ${s.tasks.done}/${s.tasks.total}`);
  if (s.tasks.running) pieces.push(`${s.tasks.running} en curso`);
  return pieces.join(" · ");
}

function renderLine(s) {
  const parts = [`▸ ${now()}`, s.project_name || s.project_id || "sin proyecto"];
  if (s.module) parts.push(`${s.module} · ${s.phase || "—"}`);
  if (s.tasks.current) parts.push(s.tasks.current.id_task);
  const d = detail(s);
  if (d) parts.push(d);
  parts.push(`${bar(s.progress)} ${s.progress}%`);
  const step = arg("--step");
  return `${parts.join(" │ ")}${step ? ` │ ${step}` : ""}`;
}

function renderPanel(s) {
  const rule = "─".repeat(WIDTH - 2);
  const rows = [
    ["Proyecto", s.project_name ? `${s.project_name}  (${s.project_id})` : s.project_id || "—"],
    ["Módulo", s.module || "—"],
    ["Fase / agente", s.phase ? `${s.phase}${s.last_state ? `  [${s.last_state}]` : ""}` : "—"],
    ["Tarea activa", s.tasks.current ? `${s.tasks.current.id_task}  (${s.tasks.current.agent})` : "—"],
    ["Progreso", `${bar(s.progress)} ${s.progress}%   tareas ${s.tasks.done}/${s.tasks.total}`],
  ];
  const out_ = [`╭${rule}╮`];
  for (const [k, v] of rows) out_.push(box(`${k.padEnd(14)}${v}`));
  if (s.artifacts.length) {
    out_.push(box(`${"Artefactos".padEnd(14)}${s.artifacts.map((a) => `${a.label}: ${a.count}`).join(" · ")}`));
  }
  const r = s.requirements;
  if (r && r.total) {
    out_.push(box(`${"Requisitos".padEnd(14)}${r.funcionales_vigentes} funcionales · ${r.no_funcionales_vigentes} no funcionales · ${r.descartados} descartados (${r.total})`));
    out_.push(box(`${"Casos de uso".padEnd(14)}${r.casos_de_uso} casos · ${r.areas} áreas · ${r.especificaciones} especificaciones`));
  }
  out_.push(box(`${"Última acción".padEnd(14)}${s.last_action || "—"}`));
  out_.push(box(rule.slice(0, 30)));
  for (const e of s.log.slice(0, 5)) {
    out_.push(box(`${hhmm(e.date)}  ${String(e.agent || "—").padEnd(24)}${e.action || ""}`));
  }
  out_.push(`╰${rule}╯`);
  return out_.join("\n");
}

function render(s) {
  if (!s) {
    if (flag("--line")) return `▸ ${now()} │ — │ — │ ${arg("--step") || "sin estado"}`;
    const rule = "─".repeat(WIDTH - 2);
    return [`╭${rule}╮`, box("estado del pipeline: sin lectura (MongoDB no disponible)"), `╰${rule}╯`].join("\n");
  }
  return flag("--line") ? renderLine(s) : renderPanel(s);
}

function main() {
  const interval = Number(arg("--interval", "2000")) || 2000;

  if (flag("--json")) {
    out(JSON.stringify(snapshot(), null, 2));
    return;
  }
  if (!flag("--watch")) {
    out(render(snapshot()));
    return;
  }

  const draw = () => {
    out(`\x1b[2J\x1b[H${render(snapshot())}`);
    out(`\n(actualizando cada ${interval} ms · Ctrl-C para salir)`);
  };
  draw();
  setInterval(draw, interval);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
