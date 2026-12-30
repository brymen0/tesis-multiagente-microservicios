// Pruebas de validate-areas.mjs sobre modelos locales (sin MongoDB).
// Ejecutar: node --test .opencode/tools/requirements/tests/validate-areas.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validate } from "../validate-areas.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "..", "validate-areas.mjs");

// n casos de uso repartidos en las areas con los tamanos indicados.
function modelo(tamanos, nombres = null) {
  const areas = tamanos.map((_, i) => ({ nombre: nombres?.[i] ?? `Area ${i + 1}`, descripcion: "d" }));
  const use_cases = [];
  let k = 1;
  tamanos.forEach((t, i) => {
    for (let j = 0; j < t; j++) use_cases.push({ id_uc: `UC-${String(k++).padStart(3, "0")}`, area: areas[i].nombre });
  });
  return { use_cases, areas };
}

test("un reparto con areas de tamanos usuales es valido y sin avisos", () => {
  const r = validate(modelo([7, 8, 6, 9, 7, 8, 6, 7])); // 58 casos, 8 areas (pauta: 7 a 10)
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.summary.areas, 8);
});

test("un caso de uso sin area es un error", () => {
  const m = modelo([7, 7]);
  delete m.use_cases[0].area;
  const r = validate(m);
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /UC-001: caso de uso sin area/);
});

test("un area que no esta en la lista es un error", () => {
  const m = modelo([7, 7]);
  m.use_cases[3].area = "Inventada";
  const r = validate(m);
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /"Inventada" no esta en la lista/);
});

test("un area con un solo caso de uso es un error", () => {
  const r = validate(modelo([7, 1, 7]));
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /un solo caso de uso/);
});

test("un area de la lista sin casos es un error", () => {
  const r = validate(modelo([7, 0, 7]));
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /no tiene casos de uso/);
});

test("nombres repetidos (sin mayusculas ni acentos) son un error", () => {
  const r = validate(modelo([7, 7], ["Facturación", "facturacion"]));
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /Area repetida/);
});

test("el numero de areas no genera aviso: no hay pauta fija de tamano", () => {
  const r = validate(modelo([3, 3, 3, 3, 3, 3, 3, 3, 3, 3])); // 30 casos, 10 areas
  assert.equal(r.ok, true);
  assert.doesNotMatch(r.warnings.join("\n"), /pauta|areas para/);
});

test("un area muy grande es un aviso", () => {
  const r = validate(modelo([13, 8]));
  assert.equal(r.ok, true);
  assert.match(r.warnings.join("\n"), /13 casos de uso/);
});

test("por CLI con --input: ok sale con 0 y un error sale con 1", () => {
  const dir = mkdtempSync(join(tmpdir(), "areas-"));
  const bueno = join(dir, "bueno.json");
  const malo = join(dir, "malo.json");
  writeFileSync(bueno, JSON.stringify(modelo([7, 8, 7])));
  const sinArea = modelo([7, 7]);
  delete sinArea.use_cases[0].area;
  writeFileSync(malo, JSON.stringify(sinArea));

  const ok = JSON.parse(execFileSync("node", [script, "--input", bueno], { encoding: "utf8" }));
  assert.equal(ok.ok, true);
  const mal = spawnSync("node", [script, "--input", malo], { encoding: "utf8" });
  assert.equal(mal.status, 1);
  assert.equal(JSON.parse(mal.stdout).ok, false);
});
