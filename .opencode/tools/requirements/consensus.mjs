#!/usr/bin/env node
/**
 * requirements/consensus.mjs
 *
 * Cálculo DETERMINISTA del acuerdo multi-juez de calidad de requerimientos
 * (Fase 7-bis del módulo de Requerimientos). Escala BINARIA (0 = no cumple,
 * 1 = cumple) por característica ISO/IEC/IEEE 29148.
 *
 * Métrica PRINCIPAL: Gwet's AC1 (robusto a la prevalencia).
 *   - AC1 de Gwet por característica individual (unidades = requerimientos).
 *   - AC1 de conjunto (unidades = las características de conjunto).
 *   - AC1 del proyecto = media de los AC1 individuales no nulos; además pooled.
 *   - Porcentaje de acuerdo bruto (Pa) y PABAK (2·Pa − 1) descriptivos.
 *
 * CONTRASTE (secundario): Krippendorff's Alpha. Se conserva para trazabilidad,
 * pero colapsa hacia 0 —incluso negativo— cuando una categoría domina la
 * distribución (prevalencia extrema), por lo que NO se usa como métrica principal.
 *
 * El AC1 usa la escala binaria con q = 2 categorías. El `nivel_medicion` (nominal,
 * interval, ordinal) solo afecta al alpha de contraste; por defecto `nominal`.
 *
 * La calificación es binaria y tolerante a `null`:
 *   - Un score `null`/`undefined`/`""` o no finito se descarta (juez ausente).
 *   - Una unidad (requerimiento o característica) con menos de 2 jueces válidos
 *     no forma pares de coincidencia y se omite.
 *   - Si no hay desacuerdo esperado (De = 0, p. ej. unanimidad total) el alpha
 *     es indeterminado y se reporta como `null` (nunca NaN/Infinity).
 *
 * Lee `quality_evaluations` de MongoDB; con `--persist` escribe/actualiza
 * (upsert idempotente, un documento por proyecto) la colección
 * `quality_consensus`. Sin `--persist` es solo lectura y emite JSON por stdout.
 *
 * Uso:
 *   node .opencode/tools/requirements/consensus.mjs --project <PROJECT_ID>
 *   node .opencode/tools/requirements/consensus.mjs --project <PROJECT_ID> --persist
 *   node .opencode/tools/requirements/consensus.mjs --project <PROJECT_ID> --input fixture.json
 *
 * Opciones:
 *   --project <ID>     project_id a evaluar (obligatorio).
 *   --persist          persiste el resultado en `quality_consensus`.
 *   --input <FILE>     lee las evaluaciones de un JSON local (en vez de MongoDB).
 *   --level <LEVEL>    nominal | interval | ordinal (def. nominal).
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

// --------------------------------------------------------------------------- //
// Configuración
// --------------------------------------------------------------------------- //

const MONGO = {
  container: process.env.CONSENSUS_MONGO_CONTAINER || "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  // Override solo para pruebas/aislamiento; en operación normal usa `tesis`.
  db: process.env.CONSENSUS_MONGO_DB || "tesis",
};

const SCALE_MIN = 0;
const SCALE_MAX = 1;
// Métrica principal: AC1 de Gwet (robusta a la prevalencia). Se conserva el
// alpha de Krippendorff solo como contraste (colapsa cuando una categoría domina).
const ACUERDO_METRIC = "Gwet's AC1";
const ALPHA_METRIC = "Krippendorff's Alpha";
const LEVELS = ["nominal", "interval", "ordinal"];

export const INDIVIDUAL_ORDER = [
  "Necesario",
  "Apropiado",
  "No Ambiguo",
  "Completo",
  "Singular",
  "Factible",
  "Verificable",
  "Correcto",
  "Conforme",
];

export const CONJUNTO_ORDER = [
  "Completo",
  "Consistente",
  "Factible",
  "Comprensible",
  "Susceptible de ser Validado",
];

// --------------------------------------------------------------------------- //
// CLI y utilitarios
// --------------------------------------------------------------------------- //

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  if (i >= 0) {
    const v = process.argv[i + 1];
    return v !== undefined && !v.startsWith("--") ? v : true;
  }
  return fallback;
}

function hasFlag(name) {
  return process.argv.includes(name);
}

function round(v, digits = 4) {
  if (v === null || v === undefined || Number.isNaN(v)) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

// Coerción robusta a score binario válido o `null`.
function numOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  if (v === true) return 1;
  if (v === false) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function mean(values) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

// --------------------------------------------------------------------------- //
// Lectura de MongoDB (mongosh via docker exec)
// --------------------------------------------------------------------------- //

function runMongo(expr) {
  const out = execFileSync(
    "docker",
    [
      "exec",
      "-i",
      MONGO.container,
      "mongosh",
      "-u",
      MONGO.user,
      "-p",
      MONGO.pass,
      "--authenticationDatabase",
      MONGO.authDb,
      MONGO.db,
      "--quiet",
      "--eval",
      `print(EJSON.stringify(${expr}))`,
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const trimmed = out.trim();
  if (!trimmed) return null;
  try {
    return deepPlain(JSON.parse(trimmed));
  } catch (err) {
    console.error("No se pudo parsear la salida de mongosh:\n", trimmed.slice(0, 500));
    throw err;
  }
}

function deepPlain(v) {
  if (Array.isArray(v)) return v.map(deepPlain);
  if (v && typeof v === "object") {
    if (typeof v.$date === "string") return v.$date;
    if (v.$date && typeof v.$date === "object" && typeof v.$date.$numberLong === "string") {
      return new Date(Number(v.$date.$numberLong)).toISOString();
    }
    if (typeof v.$oid === "string") return v.$oid;
    if (typeof v.$numberLong === "string") return Number(v.$numberLong);
    if (typeof v.$numberInt === "string") return Number(v.$numberInt);
    if (typeof v.$numberDouble === "string") return Number(v.$numberDouble);
    const o = {};
    for (const [k, val] of Object.entries(v)) {
      if (k === "_id") continue;
      o[k] = deepPlain(val);
    }
    return o;
  }
  return v;
}

function fetchEvaluations(projectId) {
  const pid = JSON.stringify(projectId);
  return (
    runMongo(
      `db.getCollection("quality_evaluations").find({ project_id: ${pid} }, ` +
        `{ model: 1, estado: 1, evaluaciones_individuales: 1, evaluacion_conjunto: 1, date: 1, fecha: 1 }).toArray()`,
    ) || []
  );
}

// --------------------------------------------------------------------------- //
// Modelo de datos
// --------------------------------------------------------------------------- //

function parseDate(value) {
  if (!value) return 0;
  const d = value instanceof Date ? value : new Date(value);
  const t = d.getTime();
  return Number.isFinite(t) ? t : 0;
}

function sortDocsByDate(docs) {
  return [...docs].sort((a, b) => parseDate(b.date ?? b.fecha) - parseDate(a.date ?? a.fecha));
}

/**
 * El juez persiste por lotes (D-017): el documento nace con `estado: "en_curso"` y pasa a `"completa"` al
 * guardar la evaluacion de conjunto. Uno que quedo a medias no entra al consenso. Sin `estado` = documento
 * anterior a D-017 (escrito de una sola vez), se considera completo.
 */
export function dropUnfinished(docs) {
  const unfinished = docs.filter((d) => d.estado === "en_curso").map((d) => d.model);
  return { docs: docs.filter((d) => d.estado !== "en_curso"), unfinished };
}

function dedupeJudges(docs) {
  const seen = new Map();
  const duplicates = [];
  for (const d of docs) {
    const model = d.model;
    if (model === undefined || model === null) continue;
    if (seen.has(model)) duplicates.push(model);
    else seen.set(model, d);
  }
  return { judges: [...seen.values()], duplicates };
}

function ordered(found, canonical) {
  const known = canonical.filter((c) => found.includes(c));
  const extra = found.filter((c) => !canonical.includes(c));
  return [...known, ...extra];
}

function cmpReq(a, b) {
  const ma = String(a || "").match(/(\d+)$/);
  const mb = String(b || "").match(/(\d+)$/);
  if (ma && mb) return Number(ma[1]) - Number(mb[1]);
  if (ma) return -1;
  if (mb) return 1;
  return String(a || "") < String(b || "") ? -1 : String(a || "") > String(b || "") ? 1 : 0;
}

export function buildIndex(judges) {
  const index = {};
  let reqOrder = [];
  let indCrit = [];
  const conjCrit = [];

  for (const j of judges) {
    const model = j.model;
    const perReq = {};
    for (const item of j.evaluaciones_individuales || []) {
      const rid = item.req_id;
      if (!reqOrder.includes(rid)) reqOrder.push(rid);
      const scores = {};
      for (const c of item.criterios || []) {
        scores[c.nombre] = numOrNull(c.score);
        if (!indCrit.includes(c.nombre)) indCrit.push(c.nombre);
      }
      perReq[rid] = scores;
    }
    index[model] = perReq;
    for (const c of j.evaluacion_conjunto || []) {
      if (!conjCrit.includes(c.nombre)) conjCrit.push(c.nombre);
    }
  }

  indCrit = ordered(indCrit, INDIVIDUAL_ORDER);
  reqOrder = reqOrder.sort(cmpReq);
  return { index, reqOrder, indCrit, conjCrit: ordered(conjCrit, CONJUNTO_ORDER) };
}

// --------------------------------------------------------------------------- //
// Krippendorff's Alpha (nominal / interval / ordinal)
//
// Port de la variante canónica (Krippendorff 2011). Robusto a jueces ausentes
// (`null`): cada unidad puede tener un número variable de jueces válidos.
// Devuelve `null` cuando el coeficiente es indeterminado.
// --------------------------------------------------------------------------- //

function krippendorffAlpha(units, level = "nominal") {
  const clean = (units || [])
    .map((row) => (Array.isArray(row) ? row.map(numOrNull).filter((v) => v !== null) : []))
    .filter((row) => row.length >= 2);
  if (clean.length === 0) return null;

  let nTotal = 0;
  const o = new Map();
  const okey = (c, k) => `${c}|${k}`;

  for (const row of clean) {
    const counts = new Map();
    for (const v of row) counts.set(v, (counts.get(v) || 0) + 1);
    const m = row.length;
    for (const [c, nc] of counts) {
      for (const [k, nk] of counts) {
        const factor = (nc * (nk - (c === k ? 1 : 0))) / (m - 1);
        o.set(okey(c, k), (o.get(okey(c, k)) || 0) + factor);
      }
    }
    nTotal += m;
  }

  if (nTotal <= 1) return null;

  const margin = new Map();
  for (const [key, val] of o) {
    const c = Number(key.split("|")[0]);
    margin.set(c, (margin.get(c) || 0) + val);
  }

  const gradeValues = () => {
    const arr = [];
    for (let g = SCALE_MIN; g <= SCALE_MAX; g += 1) arr.push(g);
    return arr;
  };

  const ordinalGrades = (lo, hi) => {
    const arr = [];
    for (let g = Math.trunc(lo); g <= Math.trunc(hi); g += 1) arr.push(g);
    return arr;
  };

  const deltaOrdinal = (c, k) => {
    if (c === k) return 0;
    const lo = Math.min(c, k);
    const hi = Math.max(c, k);
    const span = ordinalGrades(lo, hi).reduce((acc, g) => acc + (margin.get(g) || 0), 0);
    return (span - ((margin.get(c) || 0) + (margin.get(k) || 0)) / 2) ** 2;
  };
  const deltaInterval = (c, k) => (c - k) ** 2;
  const deltaNominal = (c, k) => (c === k ? 0 : 1);

  const metric = { ordinal: deltaOrdinal, interval: deltaInterval, nominal: deltaNominal }[level];
  if (!metric) throw new Error(`Nivel de medición no soportado: ${level}`);

  let doSum = 0;
  for (const [key, val] of o) {
    const [c, k] = key.split("|").map(Number);
    doSum += val * metric(c, k);
  }
  const doVal = doSum / nTotal;

  let deSum = 0;
  for (const c of gradeValues()) {
    for (const k of gradeValues()) {
      deSum += (margin.get(c) || 0) * (margin.get(k) || 0) * metric(c, k);
    }
  }
  const deVal = deSum / (nTotal * (nTotal - 1));

  if (!Number.isFinite(deVal) || deVal === 0) return null;
  const alpha = 1 - doVal / deVal;
  return Number.isFinite(alpha) ? alpha : null;
}

// --------------------------------------------------------------------------- //
// AC1 de Gwet + porcentaje de acuerdo bruto (métricas robustas a la prevalencia)
//
// Sobre una escala binaria, el AC1 de Gwet (Gwet 2008) estima el acuerdo
// esperado por azar sin dejarse arrastrar por la prevalencia:
//
//   P_a  = media, por unidad, de la fracción de pares de jueces que coinciden.
//   P_e  = (1 / (q - 1)) * Σ_k π_k (1 - π_k),   con q = nº de categorías de la escala
//          y π_k = proporción global de la categoría k.
//   AC1  = (P_a - P_e) / (1 - P_e).
//
// A diferencia del alpha de Krippendorff / kappa de Fleiss (que usan un P_e que
// se aproxima a P_a cuando una categoría domina y, por tanto, colapsan hacia 0),
// el AC1 permanece estable y positivo con distribuciones desbalanceadas. Devuelve
// `null` si no hay unidades válidas o si 1 - P_e = 0 (coeficiente indeterminado).
// --------------------------------------------------------------------------- //

function agreementStats(units) {
  const clean = (units || [])
    .map((row) => (Array.isArray(row) ? row.map(numOrNull).filter((v) => v !== null) : []))
    .filter((row) => row.length >= 2);
  if (clean.length === 0) return { n: 0, pa: null, pe: null, ac1: null, pabak: null };

  let n = 0;
  let paSum = 0;
  const totals = new Map();
  let grand = 0;

  for (const row of clean) {
    const counts = new Map();
    for (const v of row) counts.set(v, (counts.get(v) || 0) + 1);
    const m = row.length;
    let agree = 0;
    for (const nc of counts.values()) agree += nc * (nc - 1);
    paSum += agree / (m * (m - 1));
    for (const [c, nc] of counts) {
      totals.set(c, (totals.get(c) || 0) + nc);
      grand += nc;
    }
    n += 1;
  }

  const pa = paSum / n;
  const q = SCALE_MAX - SCALE_MIN + 1; // categorías de la escala (binaria => 2)
  let pe = 0;
  for (const c of totals.keys()) {
    const pi = totals.get(c) / grand;
    pe += pi * (1 - pi);
  }
  pe = pe / (q - 1);

  const ac1 = Math.abs(1 - pe) > 1e-12 ? (pa - pe) / (1 - pe) : null;
  const pabak = 2 * pa - 1;
  return { n, pa, pe, ac1, pabak };
}

// --------------------------------------------------------------------------- //
// Cálculos agregados
// --------------------------------------------------------------------------- //

// Recoge los scores válidos de los jueces para (requerimiento, característica).
function rowFor(index, models, rid, crit) {
  return models.map((m) => index[m]?.[rid]?.[crit]).filter((v) => v !== undefined && v !== null);
}

function computeIndividual(index, models, reqOrder, indCrit, level) {
  const porCaracteristica = [];
  const pooledUnits = [];
  for (const crit of indCrit) {
    const units = [];
    for (const rid of reqOrder) {
      const row = rowFor(index, models, rid, crit).map(numOrNull).filter((v) => v !== null);
      if (!row.length) continue;
      units.push(row);
      if (row.length >= 2) pooledUnits.push(row);
    }
    const rangos = units.filter((u) => u.length >= 2).map((u) => Math.max(...u) - Math.min(...u));
    const agree = agreementStats(units);
    porCaracteristica.push({
      nombre: crit,
      ac1_gwet: agree.ac1,
      acuerdo_bruto: agree.pa,
      pabak: agree.pabak,
      alpha: krippendorffAlpha(units, level),
      rango_medio: rangos.length ? mean(rangos) : null,
      n_unidades: units.length,
    });
  }

  const alphas = porCaracteristica.map((c) => c.alpha).filter((a) => a !== null);
  const ac1s = porCaracteristica.map((c) => c.ac1_gwet).filter((a) => a !== null);
  const pooled = agreementStats(pooledUnits);
  return {
    por_caracteristica: porCaracteristica,
    ac1_proyecto: ac1s.length ? mean(ac1s) : null,
    ac1_pooled: pooled.ac1,
    acuerdo_bruto_pooled: pooled.pa,
    pabak_pooled: pooled.pabak,
    alpha_proyecto: alphas.length ? mean(alphas) : null,
    alpha_indeterminados: porCaracteristica.filter((c) => c.alpha === null).map((c) => c.nombre),
  };
}

// Características de conjunto: cada característica es una unidad con un score por juez.
function buildConjunto(judges, conjCrit, level) {
  const units = [];
  for (const crit of conjCrit) {
    const row = [];
    for (const j of judges) {
      for (const c of j.evaluacion_conjunto || []) {
        if (c.nombre === crit) {
          const s = numOrNull(c.score);
          if (s !== null) row.push(s);
        }
      }
    }
    if (row.length) units.push(row);
  }
  const agree = agreementStats(units);
  return {
    n_caracteristicas: units.length,
    ac1_conjunto: agree.ac1,
    acuerdo_bruto_conjunto: agree.pa,
    alpha_conjunto: krippendorffAlpha(units, level),
  };
}

// --------------------------------------------------------------------------- //
// Veredicto de validez (OE3: % de requerimientos validos)
//
// Misma regla que la version anterior con escala Likert ("valido si TODAS sus
// caracteristicas individuales alcanzan el consenso"), llevada a la escala binaria:
//   - una caracteristica se CUMPLE si la mayoria estricta de los jueces con score
//     valido pone 1 (con 3 jueces, 2 o 3; con 2 jueces, los 2: un empate no cumple);
//   - con menos de 2 jueces validos la caracteristica es INDETERMINADA;
//   - el requerimiento es VALIDO si cumple las 9; NO VALIDO si incumple alguna;
//     INDETERMINADO si no incumple ninguna pero alguna es indeterminada.
// El acuerdo (AC1) dice cuanto coinciden los jueces; el veredicto dice que concluyen.
// --------------------------------------------------------------------------- //

// Reglas de veredicto sobre los votos binarios (unos, jueces validos) de UNA caracteristica.
// Todas exigen al menos 2 jueces validos; con menos, la caracteristica es indeterminada.
// La principal es la mayoria estricta; las demas solo se reportan como sensibilidad.
const CRITERION_RULES = {
  unanimidad: (unos, n) => unos === n,
  mayoria: (unos, n) => unos > n / 2,
  un_juez: (unos) => unos >= 1,
};

const SENSITIVITY = [
  { regla: "unanimidad", descripcion: "Todos los jueces ponen 1 en las 9 caracteristicas" },
  { regla: "mayoria", descripcion: "La mayoria de los jueces pone 1 en las 9 caracteristicas (criterio principal)", principal: true },
  { regla: "mayoria_todas_menos_una", descripcion: "La mayoria pone 1 en al menos 8 de las 9 caracteristicas" },
  { regla: "un_juez", descripcion: "Al menos un juez pone 1 en cada una de las 9 caracteristicas" },
];

export function computeValidity(index, models, reqOrder, indCrit) {
  const porRequerimiento = [];
  const porCaracteristica = Object.fromEntries(
    indCrit.map((c) => [c, { cumple: 0, no_cumple: 0, indeterminada: 0, unos: 0, puntajes: 0, con_algun_cero: 0 }]),
  );
  const validosPorRegla = Object.fromEntries(SENSITIVITY.map((r) => [r.regla, 0]));

  for (const rid of reqOrder) {
    const incumple = [];
    const indeterminadas = [];
    const divididas = [];
    const votos = {};
    const cumplePorRegla = { unanimidad: 0, mayoria: 0, un_juez: 0 };
    let algunCero = false;

    for (const crit of indCrit) {
      const row = rowFor(index, models, rid, crit).map(numOrNull).filter((v) => v === 0 || v === 1);
      const n = row.length;
      const unos = row.filter((v) => v === 1).length;
      const pc = porCaracteristica[crit];
      votos[crit] = `${unos}/${n}`;
      pc.unos += unos;
      pc.puntajes += n;
      if (unos < n) {
        pc.con_algun_cero += 1;
        algunCero = true;
      }
      if (n >= 2 && unos > 0 && unos < n) divididas.push({ nombre: crit, votos: votos[crit] });

      if (n < 2) {
        indeterminadas.push(crit);
        pc.indeterminada += 1;
        continue;
      }
      for (const [regla, fn] of Object.entries(CRITERION_RULES)) if (fn(unos, n)) cumplePorRegla[regla] += 1;
      if (CRITERION_RULES.mayoria(unos, n)) pc.cumple += 1;
      else {
        incumple.push(crit);
        pc.no_cumple += 1;
      }
    }

    const todas = indCrit.length;
    if (!indeterminadas.length) {
      if (cumplePorRegla.unanimidad === todas) validosPorRegla.unanimidad += 1;
      if (cumplePorRegla.mayoria === todas) validosPorRegla.mayoria += 1;
      if (cumplePorRegla.un_juez === todas) validosPorRegla.un_juez += 1;
    }
    // Las indeterminadas cuentan como no cumplidas en esta regla.
    if (cumplePorRegla.mayoria >= todas - 1) validosPorRegla.mayoria_todas_menos_una += 1;

    // Caracteristicas aceptadas por cada juez (ej. "8/9"): muestra quien se aparta.
    const aceptadasPorJuez = {};
    for (const m of models) {
      const sc = index[m]?.[rid];
      if (!sc) continue;
      const evaluadas = indCrit.filter((c) => sc[c] === 0 || sc[c] === 1);
      aceptadasPorJuez[m] = `${evaluadas.filter((c) => sc[c] === 1).length}/${evaluadas.length}`;
    }

    const veredicto = incumple.length ? "no_valido" : indeterminadas.length ? "indeterminado" : "valido";
    porRequerimiento.push({
      req_id: rid,
      veredicto,
      incumple,
      indeterminadas,
      divididas,
      algun_cero: algunCero,
      aceptadas_por_juez: aceptadasPorJuez,
      votos,
    });
  }

  const total = porRequerimiento.length;
  const count = (v) => porRequerimiento.filter((r) => r.veredicto === v).length;
  const validos = count("valido");

  // Lo que concluiria cada juez por separado: muestra cuanto depende el veredicto de un solo juez
  // (p. ej. un juez que siempre pone 1 daria 100 %).
  const pctPorJuez = models.map((m) => {
    const evaluados = reqOrder.filter((rid) => index[m]?.[rid]);
    const ok = evaluados.filter((rid) => indCrit.every((c) => index[m][rid][c] === 1)).length;
    return { model: m, evaluados: evaluados.length, validos: ok, pct_validos: evaluados.length ? ok / evaluados.length : null };
  });

  return {
    regla:
      `Un requerimiento es valido si cumple sus ${indCrit.length} caracteristicas individuales; ` +
      "una caracteristica se cumple si la mayoria estricta de los jueces con score valido pone 1.",
    total,
    validos,
    no_validos: count("no_valido"),
    indeterminados: count("indeterminado"),
    pct_validos: total ? validos / total : null,
    sensibilidad: SENSITIVITY.map((r) => ({
      ...r,
      principal: Boolean(r.principal),
      validos: validosPorRegla[r.regla],
      total,
      pct_validos: total ? validosPorRegla[r.regla] / total : null,
    })),
    con_algun_cero: porRequerimiento.filter((r) => r.algun_cero).length,
    unanimes: porRequerimiento.filter((r) => !r.divididas.length && !r.indeterminadas.length).length,
    por_caracteristica: indCrit.map((c) => {
      const pc = porCaracteristica[c];
      return {
        nombre: c,
        cumple: pc.cumple,
        no_cumple: pc.no_cumple,
        indeterminada: pc.indeterminada,
        pct_cumple: total ? pc.cumple / total : null,
        pct_unos: pc.puntajes ? pc.unos / pc.puntajes : null,
        con_algun_cero: pc.con_algun_cero,
      };
    }),
    por_juez: pctPorJuez,
    por_requerimiento: porRequerimiento,
  };
}

/**
 * Metrica derivada (D-025): % de casos de uso cuyos REQ-C son TODOS validos. No usa jueces extra: reutiliza el
 * veredicto por requerimiento. Un caso de uso es valido solo si cada `req_id` fue evaluado y salio `valido`;
 * un `req_id` no evaluado (descartado, no funcional o inexistente) o `indeterminado` impide contarlo como valido.
 * Un caso de uso sin `req_ids` se reporta aparte (sin_trazabilidad) y no entra en el denominador.
 */
export function computeUseCaseValidity(useCases, porRequerimiento) {
  const veredicto = new Map((porRequerimiento || []).map((r) => [r.req_id, r.veredicto]));
  const lista = Array.isArray(useCases) ? useCases : [];
  const sinTrazabilidad = lista.filter((uc) => !Array.isArray(uc.req_ids) || !uc.req_ids.length).map((uc) => uc.id_uc);
  const con = lista.filter((uc) => Array.isArray(uc.req_ids) && uc.req_ids.length);
  const detalle = con.map((uc) => {
    const reqs = uc.req_ids.map((rid) => ({ req_id: rid, veredicto: veredicto.get(rid) || "no_evaluado" }));
    return { id_uc: uc.id_uc, nombre: uc.nombre, todos_validos: reqs.every((r) => r.veredicto === "valido"), reqs };
  });
  const validos = detalle.filter((d) => d.todos_validos).length;
  return {
    total: detalle.length,
    todos_validos: validos,
    pct_todos_validos: detalle.length ? validos / detalle.length : null,
    sin_trazabilidad: sinTrazabilidad,
    no_validos_detalle: detalle
      .filter((d) => !d.todos_validos)
      .map((d) => ({ id_uc: d.id_uc, nombre: d.nombre, reqs_no_validos: d.reqs.filter((r) => r.veredicto !== "valido") })),
  };
}

function fetchUseCases(projectId) {
  const doc = runMongo(`db.getCollection("use_case_model").findOne({ project_id: ${JSON.stringify(projectId)} }, { _id: 0, use_cases: 1 })`);
  return doc && Array.isArray(doc.use_cases) ? doc.use_cases : null;
}

// Caracteristicas de conjunto: misma regla de mayoria estricta por caracteristica.
export function computeConjuntoVerdict(judges, conjCrit) {
  return conjCrit.map((crit) => {
    const row = [];
    for (const j of judges) for (const c of j.evaluacion_conjunto || []) if (c.nombre === crit && (c.score === 0 || c.score === 1)) row.push(c.score);
    const unos = row.filter((v) => v === 1).length;
    return { nombre: crit, votos: `${unos}/${row.length}`, veredicto: row.length < 2 ? "indeterminada" : unos > row.length / 2 ? "cumple" : "no_cumple" };
  });
}

// --------------------------------------------------------------------------- //
// Persistencia (upsert idempotente, un doc por proyecto)
// --------------------------------------------------------------------------- //

function persistConsensus(projectId, models, level, reqOrder, individual, conjunto, validez, conjuntoVeredicto, validezUc) {
  const fields = {
    module: "requirements",
    metrica_acuerdo: ACUERDO_METRIC,
    nivel_medicion: level,
    escala: `${SCALE_MIN}-${SCALE_MAX} (binaria)`,
    modelos_evaluadores: models,
    ac1_gwet_por_caracteristica: individual.por_caracteristica.map((c) => ({
      nombre: c.nombre,
      ac1: round(c.ac1_gwet),
      acuerdo_bruto: round(c.acuerdo_bruto),
      pabak: round(c.pabak),
    })),
    ac1_gwet_proyecto: round(individual.ac1_proyecto),
    ac1_gwet_pooled: round(individual.ac1_pooled),
    acuerdo_bruto_proyecto: round(individual.acuerdo_bruto_pooled),
    pabak_proyecto: round(individual.pabak_pooled),
    ac1_gwet_conjunto: round(conjunto.ac1_conjunto),
    acuerdo_bruto_conjunto: round(conjunto.acuerdo_bruto_conjunto),
    alpha_metrica_contraste: ALPHA_METRIC,
    alpha_krippendorff_por_caracteristica: individual.por_caracteristica.map((c) => ({
      nombre: c.nombre,
      alpha: round(c.alpha),
    })),
    alpha_krippendorff_conjunto: round(conjunto.alpha_conjunto),
    alpha_krippendorff_proyecto: round(individual.alpha_proyecto),
    num_requerimientos: reqOrder.length,
    num_caracteristicas_conjunto: conjunto.n_caracteristicas,
    validez: validezDoc(validez),
    validez_conjunto: conjuntoVeredicto,
    validez_casos_de_uso: validezUc,
  };

  const pid = JSON.stringify(projectId);
  const id = randomUUID();
  const setJson = JSON.stringify(fields);
  const expr =
    `db.getCollection("quality_consensus").updateOne(` +
    `{ project_id: ${pid} }, ` +
    `{ $set: Object.assign(${setJson}, { date: new Date() }), $setOnInsert: { id: ${JSON.stringify(id)} } }, ` +
    `{ upsert: true })`;
  runMongo(expr);
}

// Forma persistida y reportada del veredicto (porcentajes redondeados).
function validezDoc(v) {
  return {
    regla: v.regla,
    total: v.total,
    validos: v.validos,
    no_validos: v.no_validos,
    indeterminados: v.indeterminados,
    pct_validos: round(v.pct_validos),
    sensibilidad: v.sensibilidad.map((r) => ({ ...r, pct_validos: round(r.pct_validos) })),
    con_algun_cero: v.con_algun_cero,
    unanimes: v.unanimes,
    por_caracteristica: v.por_caracteristica.map((c) => ({ ...c, pct_cumple: round(c.pct_cumple), pct_unos: round(c.pct_unos) })),
    por_juez: v.por_juez.map((j) => ({ ...j, pct_validos: round(j.pct_validos) })),
    no_validos_detalle: v.por_requerimiento
      .filter((r) => r.veredicto !== "valido")
      .map(({ req_id, veredicto, incumple, indeterminadas, aceptadas_por_juez, votos }) => ({ req_id, veredicto, incumple, indeterminadas, aceptadas_por_juez, votos })),
    // Requerimientos en los que los jueces se dividen en alguna caracteristica (los casos dudosos).
    desacuerdos: v.por_requerimiento
      .filter((r) => r.divididas.length)
      .map(({ req_id, veredicto, divididas, aceptadas_por_juez }) => ({ req_id, veredicto, divididas, aceptadas_por_juez })),
  };
}

// --------------------------------------------------------------------------- //
// main
// --------------------------------------------------------------------------- //

function fail(msg) {
  console.error(`ERROR: ${msg}`);
  process.exit(1);
}

function readInput(file) {
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (err) {
    fail(`no se pudo leer --input ${file}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    fail(`--input ${file} no es JSON válido: ${err.message}`);
  }
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed.quality_evaluations)) return parsed.quality_evaluations;
  if (Array.isArray(parsed.docs)) return parsed.docs;
  fail(`--input ${file} debe ser un arreglo o un objeto con 'quality_evaluations'/'docs'.`);
  return [];
}

function fmtAlpha(v) {
  return v === null || v === undefined ? "null (indeterminado)" : String(v);
}

function pct(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return "—";
  return `${(Number(v) * 100).toFixed(1)}%`;
}

// Vista humana del resultado. Se emite por stderr para no romper el JSON de stdout.
function renderConsoleReport(s) {
  const L = [];
  L.push("");
  L.push("============================================================");
  L.push(" Acuerdo multi-juez — Gwet's AC1 (robusto a la prevalencia)");
  L.push("============================================================");
  L.push(` Proyecto            : ${s.project_id}`);
  L.push(
    ` Jueces (${s.jueces.length})           : ${s.jueces.join(", ")}` +
      (s.menos_de_3_jueces ? "  [menos de 3]" : ""),
  );
  if (s.duplicados_descartados.length) {
    L.push(` Duplicados descart. : ${s.duplicados_descartados.join(", ")}`);
  }
  L.push(` Requerimientos      : ${s.num_requerimientos}`);
  L.push(` Métrica             : ${s.metrica_acuerdo} | nivel=${s.nivel_medicion} | escala=${s.escala}`);
  L.push(` Persistido          : ${s.persisted ? "sí" : "no"}`);
  L.push("");
  L.push(` AC1 del proyecto    : ${fmtAlpha(s.ac1_gwet_proyecto)}   (media por característica)`);
  L.push(
    ` AC1 pooled          : ${fmtAlpha(s.ac1_gwet_pooled)}   ` +
      `(%acuerdo bruto ${pct(s.acuerdo_bruto_proyecto)}, PABAK ${fmtAlpha(s.pabak_proyecto)})`,
  );
  L.push(
    ` AC1 de conjunto     : ${fmtAlpha(s.ac1_gwet_conjunto)} ` +
      `(${s.num_caracteristicas_conjunto} características, ${pct(s.acuerdo_bruto_conjunto)} de acuerdo bruto)`,
  );
  L.push("");
  const v = s.validez;
  L.push(` VALIDEZ (OE3)       : ${v.validos}/${v.total} requerimientos válidos (${pct(v.pct_validos)}); ` +
    `${v.no_validos} no válidos, ${v.indeterminados} indeterminados`);
  const uc = s.validez_casos_de_uso;
  if (uc) {
    L.push(` CASOS DE USO        : ${uc.todos_validos}/${uc.total} con todos sus REQ-C válidos (${pct(uc.pct_todos_validos)})` +
      (uc.sin_trazabilidad.length ? `; sin trazabilidad: ${uc.sin_trazabilidad.join(", ")}` : ""));
  } else L.push(" CASOS DE USO        : sin use_case_model para este proyecto (métrica no calculada)");
  L.push(`   por juez solo     : ${v.por_juez.map((j) => `${j.model} ${pct(j.pct_validos)}`).join(" · ")}`);
  L.push(" Sensibilidad a la regla:");
  for (const r of v.sensibilidad) L.push(`   ${(r.principal ? "* " : "  ") + r.regla.padEnd(24)} ${r.validos}/${r.total} (${pct(r.pct_validos)})`);
  L.push(` Con algún 0         : ${v.con_algun_cero}/${v.total} · unánimes en las 9: ${v.unanimes}/${v.total} · con desacuerdo: ${v.desacuerdos.length}`);
  L.push("");
  L.push(" AC1 por característica individual:");
  for (const c of s.ac1_gwet_por_caracteristica) {
    const nombre = String(c.nombre).padEnd(24, " ");
    L.push(
      `   ${nombre} AC1=${String(fmtAlpha(c.ac1)).padEnd(8, " ")}` +
        ` %acuerdo=${pct(c.acuerdo_bruto)}  PABAK=${fmtAlpha(c.pabak)}  (n=${c.n_unidades})`,
    );
  }
  L.push("");
  L.push(" Contraste α de Krippendorff (colapsa con prevalencia):");
  L.push(
    `   proyecto α=${fmtAlpha(s.alpha_krippendorff_proyecto)}  ` +
      `conjunto α=${fmtAlpha(s.alpha_krippendorff_conjunto)}`,
  );
  if (s.alpha_indeterminados.length) {
    L.push(`   indeterminados (α=null): ${s.alpha_indeterminados.join(", ")}`);
  }
  L.push("");
  return L.join("\n");
}

function main() {
  const projectId = arg("--project");
  if (!projectId || projectId === true) fail("falta --project <PROJECT_ID>.");

  const input = arg("--input");
  const persist = hasFlag("--persist");
  const level = String(arg("--level", "nominal"));
  if (!LEVELS.includes(level)) {
    fail("--level debe ser nominal | interval | ordinal.");
  }

  const { docs, unfinished } = dropUnfinished(input && input !== true ? readInput(input) : fetchEvaluations(projectId));
  if (unfinished.length) console.error(`Aviso: evaluaciones a medias (estado en_curso) descartadas: ${unfinished.join(", ")}.`);
  if (!docs.length) {
    fail(`no hay documentos completos en quality_evaluations para project_id=${projectId}.`);
  }

  const sorted = sortDocsByDate(docs);
  const { judges, duplicates } = dedupeJudges(sorted);
  if (judges.length < 2) {
    fail(
      `se requieren al menos 2 jueces distintos; encontrados: ` +
        `[${judges.map((j) => j.model).join(", ")}].`,
    );
  }

  const models = judges.map((j) => j.model);
  const { index, reqOrder, indCrit, conjCrit } = buildIndex(judges);
  const individual = computeIndividual(index, models, reqOrder, indCrit, level);
  const conjunto = buildConjunto(judges, conjCrit, level);
  const validez = computeValidity(index, models, reqOrder, indCrit);
  const conjuntoVeredicto = computeConjuntoVerdict(judges, conjCrit);

  // Metrica derivada por caso de uso: solo con Mongo (con --input no hay use_case_model); null si no existe el modelo.
  const useCases = input && input !== true ? null : fetchUseCases(projectId);
  const validezUc = useCases ? computeUseCaseValidity(useCases, validez.por_requerimiento) : null;

  if (persist) persistConsensus(projectId, models, level, reqOrder, individual, conjunto, validez, conjuntoVeredicto, validezUc);

  const summary = {
    project_id: projectId,
    persisted: persist,
    jueces: models,
    menos_de_3_jueces: models.length < 3,
    duplicados_descartados: [...new Set(duplicates)],
    en_curso_descartadas: unfinished,
    metrica_acuerdo: ACUERDO_METRIC,
    nivel_medicion: level,
    escala: `${SCALE_MIN}-${SCALE_MAX} (binaria)`,
    num_requerimientos: reqOrder.length,
    ac1_gwet_proyecto: round(individual.ac1_proyecto),
    ac1_gwet_pooled: round(individual.ac1_pooled),
    acuerdo_bruto_proyecto: round(individual.acuerdo_bruto_pooled),
    pabak_proyecto: round(individual.pabak_pooled),
    ac1_gwet_por_caracteristica: individual.por_caracteristica.map((c) => ({
      nombre: c.nombre,
      ac1: round(c.ac1_gwet),
      acuerdo_bruto: round(c.acuerdo_bruto),
      pabak: round(c.pabak),
      n_unidades: c.n_unidades,
      rango_medio: round(c.rango_medio, 2),
    })),
    ac1_gwet_conjunto: round(conjunto.ac1_conjunto),
    acuerdo_bruto_conjunto: round(conjunto.acuerdo_bruto_conjunto),
    num_caracteristicas_conjunto: conjunto.n_caracteristicas,
    alpha_metrica_contraste: ALPHA_METRIC,
    alpha_krippendorff_proyecto: round(individual.alpha_proyecto),
    alpha_krippendorff_por_caracteristica: individual.por_caracteristica.map((c) => ({
      nombre: c.nombre,
      alpha: round(c.alpha),
      n_unidades: c.n_unidades,
    })),
    alpha_krippendorff_conjunto: round(conjunto.alpha_conjunto),
    alpha_indeterminados: individual.alpha_indeterminados,
    validez: validezDoc(validez),
    validez_conjunto: conjuntoVeredicto,
    validez_casos_de_uso: validezUc,
    nota_metrica:
      "AC1 de Gwet es robusto a la prevalencia y es la métrica principal; el alpha de Krippendorff se conserva como contraste y colapsa (incluso a valores negativos) cuando una categoría domina la distribución",
  };

  console.error(renderConsoleReport(summary));
  console.log(JSON.stringify(summary, null, 2));
}

// Solo ejecuta main() al invocarlo por CLI (permite importar las constantes en otras herramientas).
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
