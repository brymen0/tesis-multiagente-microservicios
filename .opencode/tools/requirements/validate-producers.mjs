#!/usr/bin/env node
/**
 * requirements/validate-producers.mjs  (REQ-23)
 *
 * Deteccion DETERMINISTA de clases del modelo de dominio que ningun caso de uso produce: ninguna aparece en el
 * nombre, la descripcion ni las poscondiciones de exito de algun caso de uso. Solo mira clases que no son actores.
 * Es una PREGUNTA, no un error: una clase sin productor puede ser un dato de otra cosa (atributo) o un recurso
 * que falta gestionar; lo decide la persona. Por eso nunca devuelve codigo 1.
 *
 * LIMITE conocido: una clase mencionada en el nombre o la poscondicion de un caso que solo la CONSUME (ej. "reservar X")
 * cuenta como producida; el script no distingue "reservar X" de "crear X" sin interpretar el significado. Detecta
 * clases que ningun caso menciona; el resto de huecos queda como limitacion declarada (REQ-23).
 *
 * Una clase "usada" es la que aparece en algun paso de una especificacion; se informa para dar contexto.
 *
 * Uso:
 *   node .opencode/tools/requirements/validate-producers.mjs --project <ID>
 *   node .opencode/tools/requirements/validate-producers.mjs --input fixture.json   # sin MongoDB
 * Fixture: { use_case_model, specs, domain_model }. Salida JSON. No escribe.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { norm, stepsIndex } from "../architecture/validate-flow.mjs";

const MONGO = {
  container: process.env.DEPS_MONGO_CONTAINER || "tesis_mongodb",
  db: process.env.DEPS_MONGO_DB || "tesis",
};
const asArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

// Coincidencia por palabra completa, tolerando plural simple (equipo/equipos, reserva/reservas).
function mentions(text, name) {
  const clean = (x) => norm(x).replace(/[^a-z0-9ñ]+/g, " ").trim();
  const t = ` ${clean(text)} `;
  const n = clean(name);
  if (!n) return false;
  return t.includes(` ${n} `) || t.includes(` ${n}s `) || t.includes(` ${n}es `) || (n.endsWith("s") && t.includes(` ${n.slice(0, -1)} `));
}

export function validateProducers({ useCaseModel, specs, domainModel }) {
  const actors = new Set(asArray(useCaseModel?.actors).map((a) => norm(a.nombre ?? a.name ?? a)));
  const ucs = asArray(useCaseModel?.use_cases);
  const specById = new Map(asArray(specs).map((s) => [s.id_uc, s]));
  const unproduced = [];
  let checked = 0;
  for (const cls of asArray(domainModel?.clases)) {
    if (actors.has(norm(cls.nombre))) continue;
    checked += 1;
    let produced = false;
    const usedBy = [];
    for (const uc of ucs) {
      const spec = specById.get(uc.id_uc);
      const post = asArray(spec?.postconditions?.success).join(" ");
      if (mentions(`${uc.nombre} ${uc.descripcion ?? ""} ${post}`, cls.nombre)) produced = true;
      if (spec) {
        for (const desc of stepsIndex(spec).values()) {
          if (mentions(desc, cls.nombre)) { usedBy.push(uc.id_uc); break; }
        }
      }
    }
    if (!produced) unproduced.push({ clase: cls.nombre, usada_en: usedBy, pregunta: `Ningun caso de uso produce «${cls.nombre}». ¿Se gestiona en el sistema (falta un caso de uso) o es un dato de otra cosa o queda fuera de alcance?` });
  }
  return { ok: true, classes_checked: checked, unproduced };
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
  if (input) {
    const fx = JSON.parse(readFileSync(input, "utf8"));
    data = { useCaseModel: fx.use_case_model, specs: fx.specs, domainModel: fx.domain_model };
  } else {
    if (!project || !/^[0-9a-zA-Z_-]{1,64}$/.test(project)) { console.error("Uso: --project <PROJECT_ID> | --input fixture.json"); process.exit(2); }
    const pid = JSON.stringify(project);
    data = {
      useCaseModel: runMongo(`db.getCollection("use_case_model").findOne({ project_id: ${pid} }) || null`),
      specs: runMongo(`db.getCollection("use_case_specification").find({ project_id: ${pid} }).toArray()`) || [],
      domainModel: runMongo(`db.getCollection("domain_model").findOne({ project_id: ${pid} }) || null`),
    };
  }
  console.log(JSON.stringify(validateProducers(data), null, 2));
}
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
