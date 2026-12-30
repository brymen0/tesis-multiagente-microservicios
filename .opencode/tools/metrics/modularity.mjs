#!/usr/bin/env node
/**
 * metrics/modularity.mjs
 *
 * Cálculo DETERMINISTA de la modularidad (cohesión + acoplamiento) del sistema
 * derivado por el pipeline 4SRS-MSLA. Persiste UN documento por `project_id` en
 * `modularity_evaluations`, con:
 *
 *   measurements  medido general por métrica
 *                   - modularity, silhouette  -> de sistema (se LEEN de clustering_evaluations)
 *                   - lcom, wsic, cbm         -> por servicio (peor caso = máximo)
 *                   - sdbi                    -> razón de sistema
 *   services      desglose por servicio
 *
 * Solo valores medidos: el script no guarda umbrales ni veredictos («cumple» / «no cumple»). La interpretación
 * contra la literatura se hace fuera del pipeline (METRICAS-MODULARIDAD.md y la tesis).
 *
 * `--level design|code|all` SOLO selecciona qué calcular (no se persiste el nivel);
 * el documento se FUSIONA por project_id, de modo que arquitectura (diseño) e
 * implementación (SDBI de código) acumulan en el mismo documento sin pisarse.
 *
 * Uso:
 *   node .opencode/tools/metrics/modularity.mjs --project <ID> --level design [--random-n 5000] [--seed 7]
 *     (--random-n 0 omite la referencia con particiones aleatorias)
 *   node .opencode/tools/metrics/modularity.mjs --project <ID> --level code --monorepo <RUTA>
 *   node .opencode/tools/metrics/modularity.mjs --project <ID> --level all --monorepo <RUTA> --persist
 *
 * Responsabilidad del cálculo: solo aritmética determinista. Nunca lo sustituye un LLM.
 */

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// --------------------------------------------------------------------------- //
// Configuración
// --------------------------------------------------------------------------- //

const MONGO = {
  container: "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: process.env.MODULARITY_MONGO_DB || "tesis",
};

const METRIC_KEYS = ["modularity", "modularity_full", "silhouette", "lcom", "wsic", "cbm", "cycles", "sdbi"];


// --------------------------------------------------------------------------- //
// CLI y utilitarios
// --------------------------------------------------------------------------- //

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  if (i >= 0) {
    const v = process.argv[i + 1];
    return v !== undefined && !v.startsWith("--") ? v : true;
  }
  return fallback;
}

function hasFlag(name) {
  return process.argv.includes(name);
}

function round(v, digits = 4) {
  if (v === null || v === undefined || Number.isNaN(v)) return null;
  const f = 10 ** digits;
  return Math.round(Number(v) * f) / f;
}

function numOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// --------------------------------------------------------------------------- //
// Lectura de MongoDB (mongosh via docker exec)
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
    if (typeof v.$date === "string") return v.$date;
    if (v.$date && typeof v.$date === "object" && typeof v.$date.$numberLong === "string") {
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

// Elige la corrida de clustering de la que proviene la particion persistida en la Fase 3 (`source_run`);
// sin ese dato, la mas reciente. Ver clustering_evaluations.md.
export function pickClusteringRun(phase3, runs) {
  const ordered = [...(runs || [])].sort((x, y) => (y.run ?? 0) - (x.run ?? 0));
  if (phase3 && phase3.source_run != null) {
    const found = ordered.find((r) => r.run === Number(phase3.source_run));
    if (found) return found;
  }
  return ordered[0] ?? null;
}

function fetchClustering(projectId) {
  const pid = JSON.stringify(projectId);
  const phase3 = runMongo(
    `db.getCollection("components_derivation").findOne({ project_id: ${pid}, module: "architecture", phase: 3 }, { source_run: 1 }) || null`,
  );
  const runs = runMongo(`db.getCollection("clustering_evaluations").find({ project_id: ${pid} }).toArray()`) || [];
  return pickClusteringRun(phase3, runs);
}

function fetchServiceArchitecture(projectId) {
  const pid = JSON.stringify(projectId);
  return runMongo(
    `db.getCollection("service_architecture").findOne({ project_id: ${pid}, module: "architecture" }, { service_architecture: 1 }) || null`,
  );
}

function fetchContractSpecs(projectId) {
  const pid = JSON.stringify(projectId);
  return (
    runMongo(
      `db.getCollection("service_contract_specifications").find({ project_id: ${pid}, module: "architecture" }, { interfaces: 1 }).toArray()`,
    ) || []
  );
}

function fetchExistingDoc(projectId) {
  const pid = JSON.stringify(projectId);
  return runMongo(`db.getCollection("modularity_evaluations").findOne({ project_id: ${pid} }) || null`);
}

// --------------------------------------------------------------------------- //
// Q de Newman sobre el grafo completo (MET-11)
// --------------------------------------------------------------------------- //

/**
 * Q de Newman de un grafo NO dirigido; cada relacion cuenta como peso 1, de modo que dos relaciones entre el
 * mismo par (p. ej. dos `flow` por entidades de datos distintas) pesan 2. Se ignoran lazos y casos de uso fuera
 * de la particion. Con pesos 1 y sin repetidos coincide con `cluster_use_cases.py::modularity`:
 *   Q = sum_c [ e_c/m - (d_c/2m)^2 ]   (e_c = peso dentro de c, d_c = suma de grados de c, m = peso total).
 * `groupOf`: Map caso_de_uso -> id de grupo.
 */
export function newmanQ(groupOf, edges) {
  const inside = new Map();
  const degree = new Map();
  let m = 0;
  for (const [a, b] of edges) {
    if (a === b || !groupOf.has(a) || !groupOf.has(b)) continue;
    m += 1;
    const ga = groupOf.get(a);
    const gb = groupOf.get(b);
    degree.set(ga, (degree.get(ga) || 0) + 1);
    degree.set(gb, (degree.get(gb) || 0) + 1);
    if (ga === gb) inside.set(ga, (inside.get(ga) || 0) + 1);
  }
  if (m === 0) return { q: 0, edges: 0, cross: 0 };
  let q = 0;
  for (const g of new Set(groupOf.values())) q += (inside.get(g) || 0) / m - ((degree.get(g) || 0) / (2 * m)) ** 2;
  const within = [...inside.values()].reduce((x, y) => x + y, 0);
  return { q, edges: m, cross: m - within };
}

/** Separa las asociaciones de la Fase 4 en grafo UML (include/extend), de datos (flow) y completo. */
export function edgesFromAssociations(assocs) {
  const uml = [];
  const flow = [];
  for (const r of assocs || []) {
    if (!r || !r.source_uc || !r.target_uc) continue;
    const type = String(r.type || "").toLowerCase();
    if (type === "include" || type === "extend") uml.push([r.source_uc, r.target_uc]);
    else if (type === "flow") flow.push([r.source_uc, r.target_uc]);
  }
  return { uml, flow, full: [...uml, ...flow] };
}

/**
 * Tamaños de los grupos y NED adaptado (Kalia et al. 2021, Mono2Micro: fracción de elementos en grupos de tamaño
 * no extremo; allí 5–20 clases, aquí el rango de diseño de casos de uso por servicio, D-008).
 */
export function sizesAndNed(groups, { min = 5, max = 10 } = {}) {
  const sizes = (groups || []).map((g) => (g.use_case_ids || []).length).filter((n) => n > 0).sort((a, b) => b - a);
  const total = sizes.reduce((a, b) => a + b, 0);
  const inRange = sizes.filter((n) => n >= min && n <= max).reduce((a, b) => a + b, 0);
  return { sizes, ned: total ? round(inRange / total) : null, ned_range: [min, max] };
}

/** Q de una particion (`groups` de clustering_evaluations) sobre los tres grafos. */
export function qForGroups(groups, edgeSets) {
  const groupOf = new Map();
  for (const g of groups || []) for (const uc of g.use_case_ids || []) groupOf.set(uc, g.group_id);
  const one = (edges) => {
    const r = newmanQ(groupOf, edges);
    return { q: round(r.q), edges: r.edges, cross: r.cross };
  };
  return { n_groups: new Set(groupOf.values()).size, uml: one(edgeSets.uml), flow: one(edgeSets.flow), full: one(edgeSets.full) };
}

// --------------------------------------------------------------------------- //
// Ciclos de dependencia entre servicios
// --------------------------------------------------------------------------- //

/**
 * Ciclos en el grafo dirigido consumidor -> proveedor de los contratos entre servicios (los contratos publicos
 * del gateway no cuentan). Un ciclo es una componente fuertemente conexa (Tarjan) con 2 o mas servicios: cada
 * servicio de ella depende, directa o indirectamente, de si mismo. Devuelve `cycles` (cuantas componentes),
 * `groups` (los servicios de cada una, ordenados) y `services_in_cycles`.
 */
export function dependencyCycles(saDoc) {
  const pairs = [];
  for (const item of saDoc?.service_architecture || []) {
    if (item?.contract_service?.kind && item.contract_service.kind !== "inter_service") continue;
    const parts = item?.contract_service?.participants || [];
    pairs.push([parts.find((p) => p.role === "consumer")?.name, parts.find((p) => p.role === "provider")?.name]);
  }
  return cyclesFromPairs(pairs);
}

/**
 * Ciclos de dependencia de una partición de casos de uso, sin contratos: cada relación de la Fase 4 se lleva al nivel
 * de servicio en la dirección de la dependencia (include y extend: del caso que ejecuta al ejecutado; flow: del caso
 * consumidor al caso relacionado). Permite comparar descomposiciones que no tienen arquitectura propia (la no elegida).
 * Es una aproximación: en los contratos, el proveedor de una consulta de datos es el dueño del dato (D-028), que puede
 * no ser el grupo del caso relacionado.
 */
export function partitionCycles(groups, edges) {
  const label = new Map();
  for (const g of groups || []) for (const uc of g.use_case_ids || []) label.set(uc, g.service_name || g.area || g.group_id);
  return cyclesFromPairs((edges || []).map(([a, b]) => [label.get(a), label.get(b)]));
}

/** Tarjan sobre pares dirigidos [consumidor, proveedor]; ignora pares incompletos y lazos. */
export function cyclesFromPairs(pairs) {
  const adj = new Map();
  for (const [consumer, provider] of pairs || []) {
    if (!consumer || !provider || consumer === provider) continue;
    if (!adj.has(consumer)) adj.set(consumer, new Set());
    if (!adj.has(provider)) adj.set(provider, new Set());
    adj.get(consumer).add(provider);
  }
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const groups = [];
  let counter = 0;
  const visit = (v) => {
    index.set(v, counter);
    low.set(v, counter);
    counter += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) || []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
    }
    if (low.get(v) === index.get(v)) {
      const comp = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      if (comp.length > 1) groups.push(comp.sort());
    }
  };
  for (const v of [...adj.keys()].sort()) if (!index.has(v)) visit(v);
  groups.sort((x, y) => (x[0] < y[0] ? -1 : 1));
  return {
    services: adj.size,
    dependencies: [...adj.values()].reduce((n, set) => n + set.size, 0),
    cycles: groups.length,
    groups,
    services_in_cycles: groups.reduce((n, g) => n + g.length, 0),
  };
}

// --------------------------------------------------------------------------- //
// Referencia con particiones aleatorias (OE3)
// --------------------------------------------------------------------------- //

const RANDOM_DEFAULTS = { n: 5000, seed: 7 };

// Generador pseudoaleatorio con semilla (mulberry32): mismo resultado en cada ejecucion y maquina.
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Modelo nulo: reparte AL AZAR los mismos casos de uso en grupos de los mismos tamanos que `groups` y
 * calcula su Q sobre los tres grafos (la misma particion aleatoria para los tres, para que sean comparables).
 * Devuelve, por grafo: Q observada, media, desviacion, percentil 95, maximo del azar, `p` (fraccion de
 * particiones aleatorias con Q >= la observada, con correccion +1) y `z`.
 */
export function randomBaseline(groups, edgeSets, { n = RANDOM_DEFAULTS.n, seed = RANDOM_DEFAULTS.seed } = {}) {
  const ucs = [];
  const sizes = [];
  for (const g of groups || []) {
    sizes.push((g.use_case_ids || []).length);
    ucs.push(...(g.use_case_ids || []));
  }
  const observed = qForGroups(groups, edgeSets);
  const rnd = seededRandom(seed);
  const names = ["uml", "flow", "full"];
  const draws = { uml: [], flow: [], full: [] };
  for (let i = 0; i < n; i += 1) {
    const order = [...ucs];
    for (let j = order.length - 1; j > 0; j -= 1) {
      const k = Math.floor(rnd() * (j + 1));
      [order[j], order[k]] = [order[k], order[j]];
    }
    const groupOf = new Map();
    let pos = 0;
    sizes.forEach((size, gi) => {
      for (let t = 0; t < size; t += 1) groupOf.set(order[pos + t], gi);
      pos += size;
    });
    for (const name of names) draws[name].push(newmanQ(groupOf, edgeSets[name]).q);
  }
  const out = { n, seed, sizes };
  for (const name of names) {
    const v = draws[name].slice().sort((x, y) => x - y);
    const mean = v.reduce((x, y) => x + y, 0) / (v.length || 1);
    const sd = Math.sqrt(v.reduce((x, y) => x + (y - mean) ** 2, 0) / (v.length || 1));
    const obs = observed[name].q;
    const ge = v.filter((x) => x >= obs - 1e-12).length;
    out[name] = {
      observed: obs,
      mean: round(mean),
      sd: round(sd),
      p95: round(v[Math.min(v.length - 1, Math.floor(0.95 * v.length))]),
      max: round(v[v.length - 1]),
      p: round((ge + 1) / (v.length + 1), 5),
      z: sd > 0 ? round((obs - mean) / sd, 2) : null,
    };
  }
  return out;
}

function fetchPhase4Associations(projectId) {
  const pid = JSON.stringify(projectId);
  const doc = runMongo(
    `db.getCollection("components_derivation").findOne({ project_id: ${pid}, module: "architecture", phase: 4 }, { phase4_associations: 1, phase4_data_dependencies: 1 }) || null`,
  );
  if (!doc) return null;
  // Métrica de particiones de CASOS: conserva procedencia funcional, no inventa un UC del dueño.
  return [...(doc.phase4_associations ?? []), ...(doc.phase4_data_dependencies ?? []).map(d => ({
    type: "flow", source_uc: d.consumer_uc, target_uc: d.related_uc,
  }))];
}

function fetchAllClusteringRuns(projectId) {
  const pid = JSON.stringify(projectId);
  return runMongo(`db.getCollection("clustering_evaluations").find({ project_id: ${pid} }).toArray()`) || [];
}

/** Ultima corrida de cada estrategia (areas | clustering), para comparar las dos descomposiciones (OE3). */
export function latestRunByStrategy(runs) {
  const out = {};
  for (const r of [...(runs || [])].sort((x, y) => (x.run ?? 0) - (y.run ?? 0))) if (r.strategy) out[r.strategy] = r;
  return out;
}

// --------------------------------------------------------------------------- //
// Cálculo — nivel DESIGN
// --------------------------------------------------------------------------- //

// CBM solo mide el acoplamiento ENTRE microservicios: los contratos publicos (GatewayTo<Servicio>,
// ARQ-01) tienen como consumidor al gateway externo y no son acoplamiento entre servicios.
export function computeCbm(saDoc) {
  const consumedBy = {};
  const producedBy = {};
  const names = new Set();

  for (const item of saDoc?.service_architecture || []) {
    if (item?.contract_service?.kind && item.contract_service.kind !== "inter_service") continue;
    const parts = item?.contract_service?.participants || [];
    const consumer = parts.find((p) => p.role === "consumer");
    const provider = parts.find((p) => p.role === "provider");
    if (!consumer || !provider) continue;
    names.add(consumer.name);
    names.add(provider.name);
    (consumedBy[consumer.name] ||= new Set()).add(provider.name);
    (producedBy[provider.name] ||= new Set()).add(consumer.name);
  }

  const cbm = {};
  for (const s of names) {
    const consumed = consumedBy[s] || new Set();
    const produced = producedBy[s] || new Set();
    const total = new Set([...consumed, ...produced]);
    cbm[s] = total.size ? consumed.size / total.size : null;
  }
  return { cbm, names: [...names] };
}

// LCOM (variante API de Al-Debagy): 1 - SumMF/(M*F). Parámetros identificados por su `type`.
export function computeLcomAndWsic(specs, catalogs = []) {
  const methodsByService = {};
  for (const doc of specs) {
    for (const iface of doc.interfaces || []) {
      if (iface.role !== "provider") continue;
      const svc = iface.service_name || "?";
      (methodsByService[svc] ||= []).push(...(iface.methods || []));
    }
  }

  // Solo puertos inbound externos; operaciones internas y llamadas outbound no son superficie expuesta.
  for (const catalog of catalogs) {
    methodsByService[catalog.service_name] ||= [];
    for (const port of catalog.external_ports || []) if (port.direction === "inbound") (methodsByService[catalog.service_name] ||= []).push(...(port.methods || []));
  }
  for (const [svc, methods] of Object.entries(methodsByService)) {
    const seen = new Set();
    methodsByService[svc] = methods.filter(m => !m.operation_id || (!seen.has(m.operation_id) && seen.add(m.operation_id)));
  }
  const wsic = {};
  const lcom = {};
  for (const [svc, methods] of Object.entries(methodsByService)) {
    wsic[svc] = methods.length;
    const M = methods.length;
    const paramTypes = [];
    let totalOccurrences = 0;
    for (const m of methods) {
      for (const p of m.parameters || []) {
        paramTypes.push(p.type);
        totalOccurrences += 1;
      }
    }
    const F = new Set(paramTypes).size;
    lcom[svc] = M > 0 && F > 0 ? 1 - totalOccurrences / (M * F) : null;
  }
  return { wsic, lcom };
}

function maxOrNull(values) {
  const vals = values.filter((x) => x !== null && x !== undefined && Number.isFinite(Number(x)));
  return vals.length ? Math.max(...vals.map(Number)) : null;
}

function computeDesign(projectId, { randomN = RANDOM_DEFAULTS.n, randomSeed = RANDOM_DEFAULTS.seed } = {}) {
  const notes = [];
  const clustering = fetchClustering(projectId);
  const sa = fetchServiceArchitecture(projectId);
  const specs = fetchContractSpecs(projectId);
  const catalogs = runMongo(`db.service_specifications.find({project_id:${JSON.stringify(projectId)},module:"architecture"}).toArray()`) || [];

  if (!clustering) notes.push("Sin clustering_evaluations: modularity y silhouette sin dato.");
  if (!sa) notes.push("Sin service_architecture: cbm sin dato.");
  if (catalogs.length) notes.push("Operaciones canónicas expuestas deduplicadas por operation_id; inbound externos incluidos; internas/outbound excluidas de WSIC/LCOM. No comparable sin declarar esta versión.");
  if (!specs.length && !catalogs.length) notes.push("Sin service_contract_specifications: wsic y lcom sin dato.");

  const modularity = numOrNull(clustering?.metrics?.modularity);

  // MET-11: Q sobre el grafo completo de la Fase 4 (include + extend + flow), para el diseno elegido y para
  // cada estrategia (areas vs clustering), con los mismos grafos.
  const assocs = fetchPhase4Associations(projectId);
  notes.push("D-028: modularity_full usa procedencia funcional consumer_uc→related_uc para comparar particiones de casos; no mide la topología consumidor→dueño de contratos.");
  let modularityFull = null;
  const decompositions = {};
  if (!assocs) notes.push("Sin phase4_associations: modularity_full sin dato.");
  else {
    const edgeSets = edgesFromAssociations(assocs);
    if (clustering) {
      const r = qForGroups(clustering.groups, edgeSets);
      modularityFull = r.full.q;
      if (modularity !== null && Math.abs(r.uml.q - modularity) > 0.001) {
        notes.push(`La Q (solo UML) recalculada (${r.uml.q}) difiere de la guardada en clustering_evaluations (${modularity}).`);
      }
    }
    for (const [strategy, run] of Object.entries(latestRunByStrategy(fetchAllClusteringRuns(projectId)))) {
      decompositions[strategy] = { run: run.run, ...qForGroups(run.groups, edgeSets), ...sizesAndNed(run.groups), service_dependencies: partitionCycles(run.groups, edgeSets.full) };
      if (randomN > 0) decompositions[strategy].random = randomBaseline(run.groups, edgeSets, { n: randomN, seed: randomSeed });
    }
  }
  const silhouette = numOrNull(clustering?.metrics?.silhouette);

  const { cbm, names: saNames } = computeCbm(sa);
  const dependency = sa ? dependencyCycles(sa) : null;
  const { wsic, lcom } = computeLcomAndWsic(specs, catalogs);

  const allNames = [...new Set([...saNames, ...Object.keys(wsic)])].sort();
  const services = allNames.map((name) => ({
    service_name: name,
    wsic: numOrNull(wsic[name]),
    lcom: round(lcom[name]),
    cbm: round(cbm[name]),
    sdbi: null,
  }));

  const lcomMax = maxOrNull(services.map((s) => s.lcom));
  const wsicMax = maxOrNull(services.map((s) => s.wsic));
  const cbmMax = maxOrNull(services.map((s) => s.cbm));

  const measurements = {
    modularity,
    modularity_full: modularityFull,
    silhouette,
    lcom: lcomMax,
    wsic: wsicMax,
    cbm: cbmMax,
    cycles: dependency ? dependency.cycles : null,
  };

  return { measurements, services, notes, decompositions, dependency_cycles: dependency };
}

// --------------------------------------------------------------------------- //
// Cálculo — nivel CODE
// --------------------------------------------------------------------------- //

function findFiles(dir, fileName, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist") continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) findFiles(full, fileName, acc);
    else if (entry === fileName) acc.push(full);
  }
  return acc;
}

function computeCode(projectId, monorepo) {
  const notes = [];
  if (!monorepo || !existsSync(monorepo)) {
    return {
      available: false,
      measurements: { sdbi: null },
      services: [],
      notes: ["Monorepo no disponible (--monorepo no existe): sdbi sin dato."],
    };
  }

  const appsDir = join(monorepo, "apps");
  const files = findFiles(appsDir, "data-source.ts");
  const schemaByApp = {};
  for (const f of files) {
    const rel = f.slice(appsDir.length + 1);
    const app = rel.split(/[\\/]/)[0];
    let content = "";
    try {
      content = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    const m = content.match(/schema\s*:\s*['"]([^'"]+)['"]/);
    if (m) schemaByApp[app] = m[1];
  }

  const apps = Object.keys(schemaByApp);
  const schemaCount = {};
  for (const app of apps) schemaCount[schemaByApp[app]] = (schemaCount[schemaByApp[app]] || 0) + 1;

  let shared = 0;
  const services = apps.map((app) => {
    const isShared = schemaCount[schemaByApp[app]] > 1;
    if (isShared) shared += 1;
    return { service_name: app, wsic: null, lcom: null, cbm: null, sdbi: isShared ? 1 : 0 };
  });

  const sdbi = apps.length ? round(shared / apps.length) : null;
  if (!apps.length) notes.push("No se encontraron data-source.ts con schema en apps/.");
  if (files.length && !apps.length) notes.push("data-source.ts sin `schema:` detectable.");
  notes.push("lcom (código) pendiente: requiere parser de clases del monorepo.");

  return {
    available: true,
    measurements: { sdbi },
    services,
    notes,
  };
}

// --------------------------------------------------------------------------- //
// Fusión y persistencia (un documento por project_id)
// --------------------------------------------------------------------------- //

function normalizeMeasurements(m = {}) {
  const o = {};
  for (const k of METRIC_KEYS) o[k] = m[k] ?? null;
  return o;
}

function mergeMeasurements(a = {}, b = {}) {
  const o = { ...a };
  for (const [k, v] of Object.entries(b)) if (v !== null && v !== undefined) o[k] = v;
  return o;
}

function mergeServices(a = [], b = []) {
  const map = new Map();
  for (const s of a) map.set(s.service_name, { service_name: s.service_name, wsic: null, lcom: null, cbm: null, sdbi: null, ...s });
  for (const s of b) {
    const cur = map.get(s.service_name) || { service_name: s.service_name, wsic: null, lcom: null, cbm: null, sdbi: null };
    for (const k of ["wsic", "lcom", "cbm", "sdbi"]) {
      if (s[k] !== null && s[k] !== undefined) cur[k] = s[k];
    }
    map.set(s.service_name, cur);
  }
  return [...map.values()].sort((x, y) => (x.service_name < y.service_name ? -1 : 1));
}

function mergeDoc(base, partial) {
  return {
    measurements: mergeMeasurements(base.measurements, partial.measurements),
    services: mergeServices(base.services, partial.services),
    notes: [...new Set([...(base.notes || []), ...(partial.notes || [])])],
    decompositions: { ...(base.decompositions || {}), ...(partial.decompositions || {}) },
    dependency_cycles: partial.dependency_cycles ?? base.dependency_cycles ?? null,
  };
}

function persist(projectId, partial) {
  const existing = fetchExistingDoc(projectId);
  const merged = mergeDoc(existing || {}, partial);
  const doc = {
    project_id: projectId,
    measurements: normalizeMeasurements(merged.measurements),
    services: merged.services,
    notes: merged.notes,
    decompositions: merged.decompositions,
    dependency_cycles: merged.dependency_cycles ?? null,
  };
  const pid = JSON.stringify(projectId);
  const id = randomUUID();
  const expr =
    `db.getCollection("modularity_evaluations").updateOne(` +
    `{ project_id: ${pid} }, ` +
    `{ $set: Object.assign(${JSON.stringify(doc)}, { date: new Date() }), $unset: { thresholds: "", summary: "" }, $setOnInsert: { id: ${JSON.stringify(id)} } }, ` +
    `{ upsert: true })`;
  runMongo(expr);
  return doc;
}

// --------------------------------------------------------------------------- //
// main
// --------------------------------------------------------------------------- //

function fail(msg) {
  console.error(`ERROR: ${msg}`);
  process.exit(1);
}

function main() {
  const projectId = arg("--project");
  if (!projectId || projectId === true) fail("falta --project <PROJECT_ID>.");

  const levelArg = String(arg("--level", "design") || "design");
  const monorepo = arg("--monorepo");
  const persistFlag = hasFlag("--persist");

  const doDesign = levelArg === "all" || levelArg === "design";
  const doCode = levelArg === "all" || levelArg === "code";
  if (!doDesign && !doCode) fail("--level debe ser design | code | all.");

  const partial = { measurements: {}, services: [], notes: [], decompositions: {} };
  if (doDesign) {
    const n = arg("--random-n");
    const seed = arg("--seed");
    const d = computeDesign(projectId, {
      randomN: n === null || n === true ? RANDOM_DEFAULTS.n : Number(n),
      randomSeed: seed === null || seed === true ? RANDOM_DEFAULTS.seed : Number(seed),
    });
    Object.assign(partial, mergeDoc(partial, d));
  }
  if (doCode) {
    const c = computeCode(projectId, monorepo === true ? null : monorepo);
    Object.assign(partial, mergeDoc(partial, c));
  }

  let out;
  if (persistFlag) {
    out = persist(projectId, partial);
  } else {
    out = {
      project_id: projectId,
      measurements: normalizeMeasurements(partial.measurements),
      services: mergeServices([], partial.services),
      notes: partial.notes,
      decompositions: partial.decompositions || {},
      dependency_cycles: partial.dependency_cycles ?? null,
    };
  }

  console.log(JSON.stringify({ project_id: projectId, persisted: persistFlag, doc: out }, null, 2));
}

// Solo ejecuta main() al invocarlo por CLI (permite importar `pickClusteringRun` en pruebas).
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
