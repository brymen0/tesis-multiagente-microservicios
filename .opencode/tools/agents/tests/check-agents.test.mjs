import test from "node:test";
import assert from "node:assert/strict";
import { revisarAgente, encabezadosNivel1 } from "../check-agents.mjs";

const BUENO = `---
description: x
mode: subagent
permission:
  bash:
    "*": deny
    "docker exec*": allow
temperature: 0.0
steps: 40
---

# Rol
a
# Contexto y entradas
b
# Proceso de X
c
\`\`\`
# comentario dentro de un bloque de codigo
\`\`\`
# Formato de salida
d
# Reglas Obligatorias
e
`;

test("un agente conforme no da errores ni avisos", () => {
  const r = revisarAgente("r-x", BUENO);
  assert.deepEqual(r.errores, []);
  assert.deepEqual(r.avisos, []);
});

test("ignora encabezados dentro de bloques de codigo", () => {
  assert.equal(encabezadosNivel1(BUENO.split("---\n")[2]).length, 5);
});

test("detecta skills, model ajeno, seccion faltante y seccion extra", () => {
  const malo = BUENO.replace("temperature: 0.0", "temperature: 0.0\nmodel: x/y\nskills:\n  - a").replace("# Formato de salida\nd\n", "# Extra\nd\n");
  const r = revisarAgente("r-x", malo);
  assert.ok(r.errores.some((e) => e.includes("skills")));
  assert.ok(r.errores.some((e) => e.includes("model")));
  assert.ok(r.errores.some((e) => e.includes("Formato de salida")));
});

test("avisa de bash abierto", () => {
  const abierto = BUENO.replace(/  bash:\n    "\*": deny\n    "docker exec\*": allow/, "  bash: allow");
  assert.ok(revisarAgente("r-x", abierto).avisos.length === 1);
});

test("exige el deny general primero en bash", () => {
  const mal = BUENO.replace('    "*": deny\n    "docker exec*": allow', '    "docker exec*": allow\n    "*": deny');
  assert.ok(revisarAgente("r-x", mal).errores.some((e) => e.includes("deny")));
});

test("exige el deny general primero tambien en read", () => {
  const ok = BUENO.replace("permission:\n", 'permission:\n  read:\n    "*": deny\n    "refs/**": allow\n');
  const mal = BUENO.replace("permission:\n", 'permission:\n  read:\n    "refs/**": allow\n    "*": deny\n');
  assert.deepEqual(revisarAgente("r-x", ok).errores, []);
  assert.ok(revisarAgente("r-x", mal).errores.some((e) => e.includes("read")));
});

test("exige steps y que sea un entero razonable", () => {
  const sin = BUENO.replace("steps: 40\n", "");
  assert.ok(revisarAgente("r-x", sin).errores.some((e) => e.includes("steps")));
  const malo = BUENO.replace("steps: 40", "steps: 2");
  assert.ok(revisarAgente("r-x", malo).errores.some((e) => e.includes("steps")));
});
