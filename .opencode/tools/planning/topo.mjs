#!/usr/bin/env node
/**
 * planning/topo.mjs
 *
 * Cálculo DETERMINISTA de la interfaz pública de cada microservicio (ARQ-01) a partir del
 * modelo de casos de uso y de la derivación de componentes (Fases 3 y 4). Solo lectura sobre
 * MongoDB: nunca escribe ni elimina documentos. El resultado se emite como JSON por stdout y
 * lo consumen `d-service-architecture` y `d-service-contract`.
 *
 * Modo:
 *   --mode public  Interfaz publica de cada microservicio (ARQ-01): los casos de uso que
 *                  dispara un actor HUMANO (asociacion directa en el modelo), llamados o no por
 *                  otro caso, agrupados por servicio como contrato `GatewayTo<Servicio>`.
 *                  Un caso cuyos actores son todos `sistema_externo` o `disparador_interno` no
 *                  es publico: se informa en `excluded_non_human`. Un actor sin `tipo` (modelos
 *                  anteriores) cuenta como humano.
 *
 * Relaciones `flow` de Fase 4 (dependencia de DATOS, ARQ-17): se ignoran aqui. No son
 * llamadas: no cambian que caso es raiz y las dependencias de datos en ambos sentidos
 * entre servicios formarian ciclos falsos.
 *
 * Uso:
 *   node .opencode/tools/planning/topo.mjs --mode public --project <PROJECT_ID>
 *
 * Opcion:
 *   --input <FILE>  Lee el modelo (ucm, specs, phase3, phase4) de un JSON local en vez de
 *                   MongoDB. Solo para pruebas: ver tools/planning/tests/.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const MONGO = {
  container: "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: "tesis",
};

const UUID_RE = /^[0-9a-zA-Z_-]{1,64}$/;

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

function get(doc, ...keys) {
  for (const k of keys) {
    if (doc && doc[k] !== undefined && doc[k] !== null) return doc[k];
  }
  return undefined;
}

function asArray(v) {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

// --------------------------------------------------------------------------- //
// Lectura del modelo
// --------------------------------------------------------------------------- //

function loadProject(projectId) {
  const pid = JSON.stringify(projectId);
  const ucm = runMongo(`db.getCollection("use_case_model").findOne({ project_id: ${pid} })`);
  const specs = runMongo(`db.getCollection("use_case_specification").find({ project_id: ${pid} }).toArray()`) || [];
  const phase3 = runMongo(
    `db.getCollection("components_derivation").findOne({ project_id: ${pid}, module: "architecture", phase: 3 })`,
  );
  const phase4 = runMongo(
    `db.getCollection("components_derivation").findOne({ project_id: ${pid}, module: "architecture", phase: 4 })`,
  );
  return { ucm: ucm || {}, specs, phase3: phase3 || {}, phase4: phase4 || {} };
}

/** Lee el modelo desde un JSON local (pruebas), con las mismas claves que devuelve loadProject. */
function loadFixture(file) {
  const raw = JSON.parse(readFileSync(file, "utf8"));
  return {
    ucm: raw.ucm || {},
    specs: raw.specs || [],
    phase3: raw.phase3 || {},
    phase4: raw.phase4 || {},
  };
}

// --------------------------------------------------------------------------- //
// Grafo: A -> B significa "A llama a B"
// --------------------------------------------------------------------------- //

function buildGraph(model, warnings) {
  const ucm = model.ucm || {};
  const useCases = asArray(ucm.use_cases);
  const ucIds = useCases
    .map((uc) => get(uc, "id_uc", "id"))
    .filter(Boolean)
    .sort();
  const ucSet = new Set(ucIds);

  const deps = new Map(ucIds.map((id) => [id, new Set()]));
  const actorTriggered = new Set();
  const nonHumanTriggered = new Map();
  const actorType = new Map(asArray(ucm.actors).map((a) => [get(a, "id_actor", "id"), get(a, "tipo")]));
  const NON_HUMAN = new Set(["sistema_externo", "disparador_interno"]);

  for (const rel of asArray(ucm.relationships)) {
    const type = String(get(rel, "type", "tipo") || "").toUpperCase();
    const source = get(rel, "source_id", "source_uc");
    const target = get(rel, "target_id", "target_uc");
    if (type === "ASSOCIATION") {
      if (target && ucSet.has(target)) {
        const tipo = actorType.get(source);
        if (NON_HUMAN.has(tipo)) {
          if (!nonHumanTriggered.has(target)) nonHumanTriggered.set(target, new Set());
          nonHumanTriggered.get(target).add(tipo);
        } else actorTriggered.add(target);
      }
      continue;
    }
    if ((type === "INCLUDE" || type === "EXTEND") && source && target) {
      if (ucSet.has(source) && ucSet.has(target) && source !== target) {
        // Quien LLAMA depende de quien es llamado. INCLUDE: el incluyente (source) llama al incluido (target).
        // EXTEND: el modelo UML guarda source=extensor y target=base, pero en ejecucion el BASE llama al extensor.
        const [caller, callee] = type === "EXTEND" ? [target, source] : [source, target];
        deps.get(caller).add(callee);
      } else if (!ucSet.has(source) || !ucSet.has(target)) {
        warnings.push(`Relacion ${type} ${source}->${target} referencia un UC inexistente.`);
      }
    }
  }

  // En nuevas corridas la participación UML no equivale a iniciar el caso.
  for (const spec of asArray(model.specs)) {
    if (!Array.isArray(spec.triggers)) continue; // compatibilidad de lectura, no migración
    actorTriggered.delete(spec.id_uc); nonHumanTriggered.delete(spec.id_uc);
    for (const t of spec.triggers) {
      if (t.kind === "human") actorTriggered.add(spec.id_uc);
      if (["external", "temporal"].includes(t.kind)) {
        if (!nonHumanTriggered.has(spec.id_uc)) nonHumanTriggered.set(spec.id_uc, new Set());
        nonHumanTriggered.get(spec.id_uc).add(t.kind === "external" ? "sistema_externo" : "disparador_interno");
      }
    }
  }

  // Fallback desde use_case_specification si use_case_model no trae relaciones.
  const hasUcmRels = asArray(ucm.relationships).some((r) =>
    ["INCLUDE", "EXTEND"].includes(String(get(r, "type", "tipo") || "").toUpperCase()),
  );
  if (!hasUcmRels) {
    for (const spec of model.specs) {
      const owner = get(spec, "id_uc", "id");
      if (!owner || !ucSet.has(owner)) continue;
      for (const rel of asArray(spec.relationships)) {
        const type = String(get(rel, "type", "tipo") || "").toLowerCase();
        const related = get(rel, "related_uc_id", "related_uc");
        if (!related || !ucSet.has(related) || related === owner) continue;
        // La especificacion registra la relacion en el caso base (owner): el base llama a related
        // tanto en include (incluido) como en extend (extensor), asi que owner depende de related.
        if (type === "include" || type === "extend") deps.get(owner).add(related);
      }
    }
    warnings.push("use_case_model sin relaciones INCLUDE/EXTEND: se uso use_case_specification como respaldo.");
  }

  // Relaciones include/extend de Fase 4 (redundantes, pero consistentes): source depende de target.
  // Las `flow` (dependencia de datos) no son llamadas: no cuentan (ver cabecera).
  for (const rel of asArray(model.phase4.phase4_associations)) {
    const source = get(rel, "source_uc", "source_id");
    const target = get(rel, "target_uc", "target_id");
    const type = String(get(rel, "type", "tipo") || "").toLowerCase();
    if (type !== "include" && type !== "extend") continue;
    if (source && target && ucSet.has(source) && ucSet.has(target) && source !== target) {
      deps.get(source).add(target);
    }
  }

  return { ucIds, ucSet, deps, actorTriggered, nonHumanTriggered };
}

// --------------------------------------------------------------------------- //
// Índices compartidos
// --------------------------------------------------------------------------- //

function groupIndex(model) {
  const ucToGroup = new Map();
  for (const grp of asArray(model.phase3.phase3_grouping)) {
    for (const uc of asArray(grp.use_case_ids)) {
      ucToGroup.set(uc, { service_name: grp.service_name, package_id: grp.group_id });
    }
  }
  return ucToGroup;
}

function reqIndex(model) {
  const byUc = new Map();
  for (const spec of asArray(model.specs)) {
    const id = get(spec, "id_uc", "id");
    if (id) byUc.set(id, asArray(spec.req_ids).slice().sort());
  }
  return byUc;
}

/**
 * Santos et al. (2019, Fig. 5b): cada participante expone los metodos de su propio proposito
 * ("exposed service, e.g., in an API"), no solo los que nacen de llamadas entre servicios.
 * Un caso de uso entra en la interfaz publica de su servicio si lo dispara un actor, aunque
 * ademas lo llame otro caso (D-021): la asociacion actor-caso del modelo dice que alguien lo
 * ejecuta directamente, y si lo incluye otro caso del MISMO servicio no genera contrato entre
 * servicios, asi que sin esto quedaria sin ninguna API. Ese caso figura tambien en el contrato
 * entre servicios cuando la llamada cruza de grupo. Antes (D-014) se excluia si `indegree > 0`.
 */
function publicInterfaces(projectId, model) {
  const warnings = [];
  const graph = buildGraph(model, warnings);
  const { ucIds, actorTriggered, nonHumanTriggered, deps } = graph;

  const groups = groupIndex(model);
  const reqs = reqIndex(model);
  const byGroup = new Map();
  const sinGrupo = [];
  for (const uc of ucIds) {
    if (!actorTriggered.has(uc)) continue;
    const g = groups.get(uc);
    if (!g) {
      sinGrupo.push(uc);
      continue;
    }
    if (!byGroup.has(g.package_id)) byGroup.set(g.package_id, { ...g, use_case_ids: [] });
    byGroup.get(g.package_id).use_case_ids.push(uc);
  }
  if (sinGrupo.length) warnings.push(`Casos de uso publicos sin microservicio en phase3_grouping: ${sinGrupo.join(", ")}.`);

  // Casos cuyos actores son todos no humanos: no tienen API publica. Si ademas ningun caso los llama
  // (include/extend), no hay forma de ejecutarlos en el diseno: se avisa.
  const called = new Set([...deps.values()].flatMap((callees) => [...callees]));
  const excluded = [...nonHumanTriggered.entries()]
    .filter(([uc]) => !actorTriggered.has(uc))
    .map(([uc, tipos]) => ({ use_case_id: uc, actor_types: [...tipos].sort(), called_by_other_use_case: called.has(uc) }))
    .sort((a, b) => a.use_case_id.localeCompare(b.use_case_id));
  for (const e of excluded) {
    if (!asArray(model.specs).some(s => s.id_uc === e.use_case_id && Array.isArray(s.triggers)) && !e.called_by_other_use_case && !e.actor_types.includes("disparador_interno")) warnings.push(`${e.use_case_id}: solo lo disparan sistemas externos y ningun caso lo llama; revisa si falta un actor humano o una relacion.`);
  }

  const services = [...byGroup.values()]
    .sort((a, b) => String(a.package_id).localeCompare(String(b.package_id)))
    .map((g) => ({
      group_id: g.package_id,
      service_name: g.service_name,
      contract_name: `GatewayTo${g.service_name}`,
      use_case_ids: g.use_case_ids.slice().sort(),
      req_ids: [...new Set(g.use_case_ids.flatMap((uc) => reqs.get(uc) || []))].sort(),
    }));

  return {
    mode: "public",
    project_id: projectId,
    consumer: { id: "GATEWAY", name: "Gateway" },
    services,
    coverage: {
      actor_triggered: [...actorTriggered].filter((uc) => graph.ucSet.has(uc)).length,
      public_use_cases: services.reduce((n, s) => n + s.use_case_ids.length, 0),
      services_with_public_interface: services.length,
      excluded_non_human: excluded.length,
    },
    excluded_non_human: excluded,
    warnings,
  };
}

function main() {
  const mode = arg("--mode");
  const projectId = arg("--project");
  if (mode !== "public") {
    console.error("Uso: --mode public --project <PROJECT_ID>");
    process.exit(2);
  }
  if (!projectId || !UUID_RE.test(projectId)) {
    console.error("--project debe ser un id valido.");
    process.exit(2);
  }

  const input = arg("--input");
  const model = input ? loadFixture(input) : loadProject(projectId);
  console.log(JSON.stringify(publicInterfaces(projectId, model), null, 2));
}

main();
