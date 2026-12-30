#!/usr/bin/env node
/**
 * architecture/phase3-gate.mjs
 *
 * Genera, de forma DETERMINISTA, el texto completo de la compuerta de Fase 3 (elegir el reparto de los casos de
 * uso en servicios): tabla comparativa de las dos propuestas (areas y clustering), servicios de cada una,
 * criterios a tener en cuenta y una recomendacion por criterios. El orquestador solo pega este texto; no lo
 * resume ni lo reformula. No usa LLM, no escribe.
 *
 * La Q del grafo completo (include + extend + dependencias de datos) se calcula aqui con las relaciones del modelo
 * de casos de uso y las dependencias de datos del especificador, que existen antes de la Fase 4.
 *
 * Uso:
 *   node .opencode/tools/architecture/phase3-gate.mjs --project <ID> [--format md|json]
 *   node .opencode/tools/architecture/phase3-gate.mjs --input fixture.json
 * Fixture: { runs: [clustering_evaluations...], use_case_model, specs }.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { qForGroups, latestRunByStrategy } from "../metrics/modularity.mjs";

const MONGO = {
  container: process.env.PHASE3_MONGO_CONTAINER || "tesis_mongodb",
  db: process.env.PHASE3_MONGO_DB || "tesis",
};
const asArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const MARGIN = 0.03; // diferencia por debajo de la cual una ventaja se considera pequeña
const f = (v) => (v === null || v === undefined ? "—" : String(v).replace(".", ","));

export function edgeSetsFrom(useCaseModel, specs) {
  const uml = [];
  for (const r of asArray(useCaseModel?.relationships)) {
    const t = String(r.type || "").toLowerCase();
    if ((t === "include" || t === "extend") && r.source_id && r.target_id) uml.push([r.source_id, r.target_id]);
  }
  const flow = [];
  for (const sp of asArray(specs)) for (const d of asArray(sp.data_dependencies)) if (sp.id_uc && d.related_uc_id) flow.push([sp.id_uc, d.related_uc_id]);
  return { uml, flow, full: [...uml, ...flow] };
}

function describe(run, edgeSets, total) {
  const q = qForGroups(run.groups, edgeSets);
  const sizes = asArray(run.groups).map((g) => asArray(g.use_case_ids).length);
  const biggest = Math.max(0, ...sizes);
  return {
    strategy: run.strategy,
    n_services: q.n_groups,
    sizes: [...sizes].sort((a, b) => b - a),
    biggest,
    biggest_pct: total ? Math.round((biggest / total) * 100) : null,
    q_uml: q.uml.q,
    q_full: q.full.q,
    cross_uml: q.uml.cross,
    cross_full: q.full.cross,
    silhouette: run.metrics?.silhouette ?? null,
    ari: run.metrics?.agreement_with_areas?.ari ?? null,
    nmi: run.metrics?.agreement_with_areas?.nmi ?? null,
    k: run.selected_k ?? run.metrics?.n_groups ?? q.n_groups,
  };
}

/** Compara dos propuestas por criterios. Devuelve ventajas por metrica y notas; no decide por la persona. */
export function compare(a, c) {
  const metrics = [
    ["Q de Newman (UML)", "q_uml"],
    ["Q de Newman (grafo completo)", "q_full"],
    ["Silhouette", "silhouette"],
  ];
  const wins = { areas: 0, clustering: 0 };
  const lines = [];
  for (const [label, key] of metrics) {
    if (a[key] === null || c[key] === null) continue;
    const diff = Number((c[key] - a[key]).toFixed(4));
    const winner = diff > 0 ? "clustering" : diff < 0 ? "areas" : null;
    if (winner) wins[winner] += 1;
    lines.push({ label, winner, diff: Math.abs(diff), small: Math.abs(diff) < MARGIN });
  }
  return { wins, lines };
}

export function renderGate({ runs, useCaseModel, specs }) {
  const byStrategy = latestRunByStrategy(runs);
  const areas = byStrategy.areas;
  const clus = byStrategy.clustering;
  if (!areas && !clus) return { ok: false, text: "No hay propuestas de Fase 3 guardadas: ejecuta primero el agente de Fase 3." };
  const edgeSets = edgeSetsFrom(useCaseModel, specs);
  const ucs = asArray(useCaseModel?.use_cases);
  const name = new Map(ucs.map((u) => [u.id_uc, u.nombre]));
  const total = ucs.length || asArray((areas ?? clus).groups).reduce((n, g) => n + asArray(g.use_case_ids).length, 0);
  const A = areas ? describe(areas, edgeSets, total) : null;
  const C = clus ? describe(clus, edgeSets, total) : null;
  const L = [];
  L.push("# Compuerta de Fase 3: elige cómo se reparten los casos de uso en servicios", "");
  L.push(`Se evaluaron ${total} casos de uso. Hay ${edgeSets.uml.length} relaciones include/extend y ${edgeSets.flow.length} dependencias de datos entre casos.`, "");
  const cols = [A && ["Por áreas funcionales", A], C && ["Por clustering", C]].filter(Boolean);
  L.push("## Comparación", "", `| Criterio | ${cols.map((x) => x[0]).join(" | ")} |`, `|---|${cols.map(() => "---").join("|")}|`);
  const row = (label, fn) => L.push(`| ${label} | ${cols.map((x) => fn(x[1])).join(" | ")} |`);
  row("Servicios", (x) => x.n_services);
  row("Tamaños (casos por servicio)", (x) => x.sizes.join(", "));
  row("Servicio más grande", (x) => `${x.biggest} casos (${x.biggest_pct}%)`);
  row("Q de Newman, solo include/extend", (x) => f(x.q_uml));
  row("Q de Newman, grafo completo (con datos)", (x) => f(x.q_full));
  row("Relaciones que cruzan servicios (completo)", (x) => x.cross_full);
  row("Silhouette", (x) => f(x.silhouette));
  if (C) row("Acuerdo con las áreas (ARI / NMI)", (x) => (x.strategy === "clustering" ? `${f(x.ari)} / ${f(x.nmi)}` : "—"));
  L.push("");
  for (const [label, run] of [["Por áreas funcionales", areas], ["Por clustering", clus]].filter((x) => x[1])) {
    L.push(`## Servicios de la propuesta ${label.toLowerCase()}`, "");
    for (const g of asArray(run.groups)) {
      const origin = g.areas_breakdown && run.strategy === "clustering" ? ` — vienen de: ${Object.entries(g.areas_breakdown).map(([k, v]) => `${k} (${v})`).join(", ")}` : g.area ? ` — ${g.area}` : "";
      L.push(`- **${g.group_id}** (${asArray(g.use_case_ids).length} casos)${origin}`);
      L.push(`  ${asArray(g.use_case_ids).map((id) => `${id} ${name.get(id) ?? ""}`.trim()).join("; ")}`);
    }
    L.push("");
  }
  L.push("## Criterios a tener en cuenta", "");
  if (A && C) {
    const cmp = compare(A, C);
    for (const l of cmp.lines) L.push(`- ${l.label}: ${l.winner ? `gana ${l.winner === "areas" ? "áreas" : "clustering"} por ${f(Number(l.diff.toFixed(4)))}${l.small ? " (diferencia pequeña)" : ""}` : "empate"}.`);
    L.push("");
  }
  const weak = [A, C].filter((x) => x && x.q_full < 0.3);
  if (weak.length) L.push(`- La Q del grafo completo queda bajo 0,3 en ${weak.map((x) => (x.strategy === "areas" ? "áreas" : "clustering")).join(" y ")}: la estructura de dependencias es débil, ninguna propuesta separa limpiamente.`);
  L.push("- Una Q alta no equivale a mejor diseño: premia no cortar relaciones, y por eso favorece servicios grandes o aislados.");
  L.push("- Silhouette se mide en el mismo espacio en que el clustering agrupa: es esperable que el clustering gane ahí. No es una prueba independiente.");
  L.push("- Las áreas conservan significado de negocio (cada servicio tiene un nombre de área); el clustering solo optimiza el grafo, y sus grupos pueden mezclar áreas.");
  if (C && C.ari !== null && C.ari < 0.5) L.push(`- El clustering coincide solo moderadamente con las áreas (ARI ${f(C.ari)}): revisa qué casos cambian de servicio.`);
  const big = [A, C].filter((x) => x && x.biggest_pct >= 25);
  for (const x of big) L.push(`- En la propuesta ${x.strategy === "areas" ? "por áreas" : "por clustering"} un servicio concentra ${x.biggest_pct}% de los casos: es un candidato a dividirse (puedes mover casos).`);
  if (A && C && Math.abs(A.cross_full - C.cross_full) > 0) L.push(`- Relaciones que cruzan servicios: ${A.cross_full} en áreas y ${C.cross_full} en clustering. Se agrupan en contratos por par de servicios, no uno por relación.`);
  L.push("");
  // Notas del script de clustering (regla de tamaño máximo, texto truncado, casos sin descripción; D-048).
  const clusNotes = asArray(clus?.notes).filter((n) => typeof n === "string" && n.trim());
  if (clusNotes.length) {
    L.push("## Notas del cálculo del clustering", "");
    for (const n of clusNotes) L.push(`- ${n}`);
    L.push("");
  }
  if (A && C) {
    const cmp = compare(A, C);
    const w = cmp.wins.clustering === cmp.wins.areas ? null : cmp.wins.clustering > cmp.wins.areas ? "clustering" : "areas";
    const clear = cmp.lines.some((l) => l.winner === w && !l.small);
    L.push("## Recomendación por criterios", "");
    if (!w) L.push("Las métricas empatan. Con empate, la recomendación es **áreas**, por su significado de negocio.");
    else if (w === "areas") L.push(`**Áreas** gana ${cmp.wins.areas} de ${cmp.lines.length} métricas${clear ? "" : ", con diferencias pequeñas"} y además conserva el significado de negocio.`);
    else L.push(`**Clustering** gana ${cmp.wins.clustering} de ${cmp.lines.length} métricas${clear ? "" : ", pero con diferencias pequeñas"}. Pesa en contra que sus grupos pueden mezclar áreas y que Silhouette no es independiente de él.`);
    L.push("", "Es una orientación por números, no una decisión: la elección es tuya y debe sostenerse en cómo se leen los servicios, no solo en la métrica.", "");
  }
  L.push("## Cómo responder", "", "Elige `areas` o `clustering`. Opcional: para clustering, un `k` distinto (`selected_k`); para cualquiera, mover casos sueltos a otro grupo (`moves`, con el id del grupo de la propuesta elegida).");
  return { ok: true, text: L.join("\n"), summary: { areas: A, clustering: C } };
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
  let data;
  if (input) data = JSON.parse(readFileSync(input, "utf8"));
  else {
    if (!project || !/^[0-9a-zA-Z_-]{1,64}$/.test(project)) { console.error("Uso: --project <PROJECT_ID> | --input fixture.json"); process.exit(2); }
    const pid = JSON.stringify(project);
    data = {
      runs: runMongo(`db.getCollection("clustering_evaluations").find({ project_id: ${pid} }).toArray()`) || [],
      useCaseModel: runMongo(`db.getCollection("use_case_model").findOne({ project_id: ${pid} }) || null`),
      specs: runMongo(`db.getCollection("use_case_specification").find({ project_id: ${pid} }, { id_uc: 1, data_dependencies: 1 }).toArray()`) || [],
    };
  }
  if (data.use_case_model) data.useCaseModel = data.use_case_model;
  const r = renderGate(data);
  if (arg("--format") === "json") console.log(JSON.stringify(r, null, 2));
  else console.log(r.text);
  process.exit(r.ok ? 0 : 1);
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
