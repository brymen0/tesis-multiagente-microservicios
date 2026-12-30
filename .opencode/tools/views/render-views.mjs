#!/usr/bin/env node
/**
 * views/render-views.mjs
 *
 * Vistas de los artefactos en SVG, generadas desde el JSON persistido (sin LLM). Reemplaza a los diagramas PlantUML
 * que escribían los agentes: un dibujo es una función de los datos, así que lo hace un script.
 *
 * Disposición con ELK Layered (elkjs): capas según la dirección de las relaciones, reducción heurística de cruces y
 * líneas ortogonales. La legibilidad se busca sobre todo con vistas pequeñas: una por área, una por servicio, una por
 * contrato, y relaciones agregadas en las vistas generales. Cada vista se mide (nodos, líneas, cruces y
 * superposiciones) y queda en `informe-vistas.json`; las vistas por área o por servicio que superan el máximo de
 * casos se parten.
 *
 * Uso:
 *   node .opencode/tools/views/render-views.mjs --project <ID> --views casos-de-uso|arquitectura|todo --out <carpeta>
 *   node .opencode/tools/views/render-views.mjs --input fixture.json --views todo --out <carpeta>
 *   --notas: dibuja también las notas de los diagramas de secuencia (por defecto no; en UML son comentarios opcionales).
 *     fixture: { model, phase3, phase4, architecture, specs, sequence: { sequences }, ucSpecs }
 *
 * Variables de entorno (solo pruebas): VIEWS_MONGO_CONTAINER, VIEWS_MONGO_DB.
 * Solo lee MongoDB. Salida por consola: JSON con las vistas generadas y sus métricas. Código 1 si hay errores.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { sequenceViews } from "./sequence-svg.mjs";
import { arr, CHAR_W, DEFS, esc, LINE_H, slug, STYLE, svgDoc, textW, wrap } from "./svg-common.mjs";

export { esc, slug, wrap };

const require = createRequire(import.meta.url);
const ELK = require("elkjs/lib/elk.bundled.js");

const MONGO = {
  container: process.env.VIEWS_MONGO_CONTAINER || "tesis_mongodb",
  user: "admin",
  pass: "admin",
  authDb: "admin",
  db: process.env.VIEWS_MONGO_DB || "tesis",
};

export const LIMITS = { maxUseCasesPerView: 16, maxUseCasesSingleView: 16, warnCrossings: 10, warnNodes: 40 };

// --------------------------------------------------------------------------- //
// Nodos
// --------------------------------------------------------------------------- //

function nodeOf(id, kind, title, extra = {}) {
  const lines = extra.lines ?? wrap(title, kind === "usecase" ? 22 : 28);
  let width = textW(lines) + 24;
  let height = lines.length * LINE_H + 16;
  if (kind === "usecase") {
    width = Math.max(110, textW(lines) * 1.25 + 30);
    height = Math.max(46, lines.length * LINE_H * 1.25 + 18);
  }
  if (kind === "actor") {
    width = Math.max(60, textW(lines) + 8);
    height = 46 + lines.length * LINE_H;
  }
  if (kind === "actorbox" || kind === "participant") {
    const kw = kind === "actorbox" ? "«actor»" : "«Participant»";
    const ls = [kw, ...wrap(title, 26)];
    return { id, kind, title, lines: ls, width: Math.max(90, textW(ls) + 24), height: ls.length * LINE_H + 16 };
  }
  if (kind === "note") {
    const ls = extra.lines ?? wrap(title, 32);
    return { id, kind, title, lines: ls, width: textW(ls) + 34, height: ls.length * LINE_H + 16 };
  }
  if (kind === "package") {
    const ls = [...wrap(title, 24), ...(extra.subtitle ? [extra.subtitle] : [])];
    return { id, kind, title, lines: ls, width: Math.max(120, textW(ls) + 28), height: ls.length * LINE_H + 30 };
  }
  if (kind === "contract") {
    const ls = extra.lines ?? wrap(title, 22);
    return { id, kind, title, lines: ls, width: Math.max(130, textW(ls) * 1.3 + 34), height: Math.max(48, ls.length * LINE_H * 1.3 + 22) };
  }
  if (kind === "servicecontract") {
    // SoaML ServiceContract: colaboración (elipse discontinua) con el nombre arriba y los roles como partes dentro.
    const roles = arr(extra.roles).map((r) => ({ ...r, w: Math.max(110, textW([r.label]) + 34) }));
    const inner = roles.reduce((n, r) => n + r.w, 0) + 46 * Math.max(0, roles.length - 1);
    const head = ["«ServiceContract»", ...wrap(title, 40)];
    const width = Math.max(inner * 1.42, textW(head) + 60, 240);
    const height = 96 + head.length * LINE_H + 40;
    return { id, kind, title, head, roles, width, height };
  }
  if (kind === "class") {
    const stereos = arr(extra.stereotypes ?? extra.stereotype);
    const header = [...stereos.map((st) => `«${st}»`), title];
    const members = arr(extra.members);
    width = Math.max(textW(header), members.length ? textW(members) : 0) + 24;
    height = header.length * LINE_H + 10 + Math.max(1, members.length) * LINE_H + 10;
    return { id, kind, title, width, height, members, header };
  }
  if (extra.subtitle) {
    lines.push(extra.subtitle);
    width = textW(lines) + 24;
    height = lines.length * LINE_H + 16;
  }
  return { id, kind, title, lines, width: Math.max(width, 70), height };
}

function pinned(node, where) {
  node.layoutOptions = { ...(node.layoutOptions ?? {}), "elk.layered.layering.layerConstraint": where === "first" ? "FIRST_SEPARATE" : "LAST_SEPARATE" };
  return node;
}

function containerOf(id, title, children, kind = "boundary") {
  return {
    id,
    kind,
    title,
    children,
    layoutOptions: { "elk.padding": "[top=34,left=16,bottom=16,right=16]" },
  };
}

function edgeOf(id, source, target, kind, label = null) {
  const e = { id, sources: [source], targets: [target], kind };
  if (label) {
    const lines = wrap(label, 30);
    e.labels = [{ text: lines.join("\n"), lines, width: textW(lines) + 6, height: lines.length * 13 + 2 }];
  }
  return e;
}

/**
 * Relación include/extend con notación UML: include del base al incluido y extend del extensor al base. Para la
 * disposición, el caso base queda siempre a la izquierda y el relacionado a su lado (flecha recta): el extend se
 * dispone base → extensor y se dibuja al revés (`reversed`).
 */
function relEdge(id, r, label) {
  if (r.type === "EXTEND") return { ...edgeOf(id, r.target_id, r.source_id, "extend", label), reversed: true };
  return edgeOf(id, r.source_id, r.target_id, "include", label);
}

// --------------------------------------------------------------------------- //
// Disposición y métricas
// --------------------------------------------------------------------------- //

const BASE_OPTIONS = {
  "elk.algorithm": "layered",
  "elk.hierarchyHandling": "INCLUDE_CHILDREN",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
  "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
  "elk.spacing.nodeNode": "28",
  "elk.layered.spacing.nodeNodeBetweenLayers": "48",
  "elk.spacing.edgeNode": "18",
  "elk.spacing.edgeEdge": "12",
  "elk.edgeLabels.placement": "CENTER",
  "elk.edgeLabels.inline": "true",
  "elk.padding": "[top=24,left=24,bottom=24,right=24]",
};

const isPinned = (n) => Boolean(n?.layoutOptions?.["elk.layered.layering.layerConstraint"]);

/** Relaciones entre nodos de la columna central que se dibujan como arcos (no cuentan para las capas). */
export function deferredEdges(view) {
  const kinds = new Set(arr(view.deferKinds));
  if (!kinds.size) return new Set();
  const byId = new Map(view.nodes.map((n) => [n.id, n]));
  return new Set(
    view.edges
      .filter((e) => kinds.has(e.kind))
      .filter((e) => {
        const a = byId.get(e.sources[0]);
        const b = byId.get(e.targets[0]);
        return a && b && !isPinned(a) && !isPinned(b);
      })
      .map((e) => e.id),
  );
}

export async function layout(view) {
  const elk = new ELK();
  const deferred = deferredEdges(view);
  if (deferred.size && view.modelOrder) {
    // 1) Orden libre de ELK sin los arcos; 2) búsqueda local que reduce cruces de actores, cruces entre arcos y largo
    // de los arcos; 3) segunda pasada con ese orden fijo.
    const first = await elk.layout({
      id: "root",
      layoutOptions: { ...BASE_OPTIONS, "elk.direction": view.direction ?? "RIGHT", "elk.edgeRouting": "POLYLINE" },
      children: view.nodes.map((n) => ({ ...n })),
      edges: view.edges.filter((e) => !deferred.has(e.id)).map((e) => ({ ...e })),
    });
    const y = new Map(flatten(first).map((n) => [n.id, n.ay + n.height / 2]));
    const byY = (list) => list.sort((a, b) => (y.get(a.id) ?? 0) - (y.get(b.id) ?? 0));
    const lc = (n) => n.layoutOptions?.["elk.layered.layering.layerConstraint"] ?? "";
    const firsts = byY(view.nodes.filter((n) => lc(n).startsWith("FIRST")));
    const col = byY(view.nodes.filter((n) => !isPinned(n) && (n.kind === "usecase" || n.kind === "package")));
    const rest = view.nodes.filter((n) => !firsts.includes(n) && !col.includes(n));
    const { left, column } = optimizeOrder(firsts.map((n) => n.id), col.map((n) => n.id), view.edges, deferred);
    const byId = new Map(view.nodes.map((n) => [n.id, n]));
    view = { ...view, nodes: [...left.map((id) => byId.get(id)), ...column.map((id) => byId.get(id)), ...rest] };
  }
  const graph = {
    id: "root",
    layoutOptions: {
      ...BASE_OPTIONS,
      "elk.direction": view.direction ?? "RIGHT",
      "elk.edgeRouting": view.routing ?? "ORTHOGONAL",
      ...(deferred.size ? { "elk.layered.spacing.nodeNodeBetweenLayers": "150" } : {}),
      ...(view.modelOrder ? { "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES", "elk.layered.crossingMinimization.forceNodeModelOrder": "true" } : {}),
    },
    children: view.nodes,
    edges: view.edges.filter((e) => !deferred.has(e.id)),
  };
  const g = await elk.layout(graph);
  if (deferred.size) g.edges = [...arr(g.edges), ...routeArcs(g, view.edges.filter((e) => deferred.has(e.id)), view.arcSide ?? "right")];
  return g;
}

/** Costo de un orden: cruces de líneas izquierda–columna, cruces entre arcos (intervalos entrelazados) y largo de arcos. */
export function orderCost(left, column, edges, deferred) {
  const lp = new Map(left.map((id, i) => [id, i]));
  const cp = new Map(column.map((id, i) => [id, i]));
  const sides = [];
  const arcs = [];
  for (const e of edges) {
    const a = e.sources[0];
    const b = e.targets[0];
    if (deferred.has(e.id) && cp.has(a) && cp.has(b)) arcs.push([Math.min(cp.get(a), cp.get(b)), Math.max(cp.get(a), cp.get(b))]);
    else if (lp.has(a) && cp.has(b)) sides.push([lp.get(a), cp.get(b)]);
  }
  let cost = 0;
  for (let i = 0; i < sides.length; i++) for (let k = i + 1; k < sides.length; k++) if ((sides[i][0] - sides[k][0]) * (sides[i][1] - sides[k][1]) < 0) cost += 1;
  for (let i = 0; i < arcs.length; i++) {
    cost += 0.3 * (arcs[i][1] - arcs[i][0]);
    for (let k = i + 1; k < arcs.length; k++) {
      const [a, b] = arcs[i];
      const [c, d] = arcs[k];
      if ((a < c && c < b && b < d) || (c < a && a < d && d < b)) cost += 2;
    }
  }
  return cost;
}

/** Búsqueda local determinista: intercambia pares en la columna y en la fila de actores mientras baje el costo. */
export function optimizeOrder(left, column, edges, deferred) {
  let L = [...left];
  let C = [...column];
  let best = orderCost(L, C, edges, deferred);
  for (let pass = 0; pass < 30; pass++) {
    let improved = false;
    for (const which of ["C", "L"]) {
      const list = which === "C" ? C : L;
      for (let i = 0; i < list.length; i++) {
        for (let k = i + 1; k < list.length; k++) {
          const trial = [...list];
          [trial[i], trial[k]] = [trial[k], trial[i]];
          const cost = which === "C" ? orderCost(L, trial, edges, deferred) : orderCost(trial, C, edges, deferred);
          if (cost < best - 1e-9) {
            best = cost;
            if (which === "C") C = trial;
            else L = trial;
            improved = true;
          }
        }
      }
    }
    if (!improved) break;
  }
  return { left: L, column: C, cost: best };
}

/** Arcos suaves por la derecha de la columna, del punto derecho de una figura al de la otra; los más cortos van por dentro. */
export function routeArcs(g, edges, side = "right") {
  const nodes = flatten(g);
  const pos = new Map(nodes.map((n) => [n.id, n]));
  const column = nodes.filter((n) => n.leaf && !isPinned(n) && (n.kind === "usecase" || n.kind === "package"));
  const items = edges
    .map((e) => ({ e, s: pos.get(e.sources[0]), t: pos.get(e.targets[0]) }))
    .filter((x) => x.s && x.t)
    .map((x) => ({ ...x, span: Math.abs(x.s.ay + x.s.height / 2 - (x.t.ay + x.t.height / 2)) }))
    .sort((a, b) => a.span - b.span);
  return items.map((it, k) => {
    const right = side !== "left";
    const S = { x: right ? it.s.ax + it.s.width : it.s.ax, y: it.s.ay + it.s.height / 2 };
    const T = { x: right ? it.t.ax + it.t.width : it.t.ax, y: it.t.ay + it.t.height / 2 };
    const y1 = Math.min(S.y, T.y);
    const y2 = Math.max(S.y, T.y);
    const inRange = column.filter((n) => n.ay + n.height > y1 && n.ay < y2);
    const cx = right
      ? Math.max(S.x, T.x, ...inRange.map((n) => n.ax + n.width)) + 36 + k * 18
      : Math.min(S.x, T.x, ...inRange.map((n) => n.ax)) - 36 - k * 18;
    const d = `M${S.x.toFixed(1)},${S.y.toFixed(1)} C${cx.toFixed(1)},${S.y.toFixed(1)} ${cx.toFixed(1)},${T.y.toFixed(1)} ${T.x.toFixed(1)},${T.y.toFixed(1)}`;
    const pts = [];
    for (let i = 0; i <= 24; i++) {
      const u = i / 24;
      const a = (1 - u) ** 3;
      const b = 3 * (1 - u) ** 2 * u;
      const c = 3 * (1 - u) * u * u;
      const w = u ** 3;
      pts.push({ x: a * S.x + (b + c) * cx + w * T.x, y: a * S.y + b * S.y + c * T.y + w * T.y });
    }
    const apex = pts[12];
    const labels = arr(it.e.labels).map((l) => ({ ...l, x: right ? apex.x + 4 : apex.x - l.width - 4, y: apex.y - l.height / 2 }));
    return { id: it.e.id, sources: it.e.sources, targets: it.e.targets, custom: { d, pts }, labels };
  });
}

/** Recorre el grafo dispuesto y devuelve nodos con coordenadas absolutas (hojas y contenedores). */
export function flatten(g) {
  const out = [];
  const walk = (n, ox, oy, depth) => {
    for (const c of arr(n.children)) {
      const x = ox + (c.x ?? 0);
      const y = oy + (c.y ?? 0);
      out.push({ ...c, ax: x, ay: y, depth, leaf: !arr(c.children).length });
      walk(c, x, y, depth + 1);
    }
  };
  walk(g, 0, 0, 0);
  return out;
}

function polyline(e) {
  if (e.custom) return e.custom.pts;
  const pts = [];
  for (const s of arr(e.sections)) {
    pts.push(s.startPoint, ...arr(s.bendPoints), s.endPoint);
  }
  return pts;
}

function segIntersect(p1, p2, p3, p4) {
  const d = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Cruces entre líneas distintas (sin contar los toques en los extremos) y superposiciones entre hojas. */
export function measure(g, view = null) {
  const nodes = flatten(g);
  const leaves = nodes.filter((n) => n.leaf);
  const pos = new Map(nodes.map((n) => [n.id, n]));
  const kinds = new Map(arr(view?.edges).map((e) => [e.id, e.kind]));
  const lines = arr(g.edges).map((e) => (view ? finalPoints(e, kinds.get(e.id), pos) : polyline(e)));
  let crossings = 0;
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      for (let a = 0; a + 1 < lines[i].length; a++) {
        for (let b = 0; b + 1 < lines[j].length; b++) {
          if (segIntersect(lines[i][a], lines[i][a + 1], lines[j][b], lines[j][b + 1])) crossings++;
        }
      }
    }
  }
  // Líneas que atraviesan una figura que no es su origen ni su destino (se usa la caja interior de la figura).
  const segHitsBox = (p, q, b) => {
    const inside = (pt) => pt.x > b.x1 && pt.x < b.x2 && pt.y > b.y1 && pt.y < b.y2;
    if (inside(p) || inside(q)) return true;
    const c = [{ x: b.x1, y: b.y1 }, { x: b.x2, y: b.y1 }, { x: b.x2, y: b.y2 }, { x: b.x1, y: b.y2 }];
    return [0, 1, 2, 3].some((k) => segIntersect(p, q, c[k], c[(k + 1) % 4]));
  };
  let edgesOverNodes = 0;
  arr(g.edges).forEach((e, ei) => {
    const ends = new Set([...(e.sources ?? []), ...(e.targets ?? [])]);
    for (const n of leaves) {
      if (ends.has(n.id)) continue;
      const inset = n.kind === "usecase" || n.kind === "contract" ? 0.2 : 0.05;
      const b = { x1: n.ax + n.width * inset, x2: n.ax + n.width * (1 - inset), y1: n.ay + n.height * inset, y2: n.ay + n.height * (1 - inset) };
      const pts = lines[ei];
      if (pts.some((pt, k) => k + 1 < pts.length && segHitsBox(pt, pts[k + 1], b))) edgesOverNodes++;
    }
  });
  let overlaps = 0;
  for (let i = 0; i < leaves.length; i++) {
    for (let j = i + 1; j < leaves.length; j++) {
      const A = leaves[i];
      const B = leaves[j];
      if (A.ax < B.ax + B.width && B.ax < A.ax + A.width && A.ay < B.ay + B.height && B.ay < A.ay + A.height) overlaps++;
    }
  }
  return {
    nodes: leaves.length,
    edges: lines.length,
    crossings,
    edges_over_nodes: edgesOverNodes,
    overlaps,
    width: Math.round(g.width ?? 0),
    height: Math.round(g.height ?? 0),
  };
}

// --------------------------------------------------------------------------- //
// SVG
// --------------------------------------------------------------------------- //

const EDGE_STYLE = {
  association: { cls: "edge", marker: null },
  anchor: { cls: "edge dashed", marker: null },
  role: { cls: "edge dashed", marker: null },
  include: { cls: "edge dashed", marker: "open" },
  extend: { cls: "edge dashed", marker: "open" },
  call: { cls: "edge", marker: "arrow" },
  data: { cls: "edge dashed", marker: "arrow" },
  provides: { cls: "edge", marker: null },
  requires: { cls: "edge dashed", marker: "open" },
  DEPENDENCY: { cls: "edge dashed", marker: "open" },
  ASSOCIATION: { cls: "edge", marker: "open" },
  REALIZATION: { cls: "edge dashed", marker: "triangle" },
  INHERITANCE: { cls: "edge", marker: "triangle" },
};

function textBlock(lines, cx, y0, cls = "") {
  return lines
    .map((l, i) => `<text x="${cx.toFixed(1)}" y="${(y0 + i * LINE_H).toFixed(1)}" text-anchor="middle"${cls ? ` class="${cls}"` : ""}>${esc(l)}</text>`)
    .join("");
}

function drawNode(n) {
  const { ax: x, ay: y, width: w, height: h } = n;
  if (!n.leaf) {
    const cls = n.kind === "service" ? "service" : "boundary";
    return `<rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${h}" rx="8"/><text x="${x + 10}" y="${y + 20}" class="title">${esc(n.title)}</text>`;
  }
  const cx = x + w / 2;
  switch (n.kind) {
    case "actor": {
      const top = y + 4;
      const figure = `<circle cx="${cx}" cy="${top + 7}" r="7" class="box"/><line x1="${cx}" y1="${top + 14}" x2="${cx}" y2="${top + 28}" class="edge"/><line x1="${cx - 11}" y1="${top + 19}" x2="${cx + 11}" y2="${top + 19}" class="edge"/><line x1="${cx}" y1="${top + 28}" x2="${cx - 9}" y2="${top + 40}" class="edge"/><line x1="${cx}" y1="${top + 28}" x2="${cx + 9}" y2="${top + 40}" class="edge"/>`;
      return figure + textBlock(n.lines, cx, y + 58);
    }
    case "usecase":
      return `<ellipse class="box" cx="${cx}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}"/>` + textBlock(n.lines, cx, y + h / 2 - ((n.lines.length - 1) * LINE_H) / 2 + 4);
    case "ghost":
      return `<rect class="ghost" x="${x}" y="${y}" width="${w}" height="${h}" rx="10"/>` + textBlock(n.lines, cx, y + 20, "small");
    case "external":
      return `<rect class="ext" x="${x}" y="${y}" width="${w}" height="${h}"/>` + textBlock(n.lines, cx, y + 20);
    case "interface":
      return `<rect class="box" x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}"/>` + textBlock(n.lines, cx, y + 20, "small");
    case "class": {
      const sep = y + n.header.length * LINE_H + 10;
      const header = textBlock(n.header, cx, y + 16, "title");
      const members = n.members.map((m, i) => `<text x="${x + 8}" y="${(sep + 14 + i * LINE_H).toFixed(1)}">${esc(m)}</text>`).join("");
      return `<rect class="box" x="${x}" y="${y}" width="${w}" height="${h}"/>${header}<line x1="${x}" y1="${sep}" x2="${x + w}" y2="${sep}" class="edge"/>${members}`;
    }
    case "service":
      return `<rect class="service" x="${x}" y="${y}" width="${w}" height="${h}" rx="6"/>` + textBlock(n.lines, cx, y + 20, "title");
    case "part":
      return `<rect class="box" x="${x}" y="${y}" width="${w}" height="${h}"/>` + textBlock(n.lines, cx, y + 20);
    case "actorbox":
    case "participant":
      return `<rect class="box" x="${x}" y="${y}" width="${w}" height="${h}"/>` + textBlock([n.lines[0]], cx, y + 18, "small") + textBlock(n.lines.slice(1), cx, y + 18 + LINE_H, "title");
    case "note": {
      const f = 10;
      return `<path class="box" d="M${x},${y} L${x + w - f},${y} L${x + w},${y + f} L${x + w},${y + h} L${x},${y + h} Z"/><path class="edge" d="M${x + w - f},${y} L${x + w - f},${y + f} L${x + w},${y + f}"/>` + n.lines.map((l, i) => `<text x="${x + 8}" y="${(y + 18 + i * LINE_H).toFixed(1)}" class="small">${esc(l)}</text>`).join("");
    }
    case "package": {
      const tab = 14;
      return `<path class="box" d="M${x},${y} L${x + w * 0.4},${y} L${x + w * 0.4},${y + tab} L${x},${y + tab} Z"/><rect class="box" x="${x}" y="${y + tab}" width="${w}" height="${h - tab}"/>` + textBlock(n.lines, cx, y + tab + 20, "title");
    }
    case "servicecontract": {
      const cy = y + h / 2;
      const sepY = y + 16 + n.head.length * LINE_H + 4;
      const half = Math.sqrt(Math.max(0, 1 - ((sepY - cy) / (h / 2)) ** 2)) * (w / 2);
      let out = `<ellipse class="sc" cx="${cx}" cy="${cy}" rx="${w / 2}" ry="${h / 2}"/>`;
      out += textBlock([n.head[0]], cx, y + 20, "small") + textBlock(n.head.slice(1), cx, y + 20 + LINE_H, "title");
      out += `<line class="edge dashed" x1="${cx - half}" y1="${sepY}" x2="${cx + half}" y2="${sepY}"/>`;
      const inner = n.roles.reduce((s2, r) => s2 + r.w, 0) + 46 * Math.max(0, n.roles.length - 1);
      let rx = cx - inner / 2;
      const ry = sepY + 22;
      const rh = 30;
      n.roles.forEach((r, k) => {
        out += `<rect class="box" x="${rx}" y="${ry}" width="${r.w}" height="${rh}"/>`;
        out += `<circle class="box" cx="${rx + r.w - 9}" cy="${ry + 9}" r="5"/>`;
        out += `<text x="${rx + 8}" y="${ry + 20}">${esc(r.label)}</text>`;
        if (k < n.roles.length - 1) out += `<line class="edge" x1="${rx + r.w}" y1="${ry + rh / 2}" x2="${rx + r.w + 46}" y2="${ry + rh / 2}"/>`;
        rx += r.w + 46;
      });
      return out;
    }
    case "contract":
      return `<ellipse class="ghost" cx="${cx}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}"/>` + textBlock(n.lines, cx, y + h / 2 - ((n.lines.length - 1) * LINE_H) / 2 + 4);
    default:
      return `<rect class="box" x="${x}" y="${y}" width="${w}" height="${h}" rx="4"/>` + textBlock(n.lines, cx, y + 20);
  }
}

/** Punto del contorno de la figura en dirección a `toward` (elipse, monigote o caja). */
function anchorPoint(n, toward) {
  if (!n) return null;
  if (n.kind === "usecase" || n.kind === "contract") {
    const cx = n.ax + n.width / 2;
    const cy = n.ay + n.height / 2;
    const dx = toward.x - cx;
    const dy = toward.y - cy;
    if (!dx && !dy) return null;
    const t = 1 / Math.sqrt((dx * dx) / ((n.width / 2) ** 2) + (dy * dy) / ((n.height / 2) ** 2));
    return { x: cx + dx * t, y: cy + dy * t };
  }
  if (n.kind === "actor") {
    const cx = n.ax + n.width / 2;
    const cy = n.ay + 26;
    const dx = toward.x - cx;
    const dy = toward.y - cy;
    const d = Math.hypot(dx, dy) || 1;
    return { x: cx + (dx / d) * 16, y: cy + (dy / d) * 16 };
  }
  return null;
}

/** Puntos con los que se dibuja la línea (y con los que se miden los cruces). */
export function finalPoints(e, kind, pos) {
  if (e.custom) return e.custom.pts;
  let pts = polyline(e).map((p) => ({ ...p }));
  if (pts.length < 2 || !pos) return pts;
  const src = pos.get(e.sources?.[0]);
  const tgt = pos.get(e.targets?.[0]);
  // Asociación actor–caso de uso: recta desde el actor hasta el punto más a la izquierda de la elipse, para que no
  // pase por encima de los otros casos de la columna.
  if (kind === "association" && pts.length === 2 && src && tgt && (src.kind === "actor" || src.kind === "actorbox") && tgt.kind === "usecase") {
    const right = src.ax > tgt.ax + tgt.width;   // actor de apoyo dibujado a la derecha
    const midY = src.kind === "actor" ? src.ay + 24 : src.ay + src.height / 2;
    const sx = src.kind === "actor" ? src.ax + src.width / 2 + (right ? -13 : 13) : right ? src.ax : src.ax + src.width;
    return [{ x: sx, y: midY }, { x: right ? tgt.ax + tgt.width : tgt.ax, y: tgt.ay + tgt.height / 2 }];
  }
  const a = anchorPoint(src, pts[1]);
  if (a) pts[0] = a;
  const b = anchorPoint(tgt, pts[pts.length - 2]);
  if (b) pts[pts.length - 1] = b;
  return pts;
}

function drawEdge(e, kind, pos) {
  let pts = finalPoints(e, kind, pos);
  if (e.reversed) pts = [...pts].reverse();
  if (pts.length < 2) return "";
  const st = EDGE_STYLE[kind] ?? EDGE_STYLE.call;
  const d = e.custom && !e.reversed ? e.custom.d : pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  let out = `<path d="${d}" class="${st.cls}"${st.marker ? ` marker-end="url(#${st.marker})"` : ""}/>`;
  for (const l of arr(e.labels)) {
    const lines = l.lines ?? [l.text];
    out += `<rect class="elabelbg" x="${l.x}" y="${l.y}" width="${l.width}" height="${l.height}"/>`;
    out += lines.map((t, i) => `<text x="${(l.x + l.width / 2).toFixed(1)}" y="${(l.y + 11 + i * 13).toFixed(1)}" text-anchor="middle" class="elabel">${esc(t)}</text>`).join("");
  }
  return out;
}

/** Marco alrededor de un grupo de nodos ya dispuestos (sin cajas anidadas en ELK). */
export function frames(g, view) {
  const pos = new Map(flatten(g).map((n) => [n.id, n]));
  return arr(view.groups)
    .map((grp) => {
      const ms = grp.members.map((id) => pos.get(id)).filter(Boolean);
      if (!ms.length) return null;
      const members = new Set(grp.members);
      const inner = arr(g.edges).filter((e) => e.custom && members.has(e.sources[0]) && members.has(e.targets[0]));
      const ptsX = inner.flatMap((e) => [...e.custom.pts.map((pt) => pt.x), ...arr(e.labels).flatMap((l) => [l.x, l.x + l.width])]);
      const x = Math.min(...ms.map((n) => n.ax), ...ptsX) - 16;
      const y = Math.min(...ms.map((n) => n.ay)) - 34;
      const r = Math.max(...ms.map((n) => n.ax + n.width), ...ptsX) + 16;
      const b = Math.max(...ms.map((n) => n.ay + n.height)) + 16;
      if (grp.kind === "collaboration") {
        // SoaML: la colaboración es una elipse discontinua; el rectángulo de los miembros cabe inscrito (factor √2)
        // y arriba queda la cabecera («ServicesArchitecture» y el nombre) separada por una línea discontinua.
        const head = 50;
        const top = y + 34 - head;
        const cx = (x + r) / 2;
        const cy = (top + b) / 2;
        const hw = (r - x) / 2;
        const hh = (b - top) / 2;
        // Escala mínima para que las esquinas de cada miembro (y la cabecera) queden dentro de la elipse.
        const pts = ms.flatMap((n) => [[n.ax, n.ay], [n.ax + n.width, n.ay], [n.ax, n.ay + n.height], [n.ax + n.width, n.ay + n.height]]);
        pts.push([cx - 110, top + 8], [cx + 110, top + 8]);
        const k = Math.max(1, ...pts.map(([px, py]) => Math.hypot((px - cx) / hw, (py - cy) / hh))) * 1.04;
        const rx = hw * k;
        const ry = hh * k;
        return { ...grp, cx, cy, rx, ry, head, x: cx - rx, y: cy - ry, w: 2 * rx, h: 2 * ry };
      }
      return { ...grp, x, y, w: r - x, h: b - y };
    })
    .filter(Boolean);
}

export function toSvg(g, view) {
  const nodes = flatten(g).sort((a, b) => a.depth - b.depth);
  const kinds = new Map(view.edges.map((e) => [e.id, e.kind]));
  const fr = frames(g, view);
  const notes = arr(view.notes);
  const noteLines = notes.flatMap((t) => wrap(t, 120));
  // Extensión real: nodos, marcos, líneas (incluidos los arcos) y sus etiquetas.
  const ext = [];
  for (const e of arr(g.edges)) {
    for (const pt of polyline(e)) ext.push([pt.x, pt.y]);
    for (const l of arr(e.labels)) if (l.x !== undefined) ext.push([l.x + l.width, l.y + l.height]);
  }
  const maxX = Math.max(g.width ?? 100, ...fr.map((f) => f.x + f.w + 8), ...ext.map((p) => p[0] + 12));
  const maxY = Math.max(g.height ?? 100, ...fr.map((f) => f.y + f.h + 8), ...ext.map((p) => p[1] + 12));
  const minX = Math.min(0, ...fr.map((f) => f.x));
  const minY = Math.min(0, ...fr.map((f) => f.y));
  const W = Math.ceil(Math.max(maxX, noteLines.length ? 120 * CHAR_W : 0) - minX);
  const notesH = noteLines.length ? noteLines.length * LINE_H + 24 : 0;
  const H = Math.ceil(maxY - minY + 30 + notesH);
  const frameSvg = fr
    .map((f) => {
      if (f.kind === "collaboration") {
        const sepY = f.cy - f.ry + 46;
        const half = Math.sqrt(Math.max(0, 1 - ((sepY - f.cy) / f.ry) ** 2)) * f.rx;
        return `<ellipse class="sc" cx="${f.cx}" cy="${f.cy}" rx="${f.rx}" ry="${f.ry}"/><text x="${f.cx}" y="${f.cy - f.ry + 22}" text-anchor="middle" class="small">${esc(f.stereotype ?? "")}</text><text x="${f.cx}" y="${f.cy - f.ry + 38}" text-anchor="middle" class="title">${esc(f.title)}</text><line class="edge dashed" x1="${f.cx - half}" y1="${sepY}" x2="${f.cx + half}" y2="${sepY}"/>`;
      }
      return `<rect class="${f.kind === "service" ? "service" : "boundary"}" x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" rx="8"/><text x="${f.x + 10}" y="${f.y + 20}" class="title">${esc(f.title)}</text>`;
    })
    .join("\n");
  const yNotes = maxY + 12;
  const notesSvg = noteLines.map((l, i) => `<text x="${12}" y="${(yNotes + 14 + i * LINE_H).toFixed(1)}" class="small">${esc(l)}</text>`).join("");
  const pos = new Map(nodes.map((n) => [n.id, n]));
  const body = frameSvg + "\n" + nodes.map(drawNode).join("\n") + "\n" + arr(g.edges).map((e) => drawEdge(e, kinds.get(e.id), pos)).join("\n") + "\n" + notesSvg;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="${minX} ${minY - 30} ${W} ${H}">
<title>${esc(view.title)}</title>
<style>${STYLE}</style>
<defs>${DEFS}</defs>
<rect x="${minX}" y="${minY - 30}" width="${W}" height="${H}" fill="#ffffff"/>
<text x="${minX + 12}" y="${minY - 10}" class="title">${esc(view.title)}</text>
${body}
</svg>
`;
}

// --------------------------------------------------------------------------- //
// Vistas: casos de uso
// --------------------------------------------------------------------------- //

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export function useCaseViews(model, specs = []) {
  const views = [];
  const ucs = arr(model?.use_cases);
  const actors = new Map(arr(model?.actors).map((a) => [a.id_actor ?? a.id, a]));
  const rels = arr(model?.relationships);
  const ucById = new Map(ucs.map((u) => [u.id_uc, u]));
  const system = model?.system_boundary || "Sistema";
  const areas = arr(model?.areas).map((a) => a.nombre);
  for (const u of ucs) if (u.area && !areas.includes(u.area)) areas.push(u.area);
  // UML 2.5.1: el tiempo no es un actor; un caso disparado por tiempo se dibuja sin actor y con una nota del evento.
  const isTime = (id) => actors.get(id)?.tipo === "disparador_interno";
  const specOf = new Map(arr(specs).map((sp) => [sp.id_uc, sp]));
  const timeText = (ucId) => arr(specOf.get(ucId)?.triggers).find((t) => t.kind === "temporal")?.description || ucById.get(ucId)?.descripcion || "";
  const timeUcs = new Set(rels.filter((r) => r.type === "ASSOCIATION" && isTime(r.source_id)).map((r) => r.target_id));
  // Sistemas externos: rectángulo con «actor» (notación normativa para actores no humanos).
  const actorNode = (id) => {
    const a = actors.get(id);
    // Convención habitual: actores primarios (humanos) a la izquierda y de apoyo (sistemas externos) a la derecha.
    return pinned(nodeOf(`A-${id}`, a.tipo === "sistema_externo" ? "actorbox" : "actor", a.nombre), a.tipo === "sistema_externo" ? "last" : "first");
  };

  // Modelo pequeño: un solo diagrama completo, sin vista de áreas ni vistas por área.
  if (ucs.length <= LIMITS.maxUseCasesSingleView) {
    views.push(ucView(ucs, "casos-de-uso/00-modelo-completo.svg", `Modelo de casos de uso (${system})`));
    return views;
  }

  // Vista resumen: áreas como paquetes dentro del sistema.
  {
    const nodes = [];
    const edges = [];
    const usedActors = new Set();
    const assoc = new Map();
    const cross = new Map();
    for (const r of rels) {
      if (r.type === "ASSOCIATION" && actors.has(r.source_id) && !isTime(r.source_id) && ucById.has(r.target_id)) {
        const k = `${r.source_id}|${ucById.get(r.target_id).area}`;
        assoc.set(k, (assoc.get(k) ?? 0) + 1);
        usedActors.add(r.source_id);
      }
      if ((r.type === "INCLUDE" || r.type === "EXTEND") && ucById.has(r.source_id) && ucById.has(r.target_id)) {
        const a = ucById.get(r.source_id).area;
        const b = ucById.get(r.target_id).area;
        if (a !== b) cross.set(`${a}|${b}`, (cross.get(`${a}|${b}`) ?? 0) + 1);
      }
    }
    for (const id of usedActors) nodes.push(actorNode(id));
    for (const a of areas) nodes.push(nodeOf(`AR-${slug(a)}`, "package", a, { subtitle: `${ucs.filter((u) => u.area === a).length} casos de uso` }));
    let i = 0;
    for (const [k, n] of assoc) {
      const [act, area] = k.split("|");
      edges.push(edgeOf(`e${i++}`, `A-${act}`, `AR-${slug(area)}`, "association", `${n} ${n === 1 ? "caso" : "casos"}`));
    }
    for (const [k, n] of cross) {
      const [a, b] = k.split("|");
      edges.push(edgeOf(`e${i++}`, `AR-${slug(a)}`, `AR-${slug(b)}`, "include", `${n} «include»/«extend»`));
    }
    const notes = [];
    if (timeUcs.size) notes.push(`Casos disparados por un evento de tiempo (sin actor): ${[...timeUcs].sort().join(", ")}.`);
    views.push({ file: "casos-de-uso/00-areas.svg", title: `Modelo de casos de uso: áreas y actores (${system})`, direction: "RIGHT", routing: "POLYLINE", modelOrder: true, nodes, edges, groups: [{ title: system, members: areas.map((a) => `AR-${slug(a)}`) }], notes });
  }

  // Un diagrama con los casos de `part` y sus actores; el rectángulo es el sistema (subject).
  function ucView(part, file, title) {
    const inPart = new Set(part.map((u) => u.id_uc));
    const nodes = part.map((u) => nodeOf(u.id_uc, "usecase", `${u.id_uc} ${u.nombre}`));
    const notes = [];
    const extra = new Map();
    const edges = [];
    let i = 0;
    for (const r of rels) {
      if (r.type === "ASSOCIATION" && inPart.has(r.target_id) && actors.has(r.source_id) && !isTime(r.source_id)) {
        if (!extra.has(`A-${r.source_id}`)) extra.set(`A-${r.source_id}`, actorNode(r.source_id));
        edges.push(edgeOf(`e${i++}`, `A-${r.source_id}`, r.target_id, "association"));
      }
      // UML: el include lo posee el caso base y el extend el extensor (ambos son el `source_id` del modelo). La relación
      // se dibuja solo en la vista del dueño; la vista general 00 muestra las que cruzan áreas.
      if ((r.type === "INCLUDE" || r.type === "EXTEND") && inPart.has(r.source_id)) {
        for (const id of [r.source_id, r.target_id]) {
          if (!inPart.has(id) && ucById.has(id) && !extra.has(id)) {
            const u = ucById.get(id);
            extra.set(id, pinned(nodeOf(id, "ghost", `${u.id_uc} ${u.nombre}`, { lines: [...wrap(`${u.id_uc} ${u.nombre}`, 26), `(área ${u.area})`] }), "last"));
          }
        }
        let label = "«include»";
        if (r.type === "EXTEND") {
          notes.push(`(${notes.length + 1}) ${r.source_id} extiende ${r.target_id}: ${r.condition ?? "sin condición"}`);
          label = `«extend» (${notes.length})`;
        }
        edges.push(relEdge(`e${i++}`, r, label));
      }
    }
    for (const u of part) {
      if (!timeUcs.has(u.id_uc)) continue;
      const nid = `NOTE-${u.id_uc}`;
      extra.set(nid, nodeOf(nid, "note", "", { lines: ["Evento de tiempo:", ...wrap(timeText(u.id_uc) || "disparo periódico del sistema", 32)] }));
      edges.push(edgeOf(`e${i++}`, u.id_uc, nid, "anchor"));
    }
    nodes.push(...extra.values());
    if (notes.length) notes.unshift("Condiciones de «extend»:");
    return { file, title, direction: "RIGHT", routing: "POLYLINE", nodes, edges, groups: [{ title: system, members: part.map((u) => u.id_uc) }], notes };
  }

  // Una vista por área (partida si supera el máximo de casos).
  areas.forEach((area, ai) => {
    const areaUcs = ucs.filter((u) => u.area === area);
    const parts = chunk(areaUcs, LIMITS.maxUseCasesPerView);
    parts.forEach((part, pi) => {
      const suffix = parts.length > 1 ? ` (parte ${pi + 1} de ${parts.length})` : "";
      const name = `casos-de-uso/${String(ai + 1).padStart(2, "0")}-${slug(area)}${parts.length > 1 ? `-parte-${pi + 1}` : ""}.svg`;
      views.push(ucView(part, name, `Casos de uso, área ${area}${suffix}`));
    });
  });
  return views;
}

// --------------------------------------------------------------------------- //
// Vistas: arquitectura
// --------------------------------------------------------------------------- //

/**
 * SoaML 1.0.1, Participant: un diagrama por participante. La caja lleva «Participant» y el nombre en su
 * compartimento; los puertos van en el borde derecho, cada uno con su estereotipo y su tipo («Service» : Interfaz o
 * «Request» : Interfaz). Servicio basado en interfaz simple: el puerto «Service» provee la interfaz (bola) y el
 * «Request» la requiere (enchufe), dibujadas en diagonal desde el puerto. Hay un puerto por interfaz, no por contrato.
 */
export function participantsView(contracts, specs, svcName, groups) {
  const roleItf = new Map();
  for (const s of arr(specs)) for (const itf of arr(s.interfaces)) roleItf.set(`${s.contract_name}|${itf.role}`, itf.interface_name);
  const order = [...arr(groups).map((g) => g.group_id), "GATEWAY"];
  const ports = new Map();
  const entry = (p) => {
    if (!ports.has(p.id)) ports.set(p.id, { name: p.id === "GATEWAY" ? "Gateway" : svcName.get(p.id) ?? p.name, service: new Set(), request: new Set() });
    return ports.get(p.id);
  };
  for (const c of contracts) {
    const prov = arr(c.participants).find((p) => p.role === "provider");
    const cons = arr(c.participants).find((p) => p.role === "consumer");
    if (!prov) continue;
    // La interfaz del contrato es la del proveedor: la provee el proveedor y la requiere el consumidor.
    const itf = roleItf.get(`${c.name}|provider`) ?? `${svcName.get(prov.id) ?? prov.name}Provider`;
    entry(prov).service.add(itf);
    if (cons) entry(cons).request.add(itf);
  }
  const ids = [...ports.keys()].sort((a, b) => (order.indexOf(a) + 1 || 999) - (order.indexOf(b) + 1 || 999));
  return ids.map((id, k) => {
    const p = ports.get(id);
    const list = [...[...p.service].sort().map((itf) => ({ kind: "Service", itf })), ...[...p.request].sort().map((itf) => ({ kind: "Request", itf }))];
    const STEP = 92;
    const R = 8;
    const boxX = 20;
    const boxY = 40;
    const headH = 44;
    const boxW = Math.max(180, textW([p.name]) + 40);
    const boxH = headH + Math.max(1, list.length) * STEP;
    const out = [];
    out.push(`<rect class="box" x="${boxX}" y="${boxY}" width="${boxW}" height="${boxH}"/>`);
    out.push(`<text x="${boxX + boxW / 2}" y="${boxY + 17}" text-anchor="middle" class="small">«Participant»</text><text x="${boxX + boxW / 2}" y="${boxY + 33}" text-anchor="middle" class="title">${esc(p.name)}</text>`);
    out.push(`<line class="edge" x1="${boxX}" y1="${boxY + headH}" x2="${boxX + boxW}" y2="${boxY + headH}"/>`);
    let maxLabel = 0;
    list.forEach((port, i) => {
      const px = boxX + boxW;
      const py = boxY + headH + STEP / 2 + i * STEP;
      const ex = px + 36;
      out.push(`<rect class="box" x="${px - 6}" y="${py - 6}" width="12" height="12"/>`);
      if (port.kind === "Service") {
        // Bola (interfaz provista) arriba a la derecha.
        out.push(`<line class="edge" x1="${px + 6}" y1="${py - 4}" x2="${ex}" y2="${py - 28}"/><circle class="box" cx="${ex}" cy="${py - 28 - R}" r="${R}"/>`);
      } else {
        // Enchufe (interfaz requerida) abajo a la derecha, abierto hacia afuera.
        out.push(`<line class="edge" x1="${px + 6}" y1="${py + 4}" x2="${ex}" y2="${py + 28}"/><path class="edge" d="M${ex - R},${py + 28 + R} A${R},${R} 0 0 1 ${ex + R},${py + 28 + R}"/>`);
      }
      const lines = [`«${port.kind}»`, `: ${port.itf}`];
      maxLabel = Math.max(maxLabel, textW(lines));
      out.push(`<text x="${ex + 18}" y="${py - 2}" class="small">${esc(lines[0])}</text><text x="${ex + 18}" y="${py + 12}">${esc(lines[1])}</text>`);
    });
    const W = boxX + boxW + 36 + 18 + maxLabel + 24;
    const H = boxY + boxH + 24;
    const title = `SoaML: participante ${p.name}`;
    const svg = svgDoc({ width: W, height: H, title, body: `<text x="12" y="22" class="title">${esc(title)}</text>\n${out.join("\n")}` });
    return { file: `arquitectura/participantes/${String(k + 1).padStart(2, "0")}-${slug(p.name)}.svg`, title, svg, metrics: { nodes: 1, ports: list.length, edges: 0, crossings: 0, edges_over_nodes: 0, overlaps: 0, width: Math.round(W), height: Math.round(H) }, warnings: [] };
  });
}

/**
 * SoaML 1.0.1, ServiceContract: cada contrato como colaboración (elipse discontinua con «ServiceContract» y el nombre)
 * con sus roles dentro (`consumer`, `provider : <Interfaz>`) unidos por un conector. Todos en una grilla, en una vista
 * propia: es otro tipo de diagrama que el de clases de cada contrato. El consumidor sin callbacks queda como rol sin
 * tipo, porque su interfaz no tiene operaciones. Primero los contratos entre servicios y luego los públicos.
 */
export function serviceContractsView(specs, { columns = 3 } = {}) {
  const list = arr(specs)
    .slice()
    .sort((a, b) => Number(String(a.contract_name).startsWith("Gateway")) - Number(String(b.contract_name).startsWith("Gateway")) || String(a.contract_name).localeCompare(String(b.contract_name)));
  if (!list.length) return null;
  const nodes = list.map((sp) => {
    const role = (r) => {
      const itf = arr(sp.interfaces).find((i) => i.role === r);
      if (!itf) return null;
      return { label: r === "consumer" && !arr(itf.methods).length ? "consumer" : `${r} : ${itf.interface_name}` };
    };
    return nodeOf(`SC-${slug(sp.contract_name)}`, "servicecontract", sp.contract_name, { roles: [role("consumer"), role("provider")].filter(Boolean) });
  });
  const colW = Math.max(...nodes.map((n) => n.width)) + 24;
  const rowH = Math.max(...nodes.map((n) => n.height)) + 20;
  nodes.forEach((n, k) => {
    n.leaf = true;
    n.ax = 16 + (k % columns) * colW + (colW - 24 - n.width) / 2;
    n.ay = 40 + Math.floor(k / columns) * rowH;
  });
  const W = 16 + Math.min(columns, nodes.length) * colW;
  const H = 40 + Math.ceil(nodes.length / columns) * rowH + 8;
  const title = "SoaML: contratos de servicio";
  const svg = svgDoc({ width: W, height: H, title, body: `<text x="12" y="22" class="title">${esc(title)}</text>\n${nodes.map(drawNode).join("\n")}` });
  return { file: "arquitectura/03-soaml-contratos.svg", title, svg, metrics: { nodes: nodes.length, edges: 0, crossings: 0, edges_over_nodes: 0, overlaps: 0, width: Math.round(W), height: Math.round(H) }, warnings: [] };
}

export function architectureViews({ model, phase3, phase4, architecture, specs, sequence = null }, { notes = false } = {}) {
  const views = [];
  const groups = arr(phase3?.phase3_grouping);
  const ucById = new Map(arr(model?.use_cases).map((u) => [u.id_uc, u]));
  const groupOfUc = new Map();
  for (const g of groups) for (const u of arr(g.use_case_ids)) groupOfUc.set(u, g.group_id);
  const svcName = new Map(groups.map((g) => [g.group_id, g.service_name]));
  const contracts = arr(architecture?.service_architecture).map((c) => c.contract_service ?? c);
  const plan = architecture?.boundary_plan ?? null;
  const specByName = new Map(arr(specs).map((s) => [s.contract_name, s]));
  const methodCount = (name) => {
    const s = specByName.get(name);
    if (!s) return null;
    return arr(s.interfaces).filter((i) => i.role === "provider").reduce((n, i) => n + arr(i.methods).length, 0);
  };

  // Vista general: servicios, Gateway, externos y contratos.
  {
    const publicMethods = new Map();
    for (const c of contracts.filter((c) => c.kind === "public")) {
      const prov = arr(c.participants).find((p) => p.role === "provider");
      if (prov) publicMethods.set(prov.id, methodCount(c.name) ?? 0);
    }
    const nodes = groups.map((g) => nodeOf(g.group_id, "service", g.service_name, { subtitle: `${arr(g.use_case_ids).length} casos de uso${publicMethods.has(g.group_id) ? ` · ${publicMethods.get(g.group_id)} métodos públicos` : ""}` }));
    const edges = [];
    let i = 0;
    for (const c of contracts.filter((c) => c.kind !== "public")) {
      const cons = arr(c.participants).find((p) => p.role === "consumer");
      const prov = arr(c.participants).find((p) => p.role === "provider");
      if (!cons || !prov) continue;
      const m = methodCount(c.name);
      edges.push(edgeOf(`e${i++}`, cons.id === "GATEWAY" ? "GATEWAY" : cons.id, prov.id, "call", m === null ? null : `${m} ${m === 1 ? "método" : "métodos"}`));
    }
    for (const x of arr(plan?.external_systems)) nodes.push(nodeOf(x.external_system_id, "external", x.name, { lines: [...wrap(x.name, 24), "«sistema externo»"] }));
    for (const l of arr(plan?.links)) {
      if (!l.group_id || !l.external_system_id) continue;
      if (l.direction === "outbound") edges.push(edgeOf(`e${i++}`, l.group_id, l.external_system_id, "call", "salida"));
      else edges.push(edgeOf(`e${i++}`, l.external_system_id, l.group_id, "call", "entrada"));
    }
    const acts = arr(plan?.activations);
    if (acts.length) {
      nodes.push(nodeOf("TIMER", "external", "Temporizador", { lines: ["Temporizador", "«activación temporal»"] }));
      const per = new Map();
      for (const a of acts) per.set(a.group_id, (per.get(a.group_id) ?? 0) + 1);
      for (const [g, n] of per) edges.push(edgeOf(`e${i++}`, "TIMER", g, "call", `${n} ${n === 1 ? "activación" : "activaciones"}`));
    }
    views.push({ file: "arquitectura/00-resumen-dependencias.svg", title: "Resumen de dependencias entre servicios", direction: "DOWN", routing: "POLYLINE", nodes, edges, splittable: false, notes: [] });
  }

  // SoaML 1.0.1, ServicesArchitecture: participantes como partes y cada contrato como elipse discontinua unida a sus
  // participantes por líneas con el rol (consumer / provider). Los contratos públicos van en una vista aparte.
  const soaml = (kindFilter, file, title, note) => {
    const nodes = [];
    const edges = [];
    const used = new Set();
    let i = 0;
    for (const c of contracts.filter(kindFilter)) {
      const cons = arr(c.participants).find((p) => p.role === "consumer");
      const prov = arr(c.participants).find((p) => p.role === "provider");
      if (!cons || !prov) continue;
      const cid = `SC-${slug(c.name)}`;
      const cut = c.name.indexOf("To", 1);
      const contractLines = cut > 0 ? [`: ${c.name.slice(0, cut)}`, c.name.slice(cut)] : wrap(`: ${c.name}`, 26);
      nodes.push(nodeOf(cid, "contract", c.name, { lines: contractLines }));
      for (const p of [cons, prov]) {
        const pid = `P-${p.id}`;
        if (!used.has(pid)) {
          used.add(pid);
          const type = p.id === "GATEWAY" ? "Gateway" : svcName.get(p.id) ?? p.name;
          const part = type.replace(/Service$/, "");
          nodes.push(nodeOf(pid, "part", `${part.charAt(0).toLowerCase()}${part.slice(1)} : ${type}`));
        }
      }
      edges.push(edgeOf(`e${i++}`, `P-${cons.id}`, cid, "role", "consumer"));
      edges.push(edgeOf(`e${i++}`, cid, `P-${prov.id}`, "role", "provider"));
    }
    if (!nodes.length) return;
    views.push({ file, title, direction: "DOWN", routing: "POLYLINE", nodes, edges, splittable: false, groups: [{ title: "Arquitectura de servicios", stereotype: "«ServicesArchitecture»", kind: "collaboration", members: nodes.map((n) => n.id) }], notes: [] });
  };
  soaml((c) => c.kind !== "public", "arquitectura/01-soaml-arquitectura-de-servicios.svg", "SoaML: arquitectura de servicios (contratos entre servicios)", "Notación SoaML (ServicesArchitecture): cada elipse discontinua es un contrato de servicio y sus líneas indican el rol de cada participante. Además, cada servicio expone a los clientes externos un contrato público GatewayTo<Servicio>, que no se dibuja aquí: aparece como puerto «Service» en la vista 02 de participantes.");
  views.push(...participantsView(contracts, specs, svcName, groups));
  const serviceContracts = serviceContractsView(specs);
  if (serviceContracts) views.push(serviceContracts);

  // Una vista por servicio con notación de casos de uso UML: el servicio es el sujeto (marco) y sus casos van dentro;
  // «include» del base al incluido y «extend» del extensor al base, dibujados solo en el servicio dueño de la relación
  // (como en las vistas por área). Un caso de otro servicio aparece como referencia a la derecha.
  const assoc = arr(phase4?.phase4_associations);
  groups.forEach((g, gi) => {
    const own = arr(g.use_case_ids).filter((u) => ucById.has(u));
    const parts = chunk(own, LIMITS.maxUseCasesPerView);
    parts.forEach((part, pi) => {
      const inPart = new Set(part);
      const nodes = part.map((u) => nodeOf(u, "usecase", `${u} ${ucById.get(u).nombre}`));
      const title = parts.length > 1 ? `${g.service_name} (parte ${pi + 1} de ${parts.length})` : g.service_name;
      const refs = new Map();
      const ref = (uc) => {
        if (!inPart.has(uc) && !refs.has(uc)) {
          const other = svcName.get(groupOfUc.get(uc)) ?? groupOfUc.get(uc) ?? "otro servicio";
          refs.set(uc, pinned(nodeOf(uc, "ghost", uc, { lines: [...wrap(`${uc} ${ucById.get(uc)?.nombre ?? ""}`, 26), `(${other})`] }), "last"));
        }
      };
      const edges = [];
      const seen = new Set();
      let i = 0;
      for (const a of assoc) {
        // phase4: `source_uc` ejecuta a `target_uc`. Dueño UML: include → el base (source); extend → el extensor (target).
        const type = String(a.type).toUpperCase();
        if (type !== "INCLUDE" && type !== "EXTEND") continue;
        const r = type === "INCLUDE" ? { type, source_id: a.source_uc, target_id: a.target_uc } : { type, source_id: a.target_uc, target_id: a.source_uc };
        if (!inPart.has(r.source_id)) continue;
        const k = `${r.type}|${r.source_id}|${r.target_id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        ref(r.target_id);
        edges.push(relEdge(`e${i++}`, r, `«${type.toLowerCase()}»`));
      }
      nodes.push(...refs.values());
      const name = `arquitectura/servicios/${String(gi + 1).padStart(2, "0")}-${slug(g.service_name)}${parts.length > 1 ? `-parte-${pi + 1}` : ""}.svg`;
      views.push({ file: name, title: `Servicio ${title}: casos de uso`, direction: "RIGHT", routing: "POLYLINE", nodes, edges, groups: [{ title, members: part, kind: "service" }], notes: [] });
    });
  });

  // Diagramas de secuencia (Fase 8), dibujados desde la estructura JSON que persiste el agente.
  if (arr(sequence?.sequences).length) views.push(...sequenceViews(sequence.sequences, { notes }));

  // Un diagrama de clases por contrato especificado.
  arr(specs)
    .slice()
    .sort((a, b) => String(a.contract_name).localeCompare(String(b.contract_name)))
    .forEach((s) => {
      const nodes = [];
      const ids = new Set();
      const enums = new Set(arr(s.enums).map((en) => en.enum_id));
      for (const itf of arr(s.interfaces)) {
        const members = arr(itf.methods).map((m) => `+ ${m.name}(${arr(m.parameters).map((p) => `${p.name}: ${p.type}`).join(", ")}): ${m.return_type ?? "void"}`);
        // Interfaz del consumidor sin métodos (sin callbacks): no se dibuja vacía; va el servicio consumidor, que usa
        // la interfaz del proveedor (dependencia «use», notación UML de interfaz requerida).
        if (itf.role !== "provider" && !members.length) nodes.push(nodeOf(itf.interface_id, "participant", itf.service_name ?? itf.interface_name));
        else nodes.push(nodeOf(itf.interface_id, "class", itf.interface_name, { stereotypes: ["interface", itf.role === "provider" ? "Provider" : "Consumer"], members }));
        ids.add(itf.interface_id);
      }
      for (const d of arr(s.dtos)) {
        nodes.push(nodeOf(d.dto_id, "class", d.name, { stereotypes: ["dataType"], members: arr(d.fields).map((f) => `+ ${f.name}: ${f.type}`) }));
        ids.add(d.dto_id);
      }
      for (const en of arr(s.enums)) {
        // Sin línea hacia la enumeración: se dispone a la derecha, junto a los DTO que la usan como tipo.
        nodes.push(pinned(nodeOf(en.enum_id, "class", en.name, { stereotypes: ["enumeration"], members: arr(en.values) }), "last"));
        ids.add(en.enum_id);
      }
      // El tipo de un atributo ya nombra la enumeración: no se dibuja una línea «typed by» hacia ella.
      const edges = arr(s.relationships)
        .filter((r) => ids.has(r.source_id) && ids.has(r.target_id) && r.source_id !== r.target_id && !(r.type === "ASSOCIATION" && enums.has(r.target_id)))
        .map((r, i) => edgeOf(`e${i}`, r.source_id, r.target_id, r.type, r.type === "DEPENDENCY" ? "«use»" : r.label ?? null));
      views.push({ file: `arquitectura/contratos/${slug(s.contract_name)}.svg`, title: `Contrato ${s.contract_name}`, direction: "RIGHT", nodes, edges, splittable: false, notes: [] });
    });
  return views;
}

// --------------------------------------------------------------------------- //
// Orquestación
// --------------------------------------------------------------------------- //

export async function render(views, outDir) {
  const report = [];
  for (const v of views) {
    if (v.svg) {
      if (outDir) {
        const path = join(outDir, v.file);
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, v.svg);
      }
      report.push({ file: v.file, title: v.title, ...v.metrics, warnings: v.warnings ?? [] });
      continue;
    }
    const g = await layout(v);
    const m = measure(g, v);
    const warnings = [];
    if (m.crossings > LIMITS.warnCrossings) warnings.push(`${m.crossings} cruces de líneas (umbral ${LIMITS.warnCrossings})`);
    if (m.nodes > LIMITS.warnNodes) warnings.push(`${m.nodes} nodos (umbral ${LIMITS.warnNodes})`);
    if (m.overlaps) warnings.push(`${m.overlaps} superposiciones de nodos`);
    if (m.edges_over_nodes) warnings.push(`${m.edges_over_nodes} líneas pasan sobre otra figura`);
    if (outDir) {
      const path = join(outDir, v.file);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, toSvg(g, v));
    }
    report.push({ file: v.file, title: v.title, ...m, warnings });
  }
  return report;
}

function runMongo(expr) {
  const out = execFileSync(
    "docker",
    ["exec", "-i", MONGO.container, "mongosh", "-u", MONGO.user, "-p", MONGO.pass, "--authenticationDatabase", MONGO.authDb, MONGO.db, "--quiet", "--eval", `print(EJSON.stringify(${expr}))`],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
  );
  const t = out.trim();
  return t ? JSON.parse(t) : null;
}

function loadProject(projectId) {
  const pid = JSON.stringify(projectId);
  const one = (c, q = "{}") => runMongo(`db.getCollection("${c}").findOne(Object.assign({ project_id: ${pid} }, ${q}), { _id: 0, diagram: 0, diagram_plantuml: 0 })`);
  return {
    model: one("use_case_model"),
    phase3: one("components_derivation", `{ module: "architecture", phase: 3 }`),
    phase4: one("components_derivation", `{ module: "architecture", phase: 4 }`),
    architecture: one("service_architecture"),
    specs: runMongo(`db.getCollection("service_contract_specifications").find({ project_id: ${pid} }, { _id: 0, diagram: 0 }).toArray()`) ?? [],
    sequence: runMongo(`db.getCollection("sequence_diagrams").findOne({ project_id: ${pid}, module: "architecture" }, { _id: 0, sequences: 1 })`),
    ucSpecs: runMongo(`db.getCollection("use_case_specification").find({ project_id: ${pid} }, { _id: 0, id_uc: 1, triggers: 1 }).toArray()`) ?? [],
  };
}

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  if (i >= 0) {
    const v = process.argv[i + 1];
    return v !== undefined && !v.startsWith("--") ? v : true;
  }
  return fallback;
}

async function main() {
  const which = arg("--views", "todo");
  const out = arg("--out");
  const input = arg("--input");
  const projectId = arg("--project");
  if (!["casos-de-uso", "arquitectura", "todo"].includes(which) || !out || out === true || (!input && (!projectId || projectId === true))) {
    console.error("Uso: --project <ID> | --input fixture.json  --views casos-de-uso|arquitectura|todo  --out <carpeta>");
    process.exit(2);
  }
  const data = input ? JSON.parse(readFileSync(input, "utf8")) : loadProject(projectId);
  const errors = [];
  if (!data.model) errors.push("No hay modelo de casos de uso.");
  const views = [];
  if (!errors.length && (which === "casos-de-uso" || which === "todo")) views.push(...useCaseViews(data.model, data.ucSpecs));
  if (!errors.length && (which === "arquitectura" || which === "todo")) {
    if (!data.phase3) errors.push("No hay Fase 3 (agrupación): la vista de arquitectura necesita los servicios.");
    else views.push(...architectureViews(data, { notes: arg("--notas") === true }));
  }
  const report = errors.length ? [] : await render(views, out);
  const summary = { ok: errors.length === 0, out, views: report.length, with_warnings: report.filter((r) => r.warnings.length).length, errors, report };
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `informe-vistas-${which}.json`), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ ok: summary.ok, out, views: summary.views, with_warnings: summary.with_warnings, errors }, null, 2));
  process.exit(summary.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
