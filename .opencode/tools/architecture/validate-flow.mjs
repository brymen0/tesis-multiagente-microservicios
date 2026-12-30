#!/usr/bin/env node
/** D-028: deriva y valida phase4_data_dependencies desde evidencia y dueño del objeto.
 * --mode derive --project ID | --input fixture.json; sin escrituras en Mongo.
 * Fixture: {use_case_model, specs, domain_model, phase2, phase3, phase4}.
 * Los flow legados se rechazan: regenerar Fase 4 y derivados.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { producerDato } from "./shared-data.mjs";

const MONGO = {
  container: process.env.FLOW_MONGO_CONTAINER || "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: process.env.FLOW_MONGO_DB || "tesis",
};

const asArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

/** Normaliza para comparar citas: sin acentos, minusculas, espacios colapsados. */
export function norm(text) {
  return String(text ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Indice de pasos de una especificacion por flujo, con la misma convencion de ids que el diseno
 * de pruebas: `main`, `OF-001`, `AF-001#b1` (una por rama), `EF-001`.
 */
export function stepsIndex(spec) {
  const idx = new Map();
  const put = (flowId, steps) => {
    for (const st of asArray(steps)) idx.set(`${flowId}|${st.step}`, String(st.description ?? ""));
  };
  put("main", spec?.main_flow);
  for (const f of asArray(spec?.optional_flows)) put(f.flow_id, f.steps);
  for (const f of asArray(spec?.exception_flows)) put(f.flow_id, f.steps);
  for (const f of asArray(spec?.alternative_flows)) asArray(f.branches).forEach((b, i) => put(`${f.flow_id}#b${i + 1}`, b.steps));
  return idx;
}

// D-028: dependencias de datos separadas de llamadas; dueño obtenido del objeto.
const entityKey = (s) => norm(s).replace(/[^a-z0-9]/g, "");
function detailedSteps(spec) {
  const out = new Map();
  const put = (id, steps) => asArray(steps).forEach(s => out.set(`${id}|${s.step}`, s));
  put("main", spec.main_flow);
  for (const f of [...asArray(spec.optional_flows), ...asArray(spec.exception_flows)]) put(f.flow_id, f.steps);
  for (const f of asArray(spec.alternative_flows)) asArray(f.branches).forEach((b,i) => put(`${f.flow_id}#b${i+1}`, b.steps));
  return out;
}
/**
 * Pares dirigidos de servicio "A invoca a B": hay un include/extend cuyo llamador esta en A y su llamado en B.
 * Convencion: include, el incluyente (source) llama al incluido (target); extend, el BASE (target) llama al extensor (source).
 */
function invocationPairs(useCaseModel, ucGroups) {
  const pairs = new Set();
  for (const r of asArray(useCaseModel?.relationships)) {
    const type = String(r.type ?? "").toUpperCase();
    if (type !== "INCLUDE" && type !== "EXTEND") continue;
    const [caller, callee] = type === "EXTEND" ? [r.target_id, r.source_id] : [r.source_id, r.target_id];
    const a = ucGroups.get(caller)?.[0], b = ucGroups.get(callee)?.[0];
    if (a && b && a !== b) pairs.add(`${a}>${b}`);
  }
  return pairs;
}

export function deriveFlows({ specs, phase2, phase3, domainModel, useCaseModel }) {
  const errors = [], warnings = [], dependencies = [];
  const groups = asArray(phase3?.phase3_grouping);
  const ucIds = new Set(asArray(useCaseModel?.use_cases).map(u => u.id_uc));
  const entities = new Set(asArray(domainModel?.clases).map(c => entityKey(c.nombre)));
  if (!entities.size) errors.push("falta el modelo de dominio");
  const owners = new Map(), ucGroups = new Map();
  for (const g of groups) {
    for (const id of asArray(g.object_ids)) owners.set(id, [...(owners.get(id) ?? []), g.group_id]);
    for (const id of asArray(g.use_case_ids)) ucGroups.set(id, [...(ucGroups.get(id) ?? []), g.group_id]);
  }
  const datos = asArray(phase2?.phase2_global_consolidation).filter(o => o.type === "dato");
  const invokes = invocationPairs(useCaseModel, ucGroups);
  const seen = new Set();
  for (const spec of asArray(specs)) for (const d of asArray(spec.data_dependencies)) {
    const label = `${spec.id_uc}/${d.flow}/${d.step}/${d.entity}`;
    const fail = m => errors.push(`${label}: ${m}`);
    let matches = datos.filter(o => entityKey(o.name) === entityKey(d.entity));
    if (!matches.length) {
      const p = producerDato(datos, d.related_uc_id);
      if (p) { matches = [p]; warnings.push(`${label}: ninguna entidad consolidada se llama así; se usa el dato del caso productor ${d.related_uc_id} (${p.name}, ${p.object_id}).`); }
    }
    const step = detailedSteps(spec).get(`${d.flow}|${d.step}`);
    const before = errors.length;
    if (!ucIds.has(spec.id_uc) || !ucIds.has(d.related_uc_id) || spec.id_uc === d.related_uc_id) fail("casos de uso inexistentes o iguales");
    if (!entities.has(entityKey(d.entity))) fail("entidad fuera del dominio");
    if (!step || !norm(d.text) || !norm(step.description).includes(norm(d.text))) fail("cita o paso sin evidencia válida");
    if (step?.req_id && !asArray(spec.req_ids).includes(step.req_id)) fail("requisito del paso fuera de la especificación");
    if (matches.length !== 1) fail("dato ausente o ambiguo; resolver antes de continuar");
    const object = matches[0];
    const owner = owners.get(object?.object_id) ?? [];
    const consumer = ucGroups.get(spec.id_uc) ?? [];
    if (owner.length !== 1 || consumer.length !== 1) fail("dueño o grupo consumidor ausente o múltiple");
    if (errors.length !== before) continue;
    const dependency_id = 'DATA-' + [spec.id_uc,d.related_uc_id,d.entity,d.flow,String(d.step)].map(encodeURIComponent).join('|');
    if (seen.has(dependency_id)) { fail("dependencia duplicada"); continue; }
    seen.add(dependency_id);
    if (!step.req_id) warnings.push(`${label}: paso sin req_id; trazabilidad a requisito incompleta`);
    const scope = owner[0] === consumer[0] ? "internal" : "cross";
    const dep = { dependency_id, consumer_uc: spec.id_uc, related_uc: d.related_uc_id,
      object_id: object.object_id, entity: d.entity, consumer_group: consumer[0], owner_group: owner[0],
      scope,
      evidence: { flow: d.flow, step: d.step, text: d.text, req_id: step.req_id ?? null } };
    // Entre servicios: si el servicio dueño ya invoca al servicio consumidor, el dueño pasa el dato en la propia
    // invocacion y no se crea una consulta de vuelta (evita el ciclo dueño -> consumidor -> dueño). Si no, consulta.
    if (scope === "cross") dep.delivery = invokes.has(`${owner[0]}>${consumer[0]}`) ? "invocation" : "query";
    dependencies.push(dep);
  }
  for (const o of asArray(phase3?.data_ownership)) if ((owners.get(o.object_id) ?? []).length !== 1 || owners.get(o.object_id)[0] !== o.owner_group) errors.push(`${o.object_id}: data_ownership obsoleto`);
  // El resumen debe existir tras apply, incluso cuando está vacío. No acepta pérdida de la compuerta.
  if (!Array.isArray(phase3?.data_consumption)) errors.push("falta data_consumption: repetir compuerta y apply de Fase 3");
  else {
    const summary = new Map();
    for (const d of dependencies.filter(d => d.scope === "cross")) {
      const x = summary.get(d.object_id) ?? { owner_group: d.owner_group, consumers: new Set(), ucs: new Set() };
      x.consumers.add(d.consumer_group); x.ucs.add(d.consumer_uc); summary.set(d.object_id,x);
    }
    const sorted = a => JSON.stringify([...a].sort());
    const actual = asArray(phase3.data_consumption);
    if (actual.length !== summary.size || actual.some(x => {
      const y = summary.get(x.object_id);
      return !y || x.owner_group !== y.owner_group || sorted(asArray(x.consumer_groups)) !== sorted(y.consumers) || sorted(asArray(x.use_case_ids)) !== sorted(y.ucs);
    })) errors.push("data_consumption obsoleto o incompleto: repetir compuerta y apply");
  }
  dependencies.sort((a,b) => a.dependency_id.localeCompare(b.dependency_id));
  return { ok: !errors.length, dependencies, cross: dependencies.filter(d => d.scope === "cross").length, by_invocation: dependencies.filter(d => d.delivery === "invocation").length, errors, warnings };
}
export function validateFlows(data) {
  const expected = deriveFlows(data);
  const errors = [...expected.errors];
  if (!data.phase4 || !Array.isArray(data.phase4.phase4_data_dependencies)) errors.push("falta phase4_data_dependencies: regenerar Fase 4");
  if (asArray(data.phase4?.phase4_associations).some(r => r.type === "flow")) errors.push("flow legado: regenerar Fase 4, sin migración implícita");
  const actual = asArray(data.phase4?.phase4_data_dependencies);
  const byId = new Map(expected.dependencies.map(d => [d.dependency_id,d]));
  const seen = new Set();
  const canonical = v => JSON.stringify(v, Object.keys(v ?? {}).sort());
  for (const d of actual) {
    const e = byId.get(d.dependency_id);
    if (seen.has(d.dependency_id)) errors.push(`${d.dependency_id}: duplicada`);
    seen.add(d.dependency_id);
    if (!e || Object.keys(e).some(k => k === 'evidence' ? canonical(d[k]) !== canonical(e[k]) : d[k] !== e[k])) errors.push(`${d.dependency_id}: no coincide con evidencia y dueño actuales`);
  }
  for (const id of byId.keys()) if (!seen.has(id)) errors.push(`${id}: dependencia omitida`);
  return { ok: !errors.length, dependencies: actual.length, cross: expected.cross, errors, warnings: expected.warnings };
}

// --------------------------------------------------------------------------- //
// Entradas
// --------------------------------------------------------------------------- //

function runMongo(expr) {
  const out = execFileSync(
    "docker",
    ["exec", "-i", MONGO.container, "mongosh", "-u", MONGO.user, "-p", MONGO.pass, "--authenticationDatabase", MONGO.authDb, MONGO.db, "--quiet", "--eval", `print(EJSON.stringify(${expr}))`],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const t = out.trim();
  return t ? JSON.parse(t) : null;
}

function loadProject(projectId) {
  const pid = JSON.stringify(projectId);
  const phase = (n) => runMongo(`db.getCollection("components_derivation").findOne({ project_id: ${pid}, module: "architecture", phase: ${n} }) || null`);
  return {
    useCaseModel: runMongo(`db.getCollection("use_case_model").findOne({ project_id: ${pid} }) || null`),
    specs: runMongo(`db.getCollection("use_case_specification").find({ project_id: ${pid} }).toArray()`) || [],
    domainModel: runMongo(`db.getCollection("domain_model").findOne({ project_id: ${pid} }) || null`),
    phase2: phase(2),
    phase3: phase(3),
    phase4: phase(4),
  };
}

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
}

function main() {
  const input = arg("--input");
  const project = arg("--project");
  let data;
  if (input) {
    const fx = JSON.parse(readFileSync(input, "utf8"));
    data = { useCaseModel: fx.use_case_model, specs: fx.specs, domainModel: fx.domain_model, phase2: fx.phase2, phase3: fx.phase3, phase4: fx.phase4 };
  } else {
    if (!project || !/^[0-9a-zA-Z_-]{1,64}$/.test(project)) {
      console.error("Uso: --project <PROJECT_ID> | --input fixture.json");
      process.exit(2);
    }
    data = loadProject(project);
  }
  const result = arg("--mode") === "derive" ? deriveFlows(data) : validateFlows(data);
  console.log(JSON.stringify(result, null, 2));
  if (result.ok === false || result.errors.length) process.exit(1);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
