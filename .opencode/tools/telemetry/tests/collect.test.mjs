// Pruebas de collect.mjs con exportaciones sinteticas (sin opencode ni MongoDB).
// Ejecutar: node --test .opencode/tools/telemetry/tests/collect.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unionDuration, humanWait, aggregateSessions, rollupByAgent, workflowDoneByAgent, windowFromWorkflows, childSessionIds, judgeModelNotes } from "../collect.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "..", "collect.mjs");

const msg = (agent, modelID, created, completed, t, cost = 0.01, sessionID = "s1") => ({
  info: { role: "assistant", agent, modelID, providerID: "p", sessionID, cost, time: { created, completed }, tokens: { input: t, output: t / 2, reasoning: 0, cache: { read: 5, write: 1 } } },
});

test("unionDuration: no cuenta dos veces lo que se solapa", () => {
  assert.equal(unionDuration([[0, 10], [5, 20], [30, 40]]), 30);
  assert.equal(unionDuration([]), 0);
});

test("humanWait: cierra PENDING con RESOLVED y solapa preguntas simultaneas", () => {
  const key = { kind: "question", key: "Q1" };
  const key2 = { kind: "question", key: "Q2" };
  const d = [
    { module: "m", phase: 1, subject_ref: key, resolution: "PENDING", date: 0 },
    { module: "m", phase: 1, subject_ref: key2, resolution: "PENDING", date: 0 },
    { module: "m", phase: 1, subject_ref: key, resolution: "ACCEPTED", date: 1000 },
    { module: "m", phase: 1, subject_ref: key2, resolution: "ACCEPTED", date: 1000 },
    { module: "m", phase: 2, subject_ref: key, resolution: "PENDING", date: 5000 },
  ];
  const w = humanWait(d);
  assert.equal(w.decisions, 3);
  assert.equal(w.closed, 2);
  assert.equal(w.wall_ms, 1000);
});

test("aggregateSessions: agrupa por agente y modelo, suma tokens y respeta la ventana", () => {
  const ex = [{ info: { id: "s1" }, messages: [msg("a", "m1", 100, 200, 10), msg("a", "m1", 300, 450, 20), msg("a", "m1", 9000, 9100, 99), { info: { role: "user" } }, msg("b", "m2", 100, 150, 4, 0.5, "s2")] }];
  const rows = aggregateSessions(ex, { since: 0, until: 1000 });
  assert.equal(rows.length, 2);
  const a = rows.find((r) => r.agent === "a");
  assert.equal(a.messages, 2);
  assert.equal(a.tokens.input, 30);
  assert.equal(a.tokens.output, 15);
  assert.equal(a.busy_ms, 250);
  assert.equal(rows.find((r) => r.agent === "b").cost, 0.5);
});

test("rollupByAgent: estima reintentos como sesiones por encima de las tareas cerradas", () => {
  const rows = [
    { agent: "a", model: "p/m1", sessions: 3, messages: 5, tokens: { input: 1, output: 1, reasoning: 0, cache_read: 0, cache_write: 0, total: 2 }, cost: 0.1, busy_ms: 10 },
    { agent: "a", model: "p/m2", sessions: 1, messages: 1, tokens: { input: 1, output: 1, reasoning: 0, cache_read: 0, cache_write: 0, total: 2 }, cost: 0.1, busy_ms: 5 },
  ];
  const done = workflowDoneByAgent([{ agent: "a", state: "DONE" }, { agent: "a", state: "DONE" }, { agent: "a", state: "STARTED" }]);
  const [a] = rollupByAgent(rows, done, { a: "abc" });
  assert.equal(a.sessions, 4);
  assert.deepEqual(a.models, ["p/m1", "p/m2"]);
  assert.equal(a.workflow_done, 2);
  assert.equal(a.retries_estimate, 2);
  assert.equal(a.prompt_sha256, "abc");
});

test("windowFromWorkflows: aplica margen", () => {
  const w = windowFromWorkflows([{ date: 60000 }, { date: 120000 }], 1);
  assert.equal(w.since, 0);
  assert.equal(w.until, 180000);
});

test("CLI con --input: produce el documento sin opencode ni MongoDB", () => {
  const dir = mkdtempSync(join(tmpdir(), "telemetry-"));
  const file = join(dir, "fixture.json");
  writeFileSync(file, JSON.stringify({ sessions: [{ info: { id: "s1" }, messages: [msg("a", "m1", 100, 200, 10)] }], workflows: [{ agent: "a", state: "DONE", date: 150 }], decisions: [] }));
  const out = execFileSync("node", [script, "--input", file, "--directory", dir, "--margin-min", "1"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const doc = JSON.parse(out);
  assert.equal(doc.agents.length, 1);
  assert.equal(doc.totals.sessions, 1);
  assert.equal(doc.agents[0].workflow_done, 1);
});

// Corrida piloto 2026-10-25: solo se veia la sesion raiz; los subagentes (llamados con `task`) abren sesiones hijas.
test("sesiones hijas: ids de las llamadas a subagentes, sin repetir y sin otras herramientas", () => {
  const ex = {
    messages: [
      { parts: [{ type: "tool", tool: "bash", state: { metadata: { sessionId: "no" } } }, { type: "tool", tool: "task", state: { metadata: { sessionId: "ses_hija1" } } }] },
      { parts: [{ type: "tool", tool: "task", state: { metadata: { sessionId: "ses_hija2" } } }, { type: "tool", tool: "task", state: { metadata: { sessionId: "ses_hija1" } } }, { type: "text" }] },
      { parts: [{ type: "tool", tool: "task", state: { status: "error" } }] },
    ],
  };
  assert.deepEqual(childSessionIds(ex), ["ses_hija1", "ses_hija2"]);
  assert.deepEqual(childSessionIds(null), []);
});

test("judgeModelNotes: avisa si los jueces declarados no corrieron con esos modelos", () => {
  const agents = [{ agent: "r-validador", models: ["commandcode/deepseek/deepseek-v4.1-flash"] }];
  const n = judgeModelNotes(agents, ["commandcode/gpt-6-luna", "commandcode/moonshotai/Kimi-K3"]);
  assert.equal(n.length, 1);
  assert.match(n[0], /mal etiquetados/);
  assert.deepEqual(judgeModelNotes([{ agent: "r-validador", models: ["a", "b", "c"] }], ["a", "b", "c"]), []);
  assert.deepEqual(judgeModelNotes([], ["a"]), []);
  assert.deepEqual(judgeModelNotes(agents, []), []);
});
