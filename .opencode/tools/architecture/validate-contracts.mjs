#!/usr/bin/env node
/**
 * architecture/validate-contracts.mjs
 *
 * Validacion DETERMINISTA de las especificaciones de contratos (Fase 7 de arquitectura, ARQ-13).
 * No usa LLM y no escribe. Comprueba lo que un agente que especifica contratos de uno en uno no ve:
 *
 *   - Consistencia ENTRE contratos del MISMO servicio proveedor: un DTO con el mismo nombre debe tener
 *     los mismos campos y tipos (y la misma naturaleza) en todos sus contratos; un enum con el mismo
 *     nombre, los mismos valores. (BIT-072: `PersonaAtendidaDto` y `DocumentoProcesoDto` tenian
 *     definiciones distintas.) El mismo nombre con otra forma en servicios proveedores DISTINTOS solo
 *     avisa: cada servicio es dueno de sus tipos.
 *   - Un MISMO metodo (mismo nombre) de un mismo servicio proveedor debe tener los mismos parametros y el
 *     mismo retorno en todos sus contratos; si el consumidor necesita otra forma, el metodo lleva otro nombre.
 *   - Cobertura dentro de cada contrato (contra `service_contracts`): cada caso de uso de la interfaz
 *     Proveedora tiene al menos un metodo; ningun metodo traza a un caso que no es de esa interfaz;
 *     cada requisito de la interfaz queda en la trazabilidad de algun metodo.
 *   - Cobertura GLOBAL de requisitos (solo AVISO, nunca error): requisitos vigentes (REQ-C funcionales no descartados) del proyecto que no aparecen en la
 *     trazabilidad de ningun metodo de ningun contrato. No es error porque el agente que corre el
 *     validador no puede arreglarlo (la causa esta aguas arriba) y forzarlo lo llevaria a inventar
 *     metodos para cubrir el requisito. Se reporta la cobertura como metrica (`reqs`).
 *
 * Uso:
 *   node .opencode/tools/architecture/validate-contracts.mjs --project <ID>
 *   node .opencode/tools/architecture/validate-contracts.mjs --input fixture.json   # sin MongoDB
 *
 * Fixture: { contracts: [service_contracts...], specs: [service_contract_specifications...], reqs?: [{ id }...] }.
 * Salida: JSON { ok, contracts, errors, warnings, reqs? }. Codigo 1 si hay errores.
 */

import { loadBoundaryInput } from "./boundary-plan.mjs";
import { validateServiceSpecifications } from "./validate-service-specifications.mjs";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const MONGO = {
  container: process.env.CONTRACTS_MONGO_CONTAINER || "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: process.env.CONTRACTS_MONGO_DB || "tesis",
};

const asArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const fieldKey = (f) => `${f.name}: ${f.type}`;
const sameSet = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Servicio proveedor del contrato: el dueño de los tipos que expone. */
function providerOf(spec) {
  return asArray(spec.interfaces).find((i) => i.role === "provider")?.service_name ?? "?";
}

/** Compara las definiciones de DTO y enum entre contratos. Devuelve { errors, warnings }. */
export function checkSharedTypes(specs) {
  const errors = [];
  const warnings = [];
  const dtos = new Map();
  const enums = new Map();
  const push = (map, name, def) => {
    if (!map.has(name)) map.set(name, []);
    map.get(name).push(def);
  };
  for (const sp of specs) {
    const owner = providerOf(sp);
    for (const d of asArray(sp.dtos)) push(dtos, d.name, { owner, contract: sp.contract_name, kind: d.kind, fields: asArray(d.fields).map(fieldKey).sort() });
    for (const e of asArray(sp.enums)) push(enums, e.name, { owner, contract: sp.contract_name, values: asArray(e.values).map(String).sort() });
  }
  const compare = (kind, name, defs, same, describe) => {
    const base = defs[0];
    for (const d of defs.slice(1)) {
      if (same(base, d)) continue;
      const msg = describe(base, d);
      if (d.owner === base.owner) errors.push(`${kind} ${name} (servicio ${d.owner}): ${msg}`);
      else warnings.push(`${kind} ${name}: mismo nombre y forma distinta en servicios distintos (${base.owner} y ${d.owner}); considera nombres distintos.`);
    }
  };
  for (const [name, defs] of dtos) {
    // Se compara cada definicion contra la primera del mismo servicio dueño (y, para avisar, contra la primera global).
    const porDueno = new Map();
    for (const d of defs) push(porDueno, d.owner, d);
    for (const grupo of porDueno.values()) {
      compare("DTO", name, grupo, (a, b) => a.kind === b.kind && sameSet(a.fields, b.fields), (a, b) => {
        const falta = a.fields.filter((f) => !b.fields.includes(f));
        const sobra = b.fields.filter((f) => !a.fields.includes(f));
        return `distinto entre ${a.contract} y ${b.contract}` +
          `${a.kind !== b.kind ? `; naturaleza ${a.kind} frente a ${b.kind}` : ""}` +
          `${falta.length ? `; falta en el segundo: ${falta.join(", ")}` : ""}` +
          `${sobra.length ? `; sobra en el segundo: ${sobra.join(", ")}` : ""}.`;
      });
    }
    const owners = [...porDueno.keys()];
    if (owners.length > 1) {
      const a = porDueno.get(owners[0])[0];
      for (const o of owners.slice(1)) {
        const b = porDueno.get(o)[0];
        if (a.kind !== b.kind || !sameSet(a.fields, b.fields)) warnings.push(`DTO ${name}: mismo nombre y forma distinta en servicios distintos (${a.owner} y ${b.owner}); considera nombres distintos.`);
      }
    }
  }
  for (const [name, defs] of enums) {
    const porDueno = new Map();
    for (const d of defs) push(porDueno, d.owner, d);
    for (const grupo of porDueno.values()) {
      compare("Enum", name, grupo, (a, b) => sameSet(a.values, b.values), (a, b) => `valores distintos entre ${a.contract} y ${b.contract}.`);
    }
  }
  return { errors, warnings };
}

/** Un mismo metodo (nombre) de un mismo servicio proveedor debe tener la misma firma en todos sus contratos. */
export function checkMethodSignatures(specs) {
  const errors = [];
  const seen = new Map();
  const sig = (m) => `${asArray(m.parameters).map((p) => `${p.name}: ${p.type}`).join(", ")}) -> ${m.return_type ?? "?"}`;
  for (const sp of asArray(specs)) {
    for (const iface of asArray(sp.interfaces).filter((i) => i.role === "provider")) {
      for (const m of asArray(iface.methods)) {
        const key = `${iface.service_name}|${m.name}`;
        const cur = { contract: sp.contract_name, signature: sig(m) };
        if (!seen.has(key)) { seen.set(key, cur); continue; }
        const base = seen.get(key);
        if (base.signature !== cur.signature) {
          errors.push(`Metodo ${m.name} (servicio ${iface.service_name}): firma distinta entre ${base.contract} (${base.signature}) y ${cur.contract} (${cur.signature}). Unifica la firma o dale otro nombre a uno de los dos.`);
        }
      }
    }
  }
  return errors;
}

/** Cobertura de un contrato: casos de uso y requisitos de la interfaz Proveedora frente a sus metodos. */
export function checkCoverage(contract, spec) {
  const errors = [];
  const name = contract.contract_name;
  if (!spec) {
    errors.push(`Contrato ${name}: no tiene especificacion.`);
    return errors;
  }
  const provider = contract.provider_interface || {};
  const ucs = new Set(asArray(provider.use_case_ids));
  const reqs = new Set(asArray(provider.requirements));
  const methods = asArray(spec.interfaces).filter((i) => i.role === "provider").flatMap((i) => asArray(i.methods));
  const requiredData = new Set(asArray(contract.data_dependency_ids));
  const coveredData = new Set(methods.flatMap(m => asArray(m.traceability?.data_dependency_ids)));
  for (const id of requiredData) if (!coveredData.has(id)) errors.push(`Contrato ${name}: dependencia ${id} sin consulta.`);
  for (const id of coveredData) if (!requiredData.has(id)) errors.push(`Contrato ${name}: dependencia ${id} ajena al contrato.`);
  for (const m of methods) if (asArray(m.traceability?.data_dependency_ids).length && m.traceability?.use_case_id != null) errors.push(`Contrato ${name}: consulta no debe ejecutar un caso de uso.`);
  const tracedUc = new Set(methods.map((m) => m.traceability?.use_case_id).filter(Boolean));
  const tracedReq = new Set(methods.flatMap((m) => asArray(m.traceability?.requirements)));
  for (const uc of ucs) if (!tracedUc.has(uc)) errors.push(`Contrato ${name}: el caso ${uc} de la interfaz Proveedora no tiene metodo.`);
  for (const uc of tracedUc) if (!ucs.has(uc)) errors.push(`Contrato ${name}: un metodo traza a ${uc}, que no es de la interfaz Proveedora.`);
  for (const r of reqs) if (!tracedReq.has(r)) errors.push(`Contrato ${name}: el requisito ${r} no esta en la trazabilidad de ningun metodo.`);
  return errors;
}

/**
 * Cobertura global: requisitos que no traza ningun metodo de contrato ni ninguna operacion o puerto del catalogo por
 * servicio. Los casos internos, temporales o de entrada externa no tienen contrato pero si operacion en el catalogo
 * (B3). Solo informa (aviso + metrica); `solo_catalogo` lista los que estan en el catalogo y en ningun contrato.
 */
export function checkReqTrace(reqs, specs, catalogs = []) {
  const all = asArray(reqs).map((e) => e.id).filter(Boolean);
  const inContracts = new Set(
    asArray(specs).flatMap((sp) => asArray(sp.interfaces).flatMap((i) => asArray(i.methods).flatMap((m) => asArray(m.traceability?.requirements)))),
  );
  const inCatalog = new Set(
    asArray(catalogs).flatMap((c) => [
      ...asArray(c.operations).flatMap((op) => asArray(op.requirements)),
      ...asArray(c.external_ports).flatMap((p) => asArray(p.methods).flatMap((m) => asArray(m.requirements))),
    ]),
  );
  const sinTraza = all.filter((id) => !inContracts.has(id) && !inCatalog.has(id));
  const soloCatalogo = all.filter((id) => !inContracts.has(id) && inCatalog.has(id));
  const warnings = sinTraza.length
    ? [`${sinTraza.length} de ${all.length} requisitos sin traza en ningun contrato ni en el catalogo por servicio: ${sinTraza.join(", ")}. Revisar a mano si es defecto del pipeline, aislamiento legitimo o ruido (no es error).`]
    : [];
  const trazados = all.length - sinTraza.length;
  return { warnings, metric: { total: all.length, trazados, cobertura: all.length ? Number((trazados / all.length).toFixed(4)) : null, sin_traza: sinTraza, solo_catalogo: soloCatalogo } };
}

export function validate({ contracts, specs, reqs, phase4, phase3, catalogs, ...boundary }) {
  const specByContract = new Map(asArray(specs).map((s) => [s.service_contract_id, s]));
  const shared = checkSharedTypes(asArray(specs));
  const errors = [...shared.errors, ...checkMethodSignatures(specs)];
  // B6: ids de texto UUID. `UUID().toString()` de mongosh devuelve bytes y corrompe el id (corrida de prueba 2026-11-23).
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const badId = (v) => !UUID_RE.test(String(v ?? ""));
  for (const c of asArray(contracts)) if (badId(c.id)) errors.push(`Contrato ${c.contract_name}: id no es un UUID de texto; generarlo con crypto.randomUUID() (nunca UUID().toString()).`);
  for (const s of asArray(specs)) if (badId(s.service_contract_id)) errors.push(`Especificacion ${s.contract_name}: service_contract_id no es un UUID de texto.`);
  for (const c of asArray(contracts)) errors.push(...checkCoverage(c, specByContract.get(c.id)));
  if (phase4 !== undefined) {
    if (!Array.isArray(phase4?.phase4_data_dependencies)) errors.push("falta phase4_data_dependencies: regenerar Fase 4");
    // Las que se entregan en la invocacion (`delivery: "invocation"`) no tienen contrato de consulta.
    const deps = asArray(phase4?.phase4_data_dependencies).filter(d => d.scope === "cross" && d.delivery !== "invocation");
    const groupNames = new Map(asArray(phase3?.phase3_grouping).map(g => [g.group_id,g.service_name]));
    for (const d of deps) {
      const matching = asArray(contracts).filter(c => asArray(c.data_dependency_ids).includes(d.dependency_id));
      if (matching.length !== 1) errors.push(`${d.dependency_id}: requiere exactamente un contrato.`);
    }
    for (const c of asArray(contracts)) {
      for (const id of asArray(c.data_dependency_ids)) {
        const d = deps.find(d => d.dependency_id === id);
        if (!d || c.provider_interface?.service_name !== groupNames.get(d.owner_group) || c.consumer_interface?.service_name !== groupNames.get(d.consumer_group)) errors.push(`${id}: contrato no corresponde al consumidor/dueño.`);
        const sp = specByContract.get(c.id);
        for (const iface of asArray(sp?.interfaces)) if (asArray(iface.methods).some(m => asArray(m.traceability?.data_dependency_ids).includes(id)) && (iface.role !== 'provider' || iface.service_name !== groupNames.get(d?.owner_group))) errors.push(`${id}: consulta especificada fuera del dueño.`);
        if (d?.evidence?.req_id && !asArray(sp?.interfaces).filter(i=>i.role==='provider').flatMap(i=>asArray(i.methods)).some(m=>asArray(m.traceability?.data_dependency_ids).includes(id) && asArray(m.traceability?.requirements).includes(d.evidence.req_id))) errors.push(`${id}: consulta pierde requisito de evidencia.`);
      }
    }
  }
  if (catalogs !== undefined) errors.push(...validateServiceSpecifications({ ...boundary, phase3, catalogs, contracts, contractSpecs: specs }).errors);
  const report = { ok: errors.length === 0, contracts: asArray(contracts).length, errors, warnings: shared.warnings };
  if (reqs !== undefined) {
    const t = checkReqTrace(reqs, specs, catalogs);
    report.warnings = [...report.warnings, ...t.warnings];
    report.reqs = t.metric;
  }
  return report;
}

function runMongo(expr) {
  const out = execFileSync(
    "docker",
    ["exec", "-i", MONGO.container, "mongosh", "-u", MONGO.user, "-p", MONGO.pass, "--authenticationDatabase", MONGO.authDb, MONGO.db, "--quiet", "--eval", `print(EJSON.stringify(${expr}))`],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(out.trim().split("\n").pop());
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? null : process.argv[i + 1] ?? true;
}

function main() {
  const input = arg("--input");
  let data;
  if (input && input !== true) {
    data = JSON.parse(readFileSync(input, "utf8"));
  } else {
    const project = arg("--project");
    if (!project || project === true) {
      console.error("Uso: --project <PROJECT_ID>  |  --input fixture.json");
      process.exit(2);
    }
    const pid = JSON.stringify(project);
    data = {
      ...loadBoundaryInput(project),
      catalogs: runMongo(`db.service_specifications.find({project_id:${pid},module:"architecture"}).toArray()`),
      architecture: runMongo(`db.service_architecture.findOne({project_id:${pid},module:"architecture"})`),
      phase3: runMongo(`db.components_derivation.findOne({ project_id: ${pid}, module: "architecture", phase: 3 })`),
      phase4: runMongo(`db.components_derivation.findOne({ project_id: ${pid}, module: "architecture", phase: 4 })`),
      contracts: runMongo(`db.getCollection("service_contracts").find({ project_id: ${pid}, module: "architecture" }, { _id: 0, diagram: 0 }).toArray()`),
      reqs: runMongo(`db.getCollection("consolidations").aggregate([{ $match: { project_id: ${pid} } }, { $unwind: "$requisitos" }, { $match: { "requisitos.clasificacion": "funcional", "requisitos.estado_consolidacion": { $ne: "descartado" } } }, { $project: { _id: 0, id: "$requisitos.id" } }]).toArray()`),
      specs: runMongo(`db.getCollection("service_contract_specifications").find({ project_id: ${pid}, module: "architecture" }, { _id: 0, diagram: 0 }).toArray()`),
    };
  }
  const report = validate(data);
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
