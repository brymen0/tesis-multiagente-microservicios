/** Recalcula Q y su referencia aleatoria desde archivos locales; nunca escribe la instantánea original. */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { randomBaseline } from '../recalculos.mjs';
const here = dirname(fileURLToPath(import.meta.url));
const read = name => JSON.parse(readFileSync(join(here, name), 'utf8'));
const source = read('oe3-datos.json'), evidence = read('oe3-evidencia-grafo.json');
const graphs = { uml: evidence.uml, flow: evidence.flow, full: [...evidence.uml, ...evidence.flow] };
const decompositions = {};
for (const run of source.clustering) {
  const stored = source.modularity.decompositions[run.strategy];
  const result = randomBaseline(run.groups, graphs, { n: stored.random.n, seed: stored.random.seed });
  for (const g of Object.keys(graphs)) {
    if (Math.abs(result.observed[g].q - stored[g].q) > .000051) throw new Error(`Q difiere de la instantánea: ${run.strategy}/${g}`);
  }
  decompositions[run.strategy] = { ...stored, ...result.observed, random: result.random };
}
const hashes = Object.fromEntries(['oe3-datos.json', 'oe3-evidencia-grafo.json'].map(name =>
  [name, createHash('sha256').update(readFileSync(join(here, name))).digest('hex')]));
writeFileSync(join(here, 'oe3-recalculado.json'), JSON.stringify({
  project_id: source.modularity.project_id, metodo: 'Q sin redondear; p=(ge+1)/(n+1), empates incluidos con tolerancia 1e-12',
  fuentes_sha256: hashes, decompositions,
}, null, 2) + '\n');
for (const [k, d] of Object.entries(decompositions)) console.log(k, Object.fromEntries(Object.keys(graphs).map(g => [g, d.random[g].p])));
