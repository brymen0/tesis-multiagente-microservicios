// Pruebas de validate-producers.mjs (REQ-23). Ejecutar: node --test .opencode/tools/requirements/tests/validate-producers.test.mjs
// Dominio ficticio de biblioteca: no es el caso de estudio.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateProducers } from "../validate-producers.mjs";

const base = () => ({
  useCaseModel: {
    actors: [{ nombre: "Socio" }],
    use_cases: [
      { id_uc: "UC-001", nombre: "Registrar libro", descripcion: "Da de alta un libro en el catalogo." },
      { id_uc: "UC-002", nombre: "Prestar libro", descripcion: "Entrega un libro a un socio." },
    ],
  },
  specs: [
    { id_uc: "UC-001", main_flow: [{ step: 1, description: "Captura los datos del libro." }], postconditions: { success: ["El libro queda registrado."] } },
    { id_uc: "UC-002", main_flow: [{ step: 1, description: "Elige el libro y la estanteria." }], postconditions: { success: ["El prestamo queda registrado."] } },
  ],
  domainModel: { clases: [{ nombre: "Libro" }, { nombre: "Socio" }, { nombre: "Estanteria" }] },
});

test("una clase que ningun caso menciona se reporta como pregunta, sin error", () => {
  const r = validateProducers(base());
  assert.equal(r.ok, true);
  assert.deepEqual(r.unproduced.map((u) => u.clase), ["Estanteria"]);
  assert.deepEqual(r.unproduced[0].usada_en, ["UC-002"]);
});

test("los actores no se evaluan y el plural cuenta como mencion", () => {
  const m = base();
  m.useCaseModel.use_cases[0].nombre = "Registrar libros y estanterias";
  const r = validateProducers(m);
  assert.equal(r.unproduced.length, 0);
  assert.equal(r.classes_checked, 2);
});
