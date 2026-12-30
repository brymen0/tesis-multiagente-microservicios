/** Mediciones corregidas desde instantáneas y metadatos locales. No usa MongoDB ni ejecuta OpenCode. */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { humanWait, messageBounds } from '../recalculos.mjs';
const here = dirname(fileURLToPath(import.meta.url));
const read = name => JSON.parse(readFileSync(join(here, name), 'utf8'));
const raw = read('oe4-datos.json'), meta = read('sesiones-medicion.json'), originalJudges = read('telemetria-jueces.json');
const generation = meta.sessions.filter(s => s.actividad === 'generacion'), judgeSessions = meta.sessions.filter(s => s.actividad === 'jueces');
const global = raw.telemetry.find(t => !t.module), bounds = messageBounds(generation);
const sum = (sessions, select) => sessions.flatMap(s => s.messages).reduce((a, m) => a + select(m.info), 0);
if (bounds.messages !== global.totals.messages || bounds.sessions !== global.totals.sessions ||
    bounds.busy_ms !== global.totals.busy_ms || sum(generation, m => m.tokens.total) !== global.totals.tokens.total ||
    Math.abs(sum(generation, m => m.cost) - global.totals.cost) > .00001) throw new Error('La exportación no reproduce la telemetría global');
const byModule = {};
for (const module of ['ingestion', 'requirements', 'architecture', 'global']) {
  const decisions = raw.human_decisions.filter(d => module === 'global' || d.module === module);
  byModule[module] = humanWait(decisions);
}
const moduleOf = a => a.startsWith('i-') ? 'Ingesta' : a.startsWith('r-') ? 'Requisitos' : a.startsWith('d-') ? 'Arquitectura' : 'Coordinación general';
const consumption = {};
for (const a of global.agents) {
  const key = moduleOf(a.agent);
  consumption[key] ||= { sessions: 0, messages: 0, tokens: { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0, total: 0 }, cost: 0, busy_ms: 0 };
  const row = consumption[key];
  for (const k of ['sessions', 'messages', 'cost', 'busy_ms']) row[k] += a[k];
  for (const [k, value] of Object.entries(a.tokens)) row.tokens[k] += value;
}
const judges = originalJudges.jueces.map(j => {
  const sessions = judgeSessions.map(s => ({ ...s, messages: s.messages.filter(m => `${m.info.providerID}/${m.info.modelID}` === j.model) })).filter(s => s.messages.length);
  return { ...j, ...messageBounds(sessions) };
});
const judgeBounds = messageBounds(judgeSessions);
if (judgeBounds.busy_ms !== originalJudges.total_jueces.busy_ms || sum(judgeSessions, m => m.tokens.total) !== originalJudges.total_jueces.tokens.total ||
    Math.abs(sum(judgeSessions, m => m.cost) - originalJudges.total_jueces.cost) > .00001) throw new Error('La exportación no reproduce el consumo de los jueces');
const hashes = Object.fromEntries(['oe4-datos.json', 'sesiones-medicion.json', 'telemetria-jueces.json'].map(name =>
  [name, createHash('sha256').update(readFileSync(join(here, name))).digest('hex')]));
const out = { project_id: global.project_id, fuentes_sha256: hashes,
  metodo: 'Inicio del primer mensaje hasta finalización del último; espera = unión de cada apertura-cierre; consumo por módulo según agente, sin superposición',
  generacion: { ...bounds, espera_humana_ms: byModule.global.wall_ms, fraccion_espera: byModule.global.wall_ms / bounds.wall_ms },
  espera_por_modulo: byModule, consumo_por_modulo: consumption,
  jueces: judges, total_jueces: { ...originalJudges.total_jueces, ...judgeBounds, reloj_ms: judgeBounds.wall_ms } };
writeFileSync(join(here, 'oe4-recalculado.json'), JSON.stringify(out, null, 2) + '\n');
console.log('Generación (min)', bounds.wall_ms / 60000, 'Espera (min)', byModule.global.wall_ms / 60000, '%', 100 * out.generacion.fraccion_espera);
console.log('Jueces (min)', judgeBounds.wall_ms / 60000);
console.log('Consumo por módulo', consumption);
