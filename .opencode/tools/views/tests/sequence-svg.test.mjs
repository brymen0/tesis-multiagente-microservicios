// Pruebas de sequence-svg.mjs (diagramas de secuencia en SVG desde JSON) sin MongoDB.
// Ejecutar: node --test .opencode/tools/views/tests/sequence-svg.test.mjs
//
// Dominio genérico de pedidos.

import { test } from "node:test";
import assert from "node:assert/strict";
import { layoutSequence, sequenceViews, toDrawing } from "../sequence-svg.mjs";

const msg = (from, to, kind, label) => ({ type: "message", from, to, kind, label });

function pedido() {
  return {
    use_case_id: "UC-010",
    title: "Registrar pedido",
    service_name: "PedidosService",
    contracts: [{ contract_name: "GatewayToPedidosService", role: "provider" }],
    participants: [{ alias: "GW", name: "Gateway" }, { alias: "PED", name: "PedidosProvider" }, { alias: "E_INV", name: "Inventario Externo" }],
    steps: [
      msg("GW", "PED", "sync", "registrarPedido(request: PedidoRequestDto): PedidoDto"),
      { type: "note", over: ["PED"], text: "El sistema valida el pedido" },
      msg("PED", "E_INV", "async", "reservarStock(pedidoId: String): void"),
      msg("PED", "PED", "sync", "calcularTotal(): Decimal"),
      { type: "fragment", operator: "alt", operands: [
        { guard: "cuando haya stock", steps: [{ type: "note", over: ["PED"], text: "El sistema confirma el pedido" }] },
        { guard: "cuando no haya stock", steps: [{ type: "note", over: ["PED"], text: "El sistema rechaza el pedido e informa el motivo" }] },
      ] },
      msg("PED", "GW", "reply", "PedidoDto"),
      { type: "desconocido" },
    ],
  };
}

test("toDrawing: título sin lista de contratos, barras deducidas, fragmento aplanado y pasos desconocidos", () => {
  const d = toDrawing(pedido());
  assert.equal(d.title, "UC-010 — Registrar pedido");
  assert.deepEqual(d.participants.map((p) => p.alias), ["GW", "PED", "E_INV"]);
  const types = d.items.map((i) => i.type);
  assert.deepEqual(types.slice(0, 2), ["message", "activate"], "el síncrono abre la barra del receptor");
  assert.ok(!d.items.some((i) => i.type === "activate" && i.who === "E_INV"), "el asíncrono no abre barra");
  assert.deepEqual(types.filter((t) => ["fragment", "else", "end"].includes(t)), ["fragment", "else", "end"]);
  assert.equal(d.items.find((i) => i.type === "else").guard, "cuando no haya stock");
  assert.equal(types[types.length - 1], "deactivate", "la respuesta cierra la barra");
  assert.equal(d.unparsed.length, 1);
  assert.ok(!d.items.some((i) => i.type === "note"), "sin notas por defecto");
  assert.equal(d.omittedNotes, 3);
  assert.equal(toDrawing(pedido(), { notes: true }).items.filter((i) => i.type === "note").length, 3);
});

test("layoutSequence dibuja marco sd, punta rellena en síncronos, discontinua en respuestas, barra y fragmento", () => {
  const { svg, metrics } = layoutSequence(toDrawing(pedido()));
  assert.match(svg, /^<\?xml/);
  assert.match(svg, />sd UC-010</);
  assert.match(svg, /class="edge" [^>]*marker-end="url\(#arrow\)"/, "síncrono con punta rellena");
  assert.match(svg, /class="edge dashed" [^>]*marker-end="url\(#open\)"/, "respuesta discontinua con punta abierta");
  assert.match(svg, /class="activation"/);
  assert.match(svg, />alt</);
  assert.match(svg, /\[cuando no haya stock\]/);
  assert.equal(metrics.nodes, 3);
  assert.equal(metrics.edges, 4);
  assert.equal(metrics.fragments, 1);
  assert.equal(metrics.unparsed, 1);
  assert.equal((svg.match(/<svg/g) || []).length, 1);
});

test("sequenceViews: un archivo por secuencia nombrado por caso y título, con aviso de pasos sin dibujar", () => {
  const otra = { use_case_id: "UC-011", title: "Consultar pedido", service_name: "PedidosService", contracts: [], participants: [{ alias: "GW", name: "Gateway" }, { alias: "PED", name: "PedidosProvider" }], steps: [msg("GW", "PED", "sync", "consultar(): PedidoDto"), msg("PED", "GW", "reply", "PedidoDto")] };
  const views = sequenceViews([pedido(), otra]);
  assert.deepEqual(views.map((v) => v.file), ["arquitectura/secuencias/uc-010-registrar-pedido.svg", "arquitectura/secuencias/uc-011-consultar-pedido.svg"]);
  assert.match(views[0].warnings[0], /1 pasos sin dibujar/);
  assert.deepEqual(views[1].warnings, []);
  assert.deepEqual(sequenceViews(undefined), []);
});

test("las firmas largas se parten después del paréntesis", () => {
  const seq = { use_case_id: "UC-1", title: "X", participants: [{ alias: "A", name: "A" }, { alias: "B", name: "B" }], steps: [msg("A", "B", "sync", "consultarIncidenciasPendientesPorUsuarioYPeriodo(usuarioId: String, desde: Fecha)")] };
  const { svg } = layoutSequence(toDrawing(seq));
  assert.match(svg, />consultarIncidenciasPendientesPorUsuarioYPeriodo\(</);
  assert.match(svg, />usuarioId: String, desde: Fecha\)</);
});
