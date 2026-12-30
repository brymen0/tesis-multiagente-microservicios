/** Funciones puras de evaluación. No importan MongoDB, OpenCode ni herramientas de la corrida. */
export function toMs(value) {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object') value = value.$date;
  if (typeof value !== 'string') throw new Error('Marca temporal ausente');
  const iso = value.replace(' ', 'T');
  const ms = Date.parse(/[zZ]$|[+-]\d\d:\d\d$/.test(iso) ? iso : `${iso}Z`);
  if (!Number.isFinite(ms)) throw new Error(`Marca temporal inválida: ${value}`);
  return ms;
}

export function unionDuration(intervals) {
  let end = -Infinity, total = 0;
  for (const [a, b] of [...intervals].sort((x, y) => x[0] - y[0])) {
    if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) throw new Error('Intervalo inválido');
    total += Math.max(0, b - Math.max(a, end));
    end = Math.max(end, b);
  }
  return total;
}

export function humanWait(decisions) {
  const groups = new Map();
  for (const d of decisions) {
    const ref = d.subject_ref || {};
    const key = JSON.stringify([d.module, String(d.phase), ref.kind, ref.key, ref.fuente_id || '']);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  const intervals = [];
  for (const events of groups.values()) {
    let pending = null;
    for (const d of events.sort((a, b) => toMs(a.date) - toMs(b.date))) {
      const t = toMs(d.date);
      if (d.resolution === 'PENDING') {
        if (pending !== null) throw new Error('Apertura repetida sin cierre');
        pending = t;
      } else {
        if (pending === null) throw new Error('Cierre sin apertura');
        intervals.push([pending, t]);
        pending = null;
      }
    }
    if (pending !== null) throw new Error('Intervención todavía abierta');
  }
  return { topics: groups.size, closed_interventions: intervals.length, wall_ms: unionDuration(intervals), intervals };
}

export function messageBounds(sessions, { since = -Infinity, until = Infinity } = {}) {
  const messages = sessions.flatMap(s => s.messages.map(m => m.info))
    .filter(m => m.role === 'assistant' && toMs(m.time.created) >= since && toMs(m.time.created) <= until);
  if (!messages.length) throw new Error('Sin mensajes para medir');
  const intervals = messages.map(m => [toMs(m.time.created), toMs(m.time.completed)]);
  if (intervals.some(([a, b]) => b < a)) throw new Error('Mensaje con duración negativa');
  const first = Math.min(...intervals.map(x => x[0])), last = Math.max(...intervals.map(x => x[1]));
  return { first, last, wall_ms: last - first, busy_ms: intervals.reduce((a, [s, e]) => a + e - s, 0),
    sessions: new Set(messages.map(m => m.sessionID)).size, messages: messages.length };
}

export function newmanQ(groupOf, edges) {
  const inside = new Map(), degree = new Map();
  let m = 0;
  for (const [a, b] of edges) {
    if (a === b || !groupOf.has(a) || !groupOf.has(b)) continue;
    m += 1;
    const ga = groupOf.get(a), gb = groupOf.get(b);
    degree.set(ga, (degree.get(ga) || 0) + 1);
    degree.set(gb, (degree.get(gb) || 0) + 1);
    if (ga === gb) inside.set(ga, (inside.get(ga) || 0) + 1);
  }
  if (!m) return { q: 0, edges: 0, cross: 0 };
  let q = 0;
  for (const g of new Set(groupOf.values())) q += (inside.get(g) || 0) / m - ((degree.get(g) || 0) / (2 * m)) ** 2;
  return { q, edges: m, cross: m - [...inside.values()].reduce((a, b) => a + b, 0) };
}

export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomBaseline(groups, edgeSets, { n = 5000, seed = 7 } = {}) {
  if (!Number.isInteger(n) || n < 1) throw new Error('n debe ser un entero positivo');
  const ucs = groups.flatMap(g => g.use_case_ids), sizes = groups.map(g => g.use_case_ids.length);
  if (ucs.length !== new Set(ucs).size) throw new Error('Partición con casos repetidos');
  const original = new Map(groups.flatMap(g => g.use_case_ids.map(u => [u, g.group_id])));
  const observed = Object.fromEntries(Object.entries(edgeSets).map(([k, e]) => [k, newmanQ(original, e)]));
  const draws = Object.fromEntries(Object.keys(edgeSets).map(k => [k, []])), rnd = seededRandom(seed);
  for (let i = 0; i < n; i++) {
    const order = [...ucs];
    for (let j = order.length - 1; j > 0; j--) {
      const k = Math.floor(rnd() * (j + 1));
      [order[j], order[k]] = [order[k], order[j]];
    }
    const part = new Map();
    let pos = 0;
    sizes.forEach((size, gi) => { for (let t = 0; t < size; t++) part.set(order[pos + t], gi); pos += size; });
    for (const [g, edges] of Object.entries(edgeSets)) draws[g].push(newmanQ(part, edges).q);
  }
  const random = { n, seed, sizes };
  for (const [g, values] of Object.entries(draws)) {
    const v = [...values].sort((a, b) => a - b), mean = v.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / n), obs = observed[g].q;
    const ge = v.filter(q => q >= obs - 1e-12).length, ties = v.filter(q => Math.abs(q - obs) < 1e-12).length;
    random[g] = { observed: obs, mean, sd, p95: v[Math.min(n - 1, Math.floor(.95 * n))], max: v[n - 1],
      ge, ties, p: (ge + 1) / (n + 1), z: sd > 0 ? (obs - mean) / sd : null };
  }
  return { observed, random };
}
