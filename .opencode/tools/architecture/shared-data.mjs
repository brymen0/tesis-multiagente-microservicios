#!/usr/bin/env node
/**
 * architecture/shared-data.mjs
 *
 * Propiedad de los datos entre servicios (REV-13, D-027; atiende ARQ-06). DETERMINISTA: no usa LLM.
 *
 * Problema: un dato (objeto `dato` de la Fase 2) puede ser creado por casos de uso que la Fase 3 dejo en
 * servicios distintos, o ser CONSUMIDO por un servicio distinto del que lo posee. Antes se asignaba por
 * mayoria de votos y nadie lo veia. Este script lo hace visible para la Compuerta Humana de la Fase 3.
 *
 * Dos listas, que piden decisiones distintas:
 *   1. `multiple_creators`: datos cuyos casos de uso de origen estan en mas de un grupo. La persona elige
 *      el DUENO (grupo). Propuesta por defecto: el grupo con mas casos de origen; si hay empate, queda
 *      marcado `tie` y se mantiene el grupo donde ya estaba el objeto.
 *   2. `cross_consumption`: datos que un caso de uso de OTRO grupo usa segun `data_dependencies` (cita
 *      literal validada por validate-flow.mjs). No requiere elegir nada: la persona confirma que el
 *      servicio consumidor depende del dueno del dato.
 *
 * Los roles de persona (clase del modelo de dominio con categoria "rol...") se excluyen de ambas listas:
 * un rol que aparece en varias areas es normal (son actores) y inflaba la medida.
 *
 * Modos:
 *   --mode detect --project <ID>            # lee Fase 2, Fase 3, especificaciones y dominio; no escribe
 *   --mode apply  --project <ID> --decisions -   [--human-decision-ref <ID>]
 *        stdin: [ { "object_id": "C-UC-007-d", "owner_group": "GRP-001", "source": "human_confirmed|human_changed|default" } ]
 *        Mueve cada dato al grupo elegido (solo `object_ids`: `use_case_ids` no cambia), y escribe en el
 *        bloque de Fase 3 `data_ownership` y `data_consumption`. Idempotente.
 *   --input fixture.json                    # sin MongoDB (pruebas): { phase2, phase3, specs, domain_model }
 *
 * Salida: JSON. Codigo 1 si hay errores. Nunca elimina documentos.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const MONGO = {
  container: process.env.SHARED_MONGO_CONTAINER || "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: process.env.SHARED_MONGO_DB || "tesis",
};

const asArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const SOURCES = new Set(["human_confirmed", "human_changed", "default"]);

/** Clave de comparacion de nombres: sin acentos, minusculas y sin espacios ni signos. */
export function key(text) {
  return String(text ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function context({ phase2, phase3, domainModel }) {
  const groups = asArray(phase3?.phase3_grouping);
  const groupOfUc = new Map();
  const groupOfObj = new Map();
  for (const g of groups) {
    for (const uc of asArray(g.use_case_ids)) groupOfUc.set(uc, g.group_id);
    for (const o of asArray(g.object_ids)) groupOfObj.set(o, g.group_id);
  }
  const serviceOf = new Map(groups.map((g) => [g.group_id, g.service_name ?? g.group_id]));
  const roleKeys = new Set(
    asArray(domainModel?.clases)
      .filter((c) => /^rol/i.test(String(c.categoria ?? "").trim()))
      .map((c) => key(c.nombre)),
  );
  const datos = asArray(phase2?.phase2_global_consolidation).filter((o) => o.type === "dato");
  const datoByKey = new Map(datos.map((o) => [key(o.name), o]));
  return { groups, groupOfUc, groupOfObj, serviceOf, roleKeys, datos, datoByKey };
}

/**
 * Dato del caso productor: cuando ninguna entidad consolidada de la Fase 2 coincide por nombre con la de una
 * dependencia (la Fase 1 crea un solo dato por caso, con el nombre de su entidad principal, y un caso puede producir
 * varias entidades: kits y etiquetas junto al equipo), se usa el dato cuyo origen incluye al caso relacionado que la
 * especificación declara como productor. Único candidato, o el `C-<caso>-d` si hay varios; si no, null (BIT-205).
 */
export function producerDato(datos, relatedUc) {
  const cands = (Array.isArray(datos) ? datos : []).filter((o) => (Array.isArray(o.origin) ? o.origin : []).includes(relatedUc));
  if (cands.length === 1) return cands[0];
  return cands.find((o) => o.object_id === `C-${relatedUc}-d`) ?? null;
}

export function detect({ phase2, phase3, specs, domainModel }) {
  const errors = [];
  const { groups, groupOfUc, groupOfObj, serviceOf, roleKeys, datos, datoByKey } = context({ phase2, phase3, domainModel });
  if (!groups.length) errors.push("no hay bloque de Fase 3 con grupos.");
  if (!datos.length && !errors.length) errors.push("la Fase 2 no tiene objetos de tipo dato.");

  const excludedRoles = [];
  const multiple_creators = [];

  for (const o of datos) {
    if (roleKeys.has(key(o.name))) {
      excludedRoles.push(o.name);
      continue;
    }
    const counts = new Map();
    const ucsByGroup = new Map();
    for (const uc of asArray(o.origin)) {
      const g = groupOfUc.get(uc);
      if (!g) {
        errors.push(`${o.object_id}: el caso de uso de origen ${uc} no tiene grupo en la Fase 3.`);
        continue;
      }
      counts.set(g, (counts.get(g) ?? 0) + 1);
      ucsByGroup.set(g, [...(ucsByGroup.get(g) ?? []), uc]);
    }
    if (counts.size < 2) continue;
    const current = groupOfObj.get(o.object_id) ?? null;
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const top = ranked[0][1];
    const leaders = ranked.filter(([, n]) => n === top).map(([g]) => g);
    const tie = leaders.length > 1;
    const proposed = tie ? (leaders.includes(current) ? current : leaders[0]) : leaders[0];
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    multiple_creators.push({
      object_id: o.object_id,
      name: o.name,
      current_group: current,
      proposed_owner: proposed,
      proposed_owner_service: serviceOf.get(proposed) ?? null,
      majority: `${top}/${total}`,
      status: tie ? "dudoso" : "probable",
      split: ranked.map(([g, n]) => ({ group_id: g, service_name: serviceOf.get(g) ?? null, use_cases: ucsByGroup.get(g), n })),
    });
  }
  multiple_creators.sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === "dudoso" ? -1 : 1));

  // Consumo entre grupos, respecto del dueno efectivo (el grupo donde esta el objeto `dato`).
  const byEntity = new Map();
  const unmatched = new Map();
  const byProducer = [];
  let dependencies = 0;
  for (const spec of asArray(specs)) {
    for (const d of asArray(spec.data_dependencies)) {
      dependencies += 1;
      const k = key(d.entity);
      // D-028: toda dependencia explícita se conserva, incluidos roles.
      let dato = datoByKey.get(k);
      if (!dato) {
        dato = producerDato(datos, d.related_uc_id);
        if (dato) byProducer.push({ entity: d.entity, use: `${spec.id_uc}->${d.related_uc_id}`, object_id: dato.object_id, as: dato.name });
      }
      if (!dato) {
        unmatched.set(d.entity, [...(unmatched.get(d.entity) ?? []), `${spec.id_uc}->${d.related_uc_id}`]);
        continue;
      }
      const owner = groupOfObj.get(dato.object_id);
      const consumer = groupOfUc.get(spec.id_uc);
      if (!owner || !consumer) {
        errors.push(`${spec.id_uc} -> ${d.entity}: falta grupo del dato o del consumidor.`);
        continue;
      }
      if (owner === consumer) continue;
      const e = byEntity.get(dato.object_id) ?? { object_id: dato.object_id, entity: dato.name, owner_group: owner, owner_service: serviceOf.get(owner) ?? null, consumers: new Map() };
      const c = e.consumers.get(consumer) ?? { group_id: consumer, service_name: serviceOf.get(consumer) ?? null, uses: [] };
      c.uses.push({ use_case: spec.id_uc, related_uc: d.related_uc_id, flow: d.flow, step: d.step });
      e.consumers.set(consumer, c);
      byEntity.set(dato.object_id, e);
    }
  }
  const cross_consumption = [...byEntity.values()]
    .map((e) => ({ ...e, consumers: [...e.consumers.values()] }))
    .sort((a, b) => a.entity.localeCompare(b.entity));

  return {
    ok: errors.length === 0,
    summary: {
      datos: datos.length,
      excluded_roles: excludedRoles.length,
      multiple_creators: multiple_creators.length,
      dudosos: multiple_creators.filter((m) => m.status === "dudoso").length,
      dependencies,
      cross_consumption: cross_consumption.length,
      unmatched_entities: unmatched.size,
    },
    multiple_creators,
    cross_consumption,
    unmatched_entities: [...unmatched.entries()].map(([entity, uses]) => ({ entity, uses })),
    matched_by_producer: byProducer,
    errors,
  };
}

/** Calcula el nuevo bloque de Fase 3 con los duenos elegidos. Funcion pura. */
export function applyOwnership({ phase2, phase3, specs, domainModel, decisions, decisionRef = null }) {
  const errors = [];
  const found = detect({ phase2, phase3, specs, domainModel });
  if (!found.ok) return { ok: false, errors: found.errors };
  const groupIds = new Set(asArray(phase3.phase3_grouping).map((g) => g.group_id));
  const byObj = new Map(found.multiple_creators.map((m) => [m.object_id, m]));
  const chosen = new Map();
  for (const d of asArray(decisions)) {
    const m = byObj.get(d.object_id);
    if (!m) {
      errors.push(`${d.object_id}: no es un dato con varios creadores.`);
      continue;
    }
    if (!groupIds.has(d.owner_group)) {
      errors.push(`${d.object_id}: el grupo ${d.owner_group} no existe en la Fase 3.`);
      continue;
    }
    if (d.source !== undefined && !SOURCES.has(d.source)) {
      errors.push(`${d.object_id}: source debe ser human_confirmed, human_changed o default.`);
      continue;
    }
    chosen.set(d.object_id, {
      owner_group: d.owner_group,
      source: d.source ?? (d.owner_group === m.proposed_owner ? "human_confirmed" : "human_changed"),
    });
  }
  for (const m of found.multiple_creators) if (!chosen.has(m.object_id)) errors.push(`${m.object_id}: falta la decision de dueno (hay ${found.multiple_creators.length} datos con varios creadores).`);
  if (errors.length) return { ok: false, errors };

  const grouping = asArray(phase3.phase3_grouping).map((g) => {
    const moved = new Set(chosen.keys());
    const kept = asArray(g.object_ids).filter((o) => !moved.has(o));
    const added = [...chosen.entries()].filter(([, c]) => c.owner_group === g.group_id).map(([o]) => o);
    return { ...g, object_ids: [...kept, ...added] };
  });
  const newPhase3 = { ...phase3, phase3_grouping: grouping };
  const after = detect({ phase2, phase3: newPhase3, specs, domainModel });
  const data_ownership = found.multiple_creators.map((m) => ({
    object_id: m.object_id,
    name: m.name,
    owner_group: chosen.get(m.object_id).owner_group,
    origin_groups: m.split.map((s) => s.group_id),
    source: chosen.get(m.object_id).source,
    decision_ref: decisionRef,
  }));
  const data_consumption = after.cross_consumption.map((e) => ({
    object_id: e.object_id,
    entity: e.entity,
    owner_group: e.owner_group,
    consumer_groups: e.consumers.map((c) => c.group_id),
    use_case_ids: [...new Set(e.consumers.flatMap((c) => c.uses.map((u) => u.use_case)))].sort(),
  }));
  return { ok: true, errors: [], phase3_grouping: grouping, data_ownership, data_consumption, moved: data_ownership.filter((o) => o.owner_group !== byObj.get(o.object_id).current_group).length };
}

// --------------------------------------------------------------------------- //
// Entradas y salidas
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
    phase2: phase(2),
    phase3: phase(3),
    specs: runMongo(`db.getCollection("use_case_specification").find({ project_id: ${pid} }).toArray()`) || [],
    domainModel: runMongo(`db.getCollection("domain_model").findOne({ project_id: ${pid} }) || null`),
  };
}

function persist(projectId, result) {
  const pid = JSON.stringify(projectId);
  const set = JSON.stringify({
    phase3_grouping: result.phase3_grouping,
    data_ownership: result.data_ownership,
    data_consumption: result.data_consumption,
  });
  const r = runMongo(`db.getCollection("components_derivation").updateOne({ project_id: ${pid}, module: "architecture", phase: 3 }, { $set: ${set} })`);
  if (!r || r.matchedCount !== 1) throw new Error("no se encontro el bloque de Fase 3 para actualizar.");
}

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v !== undefined && (v === "-" || !v.startsWith("--")) ? v : fallback;
}

function main() {
  const input = arg("--input");
  const project = arg("--project");
  const mode = arg("--mode", "detect");
  let data;
  if (input) {
    const fx = JSON.parse(readFileSync(input, "utf8"));
    data = { phase2: fx.phase2, phase3: fx.phase3, specs: fx.specs, domainModel: fx.domain_model };
  } else {
    if (!project || !/^[0-9a-zA-Z_-]{1,64}$/.test(project)) {
      console.error("Uso: --mode detect|apply --project <PROJECT_ID> | --input fixture.json");
      process.exit(2);
    }
    data = loadProject(project);
  }
  if (mode === "detect") {
    const r = detect(data);
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  }
  if (mode === "apply") {
    const raw = arg("--decisions") === "-" ? readFileSync(0, "utf8") : null;
    if (!raw) {
      console.error("apply requiere --decisions - con el JSON de decisiones por stdin.");
      process.exit(2);
    }
    const ref = arg("--human-decision-ref");
    const r = applyOwnership({ ...data, decisions: JSON.parse(raw), decisionRef: ref });
    if (!r.ok) {
      console.log(JSON.stringify({ ok: false, errors: r.errors }, null, 2));
      process.exit(1);
    }
    if (!input) persist(project, r);
    console.log(JSON.stringify({ ok: true, persisted: !input, moved: r.moved, data_ownership: r.data_ownership, data_consumption: r.data_consumption }, null, 2));
    return;
  }
  console.error("--mode debe ser detect o apply.");
  process.exit(2);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
