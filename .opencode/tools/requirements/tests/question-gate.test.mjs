// Pruebas de question-gate.mjs (funciones puras, sin MongoDB).
// Ejecutar: node --test .opencode/tools/requirements/tests/question-gate.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildClosures, buildOpenings, openItems, summarize } from "../question-gate.mjs";

const P = "proj-1";
const items = [
  { kind: "question", key: "Q-001", fuente_id: "chat", source_agent: "r-elicitador", question: "¿A?", justification: "j", proposed_default: "15 dias" },
  { kind: "question", key: "Q-001", fuente_id: "memorando", source_agent: "r-elicitador", question: "¿B?", proposed_default: "no" },
  { kind: "conflict", key: "C-001", fuente_id: null, source_agent: "r-analista", question: "¿C?", proposed_default: null },
];
const abiertas = () => buildOpenings(P, "1", items, [], "2026-11-14T10:00:00.000Z");

test("apertura: un evento PENDING por item, con subject_ref segun el kind", () => {
  const ev = abiertas();
  assert.equal(ev.length, 3);
  assert.ok(ev.every((e) => e.resolution === "PENDING" && e.iteration === 1 && e.decision === null && e.module === "requirements"));
  assert.equal(ev[0].subject_ref.kind, "requirement");
  assert.equal(ev[2].subject_ref.kind, "conflict");
  assert.equal(new Set(ev.map((e) => e.id)).size, 3);
});

test("apertura: rechaza kind invalido, campos faltantes, repetidos y ya abiertos", () => {
  assert.throws(() => buildOpenings(P, "1", [{ ...items[0], kind: "x" }]), /kind invalido/);
  assert.throws(() => buildOpenings(P, "1", [{ ...items[0], question: "" }]), /falta "question"/);
  assert.throws(() => buildOpenings(P, "1", [items[0], items[0]]), /repetido/);
  assert.throws(() => buildOpenings(P, "1", [items[0]], abiertas()), /ya tiene una apertura pendiente/);
  assert.throws(() => buildOpenings(P, "1", []), /no vacia/);
});

test("misma key en fuentes distintas no se confunde", () => {
  const open = openItems(abiertas(), "1");
  const c = buildClosures(P, "1", open, [{ key: "Q-001", fuente_id: "chat", answer: "7 dias" }], { rest: "default" });
  const chat = c.find((e) => e.subject_ref.fuente_id === "chat");
  const memo = c.find((e) => e.subject_ref.fuente_id === "memorando");
  assert.deepEqual(chat.decision, { answer: "7 dias", via: "user_answer" });
  assert.deepEqual(memo.decision, { answer: "no", via: "accepted_default" });
});

test("cierre: sin --rest falla y lista lo que falta", () => {
  const open = openItems(abiertas(), "1");
  assert.throws(() => buildClosures(P, "1", open, [{ key: "Q-001", fuente_id: "chat", answer: "x" }]), /faltan respuestas para: Q-001 \(memorando\), C-001/);
});

test("cierre: --rest no_response deja NO_RESUELTO y no inventa respuesta", () => {
  const open = openItems(abiertas(), "1");
  const c = buildClosures(P, "1", open, [], { rest: "no_response" });
  assert.ok(c.every((e) => e.resolution === "NO_RESUELTO" && e.decision.answer === null && e.iteration === 2));
});

test("cierre: respuesta aplazada queda NO_RESUELTO con via deferred", () => {
  const open = openItems(abiertas(), "1");
  const c = buildClosures(P, "1", open, [{ key: "C-001", answer: "pasa al conflicto", resolution: "NO_RESUELTO" }], { rest: "default" });
  const e = c.find((x) => x.subject_ref.key === "C-001");
  assert.equal(e.resolution, "NO_RESUELTO");
  assert.equal(e.decision.via, "deferred");
});

test("cierre: respuestas que no corresponden o repetidas fallan", () => {
  const open = openItems(abiertas(), "1");
  assert.throws(() => buildClosures(P, "1", open, [{ key: "Q-999", answer: "x" }], { rest: "default" }), /no corresponde a nada abierto/);
  const a = { key: "Q-001", fuente_id: "chat", answer: "x" };
  assert.throws(() => buildClosures(P, "1", open, [a, a], { rest: "default" }), /repetida/);
  assert.throws(() => buildClosures(P, "1", open, [{ key: "Q-001", fuente_id: "chat" }], { rest: "default" }), /no trae `answer`/);
  assert.throws(() => buildClosures(P, "1", [], [], { rest: "default" }), /no hay preguntas/);
});

test("estado: el ultimo evento manda; tras cerrar no queda nada abierto", () => {
  const ap = abiertas();
  const open = openItems(ap, "1");
  const cierre = buildClosures(P, "1", open, [], { rest: "default", now: "2026-11-14T11:00:00.000Z" });
  const todo = [...ap, ...cierre];
  assert.equal(openItems(todo, "1").length, 0);
  const s = summarize(todo, "1");
  assert.deepEqual([s.total, s.pendientes, s.resueltas], [3, 0, 3]);
  assert.equal(openItems(ap, "2").length, 0); // otra fase no se mezcla
});

test("arquitectura: modulo propio, subject_kind use_case, answer objeto, no se mezcla con requisitos", () => {
  const item = { kind: "question", subject_kind: "use_case", key: "PHASE3-PROPOSALS", fuente_id: null, source_agent: "d-component-grouping", question: "¿Que reparto?", proposed_default: { strategy: "areas" } };
  const ap = buildOpenings(P, "3", [item], [], "2026-11-14T10:00:00.000Z", "architecture");
  assert.equal(ap[0].module, "architecture");
  assert.equal(ap[0].subject_ref.kind, "use_case");
  assert.equal(openItems(ap, "3").length, 0); // visto desde requisitos no aparece
  const open = openItems(ap, "3", "architecture");
  assert.equal(open.length, 1);
  const c = buildClosures(P, "3", open, [{ key: "PHASE3-PROPOSALS", answer: { strategy: "clustering", selected_k: 11, moves: {} } }], { module: "architecture" });
  assert.deepEqual(c[0].decision.answer, { strategy: "clustering", selected_k: 11, moves: {} });
  assert.equal(c[0].module, "architecture");
  assert.equal(c[0].subject_ref.kind, "use_case");
  assert.equal(openItems([...ap, ...c], "3", "architecture").length, 0);
  assert.throws(() => buildOpenings(P, "3", [{ ...item, subject_kind: "otro" }], [], undefined, "architecture"), /subject_kind invalido/);
});
