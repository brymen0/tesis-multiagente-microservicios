#!/usr/bin/env node
/**
 * telemetry/collect.mjs
 *
 * Telemetria DETERMINISTA de una corrida del pipeline (OE1, reproducibilidad, costo): por agente, el modelo
 * usado, las sesiones, los tokens (entrada, salida, razonamiento, cache), el costo y el tiempo de trabajo, mas
 * la version de cada prompt (hash del archivo del agente y commit de git) y el tiempo de espera humana.
 *
 * Fuente: `opencode export <sesion>`, que trae por mensaje `agent`, `modelID`, `providerID`, `tokens`, `cost` y
 * `time`. No depende de que los agentes informen nada y no usa LLM. Las sesiones no llevan project_id: se
 * asignan al proyecto por la carpeta del repositorio y por la VENTANA DE TIEMPO (de los `workflows` del modulo
 * o de --since/--until).
 *
 * Uso:
 *   node .opencode/tools/telemetry/collect.mjs --project <ID> --module requirements            # solo muestra
 *   node .opencode/tools/telemetry/collect.mjs --project <ID> --module requirements --persist  # y guarda
 *   node .opencode/tools/telemetry/collect.mjs --project <ID> --since 2026-10-22T10:00:00Z --until 2026-10-22T14:00:00Z
 *   node .opencode/tools/telemetry/collect.mjs --input fixture.json                            # sin opencode ni MongoDB
 *
 * Opciones:
 *   --project <ID>     proyecto (human_decisions y workflows).
 *   --module <m>       ventana = primer y ultimo workflow del modulo (+/- margen).
 *   --since/--until    ventana explicita (ISO o epoch en ms); tiene prioridad.
 *   --margin-min <n>   margen de la ventana derivada de los workflows (def. 30).
 *   --directory <dir>  carpeta del repositorio (def. el directorio actual).
 *   --persist          inserta el documento en la coleccion `telemetry` (append-only).
 *   --input <FILE>     JSON { sessions: [export...], workflows: [], decisions: [] } en vez de opencode/MongoDB.
 *
 * Limites conocidos: los reintentos se ESTIMAN (sesiones menos tareas cerradas) y si se edita un prompt durante la
 * corrida el hash no corresponde a lo que se ejecuto: congelar el pipeline con un `git tag` antes de cada corrida.
 */

import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const MONGO = {
  container: process.env.TELEMETRY_MONGO_CONTAINER || "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: process.env.TELEMETRY_MONGO_DB || "tesis",
};
const OPENCODE = process.env.OPENCODE_BIN || "opencode";

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  if (i >= 0) {
    const v = process.argv[i + 1];
    return v !== undefined && !v.startsWith("--") ? v : true;
  }
  return fallback;
}

function toMs(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return value;
  if (/^\d+$/.test(String(value))) return Number(value);
  const t = Date.parse(String(value));
  return Number.isFinite(t) ? t : null;
}

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// --------------------------------------------------------------------------- //
// Funciones puras (probadas en tests/collect.test.mjs)
// --------------------------------------------------------------------------- //

/** Suma la duracion de una lista de intervalos [inicio, fin] sin contar dos veces lo que se solapa. */
export function unionDuration(intervals) {
  const sorted = intervals
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b >= a)
    .sort((x, y) => x[0] - y[0]);
  let total = 0;
  let curStart = null;
  let curEnd = null;
  for (const [a, b] of sorted) {
    if (curStart === null) {
      curStart = a;
      curEnd = b;
    } else if (a <= curEnd) {
      curEnd = Math.max(curEnd, b);
    } else {
      total += curEnd - curStart;
      curStart = a;
      curEnd = b;
    }
  }
  if (curStart !== null) total += curEnd - curStart;
  return total;
}

/**
 * Espera humana a partir de human_decisions: cada decision abierta (PENDING) se cierra con el evento posterior
 * RESOLVED/NO_RESUELTO de la misma clave. Preguntas presentadas juntas se solapan: se cuenta el tiempo de reloj
 * (union de intervalos), no la suma.
 */
export function humanWait(decisions) {
  const key = (d) =>
    [d.module, d.phase, d.subject_ref?.kind, d.subject_ref?.key, d.subject_ref?.fuente_id ?? ""].join("|");
  const groups = new Map();
  for (const d of decisions || []) {
    const t = toMs(d.date);
    if (t === null) continue;
    if (!groups.has(key(d))) groups.set(key(d), []);
    groups.get(key(d)).push({ t, resolution: d.resolution });
  }
  const intervals = [];
  const byResolution = {};
  let closed = 0;
  for (const events of groups.values()) {
    events.sort((a, b) => a.t - b.t);
    const open = events.find((e) => e.resolution === "PENDING");
    const close = events.slice().reverse().find((e) => e.resolution !== "PENDING");
    if (close) byResolution[close.resolution] = (byResolution[close.resolution] || 0) + 1;
    if (open && close && close.t >= open.t) {
      intervals.push([open.t, close.t]);
      closed += 1;
    }
  }
  return { decisions: groups.size, closed, by_resolution: byResolution, wall_ms: unionDuration(intervals) };
}

/** Agrega los mensajes del asistente de varias sesiones exportadas por agente y modelo. */
export function aggregateSessions(exportsList, { since = null, until = null } = {}) {
  const rows = new Map();
  for (const ex of exportsList || []) {
    for (const m of ex?.messages || []) {
      const info = m?.info;
      if (!info || info.role !== "assistant") continue;
      const created = toMs(info.time?.created);
      if (since !== null && created !== null && created < since) continue;
      if (until !== null && created !== null && created > until) continue;
      const agent = info.agent || info.mode || "(sin agente)";
      const model = `${info.providerID ?? "?"}/${info.modelID ?? "?"}`;
      const k = `${agent}|${model}`;
      if (!rows.has(k)) {
        rows.set(k, {
          agent,
          model,
          sessions: new Set(),
          messages: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0, total: 0 },
          cost: 0,
          busy_ms: 0,
          first: null,
          last: null,
        });
      }
      const r = rows.get(k);
      r.sessions.add(info.sessionID ?? ex.info?.id ?? "?");
      r.messages += 1;
      const t = info.tokens || {};
      r.tokens.input += n(t.input);
      r.tokens.output += n(t.output);
      r.tokens.reasoning += n(t.reasoning);
      r.tokens.cache_read += n(t.cache?.read);
      r.tokens.cache_write += n(t.cache?.write);
      r.tokens.total += n(t.total) || n(t.input) + n(t.output) + n(t.reasoning);
      r.cost += n(info.cost);
      const completed = toMs(info.time?.completed);
      if (created !== null && completed !== null && completed >= created) r.busy_ms += completed - created;
      if (created !== null) {
        r.first = r.first === null ? created : Math.min(r.first, created);
        r.last = r.last === null ? created : Math.max(r.last, created);
      }
    }
  }
  return [...rows.values()]
    .map((r) => ({ ...r, sessions: r.sessions.size }))
    .sort((a, b) => a.agent.localeCompare(b.agent) || a.model.localeCompare(b.model));
}

/** Une las filas por agente (varios modelos) y anade las tareas cerradas y los reintentos estimados. */
export function rollupByAgent(rows, workflowDoneByAgent = {}, promptHashes = {}) {
  const byAgent = new Map();
  for (const r of rows) {
    if (!byAgent.has(r.agent)) {
      byAgent.set(r.agent, {
        agent: r.agent,
        prompt_sha256: promptHashes[r.agent] ?? null,
        models: [],
        sessions: 0,
        messages: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0, total: 0 },
        cost: 0,
        busy_ms: 0,
      });
    }
    const a = byAgent.get(r.agent);
    a.models.push(r.model);
    a.sessions += r.sessions;
    a.messages += r.messages;
    for (const k of Object.keys(a.tokens)) a.tokens[k] += r.tokens[k];
    a.cost += r.cost;
    a.busy_ms += r.busy_ms;
  }
  return [...byAgent.values()].map((a) => {
    const done = workflowDoneByAgent[a.agent] ?? null;
    return {
      ...a,
      cost: Math.round(a.cost * 1e6) / 1e6,
      workflow_done: done,
      // Estimacion: sesiones por encima de las tareas cerradas (una tarea puede abrir mas de una sesion).
      retries_estimate: done === null ? null : Math.max(0, a.sessions - done),
    };
  });
}

/** Cuenta los eventos DONE del log de proceso por agente. */
export function workflowDoneByAgent(workflows) {
  const out = {};
  for (const w of workflows || []) if (w.state === "DONE" && w.agent) out[w.agent] = (out[w.agent] || 0) + 1;
  return out;
}

/** Hash sha256 del archivo de cada agente (null si no hay archivo: agentes integrados de opencode). */
export function hashAgents(agentNames, agentsDir) {
  const out = {};
  for (const name of agentNames) {
    const file = join(agentsDir, `${name}.md`);
    out[name] = existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : null;
  }
  return out;
}

/** Ventana de tiempo [since, until] de un conjunto de workflows, con margen en minutos. */
/**
 * Ids de las sesiones hijas de una exportacion: cada llamada a un subagente (herramienta `task`) abre una
 * sesion propia que `opencode session list` NO muestra (solo lista las raiz). Sin seguirlas, la telemetria
 * solo veria al orquestador principal.
 */
export function childSessionIds(ex) {
  const ids = [];
  for (const m of ex?.messages || []) {
    for (const p of m?.parts || []) {
      const id = p?.type === "tool" && p.tool === "task" ? p.state?.metadata?.sessionId : null;
      if (id && !ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

export function windowFromWorkflows(workflows, marginMin = 30) {
  const ts = (workflows || []).map((w) => toMs(w.date)).filter((t) => t !== null);
  if (!ts.length) return { since: null, until: null };
  return { since: Math.min(...ts) - marginMin * 60000, until: Math.max(...ts) + marginMin * 60000 };
}

// --------------------------------------------------------------------------- //
// Entradas externas: MongoDB, opencode y git
// --------------------------------------------------------------------------- //

/**
 * Compara los modelos que `quality_evaluations` DECLARA con los que `r-validador` usó de verdad (sesiones de opencode).
 * Un juez declara su modelo en el documento; si lo lanzaron con `task` en vez de `judges.mjs`, todos corren con el
 * modelo del orquestador y el consenso parece multimodelo sin serlo (BIT-071).
 */
export function judgeModelNotes(agents, declaredModels) {
  const validador = agents.find((a) => a.agent === "r-validador");
  const declared = [...new Set((declaredModels || []).filter(Boolean))];
  if (!validador || !declared.length) return [];
  const actual = new Set(validador.models || []);
  const missing = declared.filter((m) => !actual.has(m));
  if (!missing.length) return [];
  return [`Jueces mal etiquetados: quality_evaluations declara ${declared.join(", ")} pero r-validador corrio con ${[...actual].join(", ") || "-"}; no corrieron con: ${missing.join(", ")}. El consenso no es multimodelo (BIT-071).`];
}

function runMongo(expr) {
  const out = execFileSync(
    "docker",
    ["exec", "-i", MONGO.container, "mongosh", "-u", MONGO.user, "-p", MONGO.pass, "--authenticationDatabase", MONGO.authDb, MONGO.db, "--quiet", "--eval", `print(EJSON.stringify(${expr}))`],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const trimmed = out.trim();
  return trimmed ? deepPlain(JSON.parse(trimmed)) : null;
}

function deepPlain(v) {
  if (Array.isArray(v)) return v.map(deepPlain);
  if (v && typeof v === "object") {
    if (typeof v.$date === "string") return v.$date;
    if (v.$date && typeof v.$date === "object" && typeof v.$date.$numberLong === "string") return new Date(Number(v.$date.$numberLong)).toISOString();
    if (typeof v.$numberLong === "string") return Number(v.$numberLong);
    if (typeof v.$numberInt === "string") return Number(v.$numberInt);
    if (typeof v.$numberDouble === "string") return Number(v.$numberDouble);
    const o = {};
    for (const [k, val] of Object.entries(v)) if (k !== "_id") o[k] = deepPlain(val);
    return o;
  }
  return v;
}

function git(args) {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

function gitInfo() {
  const commit = git(["rev-parse", "HEAD"]);
  const dirty = git(["status", "--porcelain", "--", ".opencode/agents", ".opencode/skills", ".opencode/refs", ".opencode/tools"]);
  const tags = git(["tag", "--points-at", "HEAD"]);
  return { commit, dirty: dirty === null ? null : dirty.length > 0, tags: tags ? tags.split("\n").filter(Boolean) : [] };
}

function listSessions(directory, since, until) {
  const out = execFileSync(OPENCODE, ["session", "list", "--format", "json", "-n", "1000"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const all = JSON.parse(out);
  const dir = resolve(directory);
  return (Array.isArray(all) ? all : all.sessions || []).filter((s) => {
    if (s.directory && resolve(s.directory) !== dir) return false;
    if (since !== null && toMs(s.updated) !== null && toMs(s.updated) < since) return false;
    if (until !== null && toMs(s.created) !== null && toMs(s.created) > until) return false;
    return true;
  });
}

// `opencode export` corta su salida a 64 KB cuando escribe a un pipe (comprobado con 1.18.35): se exporta a un
// archivo temporal, que si recibe la sesion completa.
function exportSession(id) {
  const dir = mkdtempSync(join(tmpdir(), "telemetry-"));
  const file = join(dir, "session.json");
  try {
    const fd = openSync(file, "w");
    try {
      execFileSync(OPENCODE, ["export", id], { stdio: ["ignore", fd, "ignore"] });
    } finally {
      closeSync(fd);
    }
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --------------------------------------------------------------------------- //
// main
// --------------------------------------------------------------------------- //

function fmtMs(ms) {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

function render(doc) {
  const L = ["", "============================================================", " Telemetria de la corrida", "============================================================"];
  L.push(` Proyecto : ${doc.project_id ?? "-"}   Modulo: ${doc.module ?? "-"}`);
  L.push(` Ventana  : ${doc.window.since ? new Date(doc.window.since).toISOString() : "-"}  ->  ${doc.window.until ? new Date(doc.window.until).toISOString() : "-"}`);
  L.push(` Git      : ${doc.git.commit?.slice(0, 10) ?? "-"}${doc.git.dirty ? " (con cambios sin confirmar)" : ""}${doc.git.tags.length ? ` tags: ${doc.git.tags.join(", ")}` : ""}`);
  L.push("");
  L.push(" agente".padEnd(30) + "modelo".padEnd(34) + "ses".padStart(4) + "  tokens(ent/sal)".padEnd(20) + "costo".padStart(9) + "  trabajo");
  for (const a of doc.agents) {
    L.push(
      (" " + a.agent).padEnd(30) + a.models.join(",").slice(0, 32).padEnd(34) + String(a.sessions).padStart(4) +
        `  ${a.tokens.input}/${a.tokens.output}`.padEnd(20) + a.cost.toFixed(4).padStart(9) + `  ${fmtMs(a.busy_ms)}`,
    );
  }
  L.push("");
  L.push(` Total: ${doc.totals.sessions} sesiones, ${doc.totals.tokens.total} tokens, costo ${doc.totals.cost.toFixed(4)}, trabajo de agentes ${fmtMs(doc.totals.busy_ms)}`);
  L.push(` Espera humana: ${doc.human.closed}/${doc.human.decisions} decisiones cerradas, ${fmtMs(doc.human.wall_ms)} de reloj`);
  for (const note of doc.notes) L.push(` * ${note}`);
  L.push("");
  return L.join("\n");
}

function main() {
  const input = arg("--input");
  const projectId = arg("--project", null);
  const module = arg("--module", null);
  const directory = arg("--directory", process.cwd());
  const marginMin = Number(arg("--margin-min", 30));
  const notes = [];

  let workflows = [];
  let decisions = [];
  let exportsList = [];
  let since = toMs(arg("--since", null));
  let until = toMs(arg("--until", null));

  if (input && input !== true) {
    const f = JSON.parse(readFileSync(input, "utf8"));
    workflows = f.workflows || [];
    decisions = f.decisions || [];
    exportsList = f.sessions || [];
  } else {
    if (!projectId || projectId === true) {
      console.error("Uso: --project <PROJECT_ID> [--module <m>] [--since ISO --until ISO] [--persist]  |  --input fixture.json");
      process.exit(2);
    }
    const pid = JSON.stringify(projectId);
    const modFilter = module && module !== true ? `, module: ${JSON.stringify(module)}` : "";
    workflows = runMongo(`db.getCollection("workflows").find({ project_id: ${pid}${modFilter} }, { agent: 1, state: 1, date: 1, module: 1 }).toArray()`) || [];
    decisions = runMongo(`db.getCollection("human_decisions").find({ project_id: ${pid}${modFilter} }, { module: 1, phase: 1, subject_ref: 1, resolution: 1, date: 1 }).toArray()`) || [];
  }

  if (since === null && until === null) {
    const w = windowFromWorkflows(workflows, marginMin);
    since = w.since;
    until = w.until;
    if (since === null) notes.push("Sin ventana de tiempo (no hay workflows ni --since/--until): se agregan todas las sesiones del repositorio.");
  }

  if (!(input && input !== true)) {
    const sessions = listSessions(directory, since, until);
    // Recorre tambien las sesiones hijas (subagentes, a cualquier profundidad).
    const pending = sessions.map((s) => s.id);
    const seen = new Set();
    while (pending.length) {
      const id = pending.shift();
      if (seen.has(id)) continue;
      seen.add(id);
      const ex = exportSession(id);
      if (!ex) {
        notes.push(`No se pudo exportar la sesion ${id}.`);
        continue;
      }
      exportsList.push(ex);
      pending.push(...childSessionIds(ex));
    }
    if (!sessions.length) notes.push("No se encontraron sesiones de opencode en la ventana indicada para este repositorio.");
  }

  const rows = aggregateSessions(exportsList, { since, until });
  const hashes = hashAgents([...new Set(rows.map((r) => r.agent))], resolve(directory, ".opencode", "agents"));
  const agents = rollupByAgent(rows, workflowDoneByAgent(workflows), hashes);
  const totals = agents.reduce(
    (t, a) => {
      t.sessions += a.sessions;
      t.messages += a.messages;
      for (const k of Object.keys(t.tokens)) t.tokens[k] += a.tokens[k];
      t.cost += a.cost;
      t.busy_ms += a.busy_ms;
      return t;
    },
    { sessions: 0, messages: 0, tokens: { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0, total: 0 }, cost: 0, busy_ms: 0 },
  );
  if (!(input && input !== true) && projectId && projectId !== true) {
    const declared = (runMongo(`db.getCollection("quality_evaluations").find({ project_id: ${JSON.stringify(projectId)}, invalido: { $ne: true } }, { model: 1 }).toArray()`) || []).map((d) => d.model);
    notes.push(...judgeModelNotes(agents, declared));
  }
  const info = gitInfo();
  if (info.dirty) notes.push("El arbol de trabajo tiene cambios sin confirmar en agentes/skills/esquemas: los hashes pueden no corresponder a lo ejecutado. Congelar con un git tag.");
  if (!info.tags.length) notes.push("El commit actual no tiene un git tag de corrida.");

  const doc = {
    id: randomUUID(),
    project_id: projectId && projectId !== true ? projectId : null,
    module: module && module !== true ? module : null,
    collected_at: new Date().toISOString(),
    window: { since, until },
    git: info,
    agents,
    totals,
    human: humanWait(decisions),
    notes,
  };

  console.error(render(doc));
  console.log(JSON.stringify(doc, null, 2));

  if (process.argv.includes("--persist")) {
    if (!doc.project_id) {
      console.error("--persist requiere --project.");
      process.exit(2);
    }
    runMongo(`db.getCollection("telemetry").insertOne(Object.assign(${JSON.stringify(doc)}, { collected_at: new Date(${JSON.stringify(doc.collected_at)}) }))`);
    console.error("Telemetria guardada en la coleccion `telemetry`.");
  }
}

// Solo ejecuta main() al invocarlo por CLI (permite importar las funciones en pruebas).
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
