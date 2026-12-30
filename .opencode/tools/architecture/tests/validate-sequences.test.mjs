// Pruebas de validate-sequences.mjs. Ejecutar: node --test .opencode/tools/architecture/tests/validate-sequences.test.mjs
// Dominio ficticio de biblioteca: no es el caso de estudio.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateSequences } from "../validate-sequences.mjs";
import { flattenSteps, messagesOf } from "../sequence-steps.mjs";

const lifelines = (...names) => names.map((n) => ({ alias: n, name: n }));
const msg = (from, to, kind, label) => ({ type: "message", from, to, kind, label });
const seq = (id, participants, steps) => ({ use_case_id: id, title: "Caso", service_name: "CatalogoService", contracts: [{ contract_name: "GatewayToCatalogoService", role: "provider" }], participants, steps });

function valida() {
  return seq("UC-001", lifelines("Gateway", "Catalogo", "Prestamos"), [
    msg("Gateway", "Catalogo", "sync", "buscar(id: String): LibroDto"),
    { type: "note", over: ["Catalogo"], text: "El sistema busca el libro" },
    { type: "fragment", operator: "alt", operands: [
      { guard: "cuando el libro esté prestado", steps: [msg("Catalogo", "Prestamos", "sync", "consultarPrestamo(id: String): PrestamoDto"), msg("Prestamos", "Catalogo", "reply", "PrestamoDto")] },
      { guard: "en otro caso", steps: [{ type: "note", over: ["Catalogo"], text: "Sin préstamo" }] },
    ] },
    msg("Catalogo", "Gateway", "reply", "LibroDto"),
  ]);
}

test("una secuencia bien formada, con fragmento anidado, es válida", () => {
  const r = validateSequences({ sequences: [valida()] });
  assert.deepEqual(r.errors, []);
  assert.equal(r.blocks, 1);
});

test("flattenSteps entra en los operandos y messagesOf devuelve solo mensajes", () => {
  const s = valida();
  assert.equal(flattenSteps(s.steps).length, 6);
  assert.deepEqual(messagesOf(s).map((m) => m.kind), ["sync", "sync", "reply", "reply"]);
});

test("un proveedor que responde a dos participantes en la misma secuencia: error", () => {
  const s = seq("UC-001", lifelines("Gateway", "Catalogo", "Prestamos"), [
    msg("Gateway", "Catalogo", "sync", "buscar(id: String)"),
    msg("Prestamos", "Catalogo", "sync", "buscar(id: String)"),
    msg("Catalogo", "Gateway", "reply", "LibroDto"),
    msg("Catalogo", "Prestamos", "reply", "LibroPrestamoDto"),
  ]);
  const r = validateSequences([s]);
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /UC-001: Catalogo responde a Gateway y Prestamos/);
});

test("errores de estructura: alias no declarado, kind, operador, guarda, tipo, repetida y sin pasos", () => {
  const casos = [
    [(s) => (s.steps[0].to = "Fantasma"), /"Fantasma" no declarada/],
    [(s) => (s.steps[0].kind = "call"), /kind "call" inválido/],
    [(s) => (s.steps[2].operator = "if"), /operator "if" inválido/],
    [(s) => (s.steps[2].operands[0].guard = ""), /operando 1 de alt sin guard/],
    [(s) => (s.steps[1] = { type: "texto" }), /type "texto" inválido/],
    [(s) => (s.steps[2].operands[1].steps = []), /> alt 2: sin pasos/],
    [(s) => (s.participants.push({ alias: "Gateway", name: "Otro" })), /alias "Gateway" repetido/],
    [(s) => (s.contracts = null), /contracts debe ser un arreglo/],
  ];
  for (const [mutate, re] of casos) {
    const s = valida();
    mutate(s);
    const r = validateSequences([s]);
    assert.equal(r.ok, false);
    assert.match(r.errors.join("\n"), re);
  }
  const dup = validateSequences([valida(), valida()]);
  assert.match(dup.errors.join("\n"), /UC-001: más de una secuencia/);
  assert.match(validateSequences({}).errors[0], /No hay secuencias/);
});

test("CLI con --input", () => {
  const dir = mkdtempSync(join(tmpdir(), "seq-"));
  const file = join(dir, "fx.json");
  writeFileSync(file, JSON.stringify({ sequences: [valida()] }));
  const script = new URL("../validate-sequences.mjs", import.meta.url).pathname;
  const r = spawnSync(process.execPath, [script, "--input", file], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
