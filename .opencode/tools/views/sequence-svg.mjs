/**
 * views/sequence-svg.mjs
 *
 * Dibuja en SVG los diagramas de secuencia de la Fase 8 desde la estructura JSON que persiste `d-sequence-modeler`
 * (`sequence_diagrams.sequences`, validada por `validate-sequences` y `validate-service-specifications`).
 *
 * Notación UML 2.5.1 (cap. 17, Interactions):
 *   - marco de interacción con la etiqueta `sd <caso>`;
 *   - líneas de vida: cabecera rectangular y línea discontinua vertical;
 *   - mensaje síncrono: línea continua con punta rellena; asíncrono: punta abierta; respuesta: discontinua con
 *     punta abierta;
 *   - especificación de ejecución como barra sobre la línea de vida: empieza con cada mensaje síncrono recibido y
 *     termina con la respuesta de ese participante (se deduce, el JSON no la declara);
 *   - fragmentos combinados (opt, alt, loop, break, par, critical) como marco con el operador en un pentágono, la
 *     guarda entre corchetes y los operandos separados por una línea discontinua;
 *   - notas con la esquina doblada, solo con `notes: true` (opción `--notas` de render-views): en UML son comentarios
 *     opcionales y, por defecto, el diagrama muestra solo mensajes y fragmentos.
 * Los pasos con un tipo desconocido no se dibujan y se cuentan en `unparsed` del informe.
 */

import { esc, LINE_H, slug, svgDoc, textW, wrap } from "./svg-common.mjs";

const arr = (v) => (Array.isArray(v) ? v : []);

/** Convierte una secuencia JSON en la lista plana de elementos que dibuja `layoutSequence`. */
export function toDrawing(seq, { notes = false } = {}) {
  // Solo el título: la lista de contratos no es notación UML y queda en el JSON (trazabilidad).
  const out = { title: `${seq?.use_case_id ?? "?"} — ${seq?.title ?? ""}`, participants: [], items: [], unparsed: [], omittedNotes: 0 };
  const known = new Map();
  const ensure = (alias, name = alias) => {
    if (!known.has(alias)) {
      known.set(alias, { alias, name });
      out.participants.push(known.get(alias));
    }
    return alias;
  };
  for (const p of arr(seq?.participants)) ensure(p.alias, p.name ?? p.alias);
  const open = new Map();
  const walk = (steps) => {
    for (const st of arr(steps)) {
      if (st?.type === "message") {
        const from = ensure(st.from);
        const to = ensure(st.to);
        out.items.push({ type: "message", from, to, kind: st.kind, label: String(st.label ?? "") });
        if (st.kind === "sync" && from !== to) {
          out.items.push({ type: "activate", who: to });
          open.set(to, (open.get(to) ?? 0) + 1);
        } else if (st.kind === "reply" && open.get(from)) {
          out.items.push({ type: "deactivate", who: from });
          open.set(from, open.get(from) - 1);
        }
      } else if (st?.type === "note") {
        // En UML las notas son comentarios opcionales: por defecto no se dibujan (quedan en el JSON); `notes: true` las muestra.
        if (notes) out.items.push({ type: "note", position: "over", over: arr(st.over).map((a) => ensure(a)), text: String(st.text ?? "") });
        else out.omittedNotes += 1;
      } else if (st?.type === "fragment") {
        arr(st.operands).forEach((o, k) => {
          out.items.push(k === 0 ? { type: "fragment", op: st.operator, guard: String(o?.guard ?? "") } : { type: "else", guard: String(o?.guard ?? "") });
          walk(o?.steps);
        });
        out.items.push({ type: "end" });
      } else out.unparsed.push(JSON.stringify(st));
    }
  };
  walk(seq?.steps);
  return out;
}

// --------------------------------------------------------------------------- //
// Disposición y dibujo
// --------------------------------------------------------------------------- //

const HEAD_H = 44;
const BAR_W = 10;
const MSG_WRAP = 52;
const NOTE_WRAP = 46;
const GUARD_WRAP = 64;

/** Etiqueta del mensaje partida en líneas: si la firma es larga, el nombre del método con "(" va en la primera. */
function messageLines(label) {
  if (!label) return [];
  if (label.length <= MSG_WRAP) return [label];
  const cut = label.indexOf("(");
  if (cut > 0 && cut < label.length - 1) return [label.slice(0, cut + 1), ...wrap(label.slice(cut + 1), MSG_WRAP)];
  return wrap(label, MSG_WRAP);
}

/** Calcula las posiciones de todo el diagrama y devuelve el SVG y sus métricas. */
export function layoutSequence(seq) {
  const parts = seq.participants;
  const col = new Map(parts.map((p, i) => [p.alias, i]));
  const heads = parts.map((p) => {
    const lines = wrap(p.name, 26);
    return { lines, w: Math.max(textW(lines) + 24, 110) };
  });

  // Separación horizontal: cabeceras, etiquetas de mensajes y llamadas a sí mismo.
  const gaps = parts.slice(1).map((_, i) => (heads[i].w + heads[i + 1].w) / 2 + 40);
  const selfNeed = new Array(parts.length).fill(0);
  const spans = [];
  for (const it of seq.items) {
    if (it.type !== "message") continue;
    const a = col.get(it.from);
    const b = col.get(it.to);
    const w = textW(messageLines(it.label).length ? messageLines(it.label) : [""]) + 40;
    if (a === b) selfNeed[a] = Math.max(selfNeed[a], w + 30);
    else spans.push({ lo: Math.min(a, b), hi: Math.max(a, b), w });
  }
  spans.sort((x, y) => x.hi - x.lo - (y.hi - y.lo));
  for (const s of spans) {
    let have = 0;
    for (let k = s.lo; k < s.hi; k++) have += gaps[k];
    if (have < s.w) for (let k = s.lo; k < s.hi; k++) gaps[k] += (s.w - have) / (s.hi - s.lo);
  }
  for (let k = 0; k < gaps.length; k++) gaps[k] = Math.max(gaps[k], selfNeed[k]);
  const xs = [];
  let x = 40 + heads[0]?.w / 2 || 100;
  parts.forEach((_, i) => {
    xs.push(x);
    x += gaps[i] ?? 0;
  });
  const cx = (alias) => xs[col.get(alias)];

  // Ancho aproximado del contenido, para partir el título y la trazabilidad a esa medida.
  const contentW = Math.max(...xs.map((v, i) => v + heads[i].w / 2), ...xs.map((v, i) => v + selfNeed[i])) + 40;
  const chars = Math.max(80, Math.floor((contentW - 28) / 6.4));
  const titleLines = seq.title ? wrap(seq.title.split("[")[0].trim(), Math.floor(chars * 0.85)) : [];
  const traceText = seq.title.includes("[") ? seq.title.slice(seq.title.indexOf("[") + 1).replace(/\]\s*$/, "") : "";
  const traceLines = traceText ? wrap(traceText, chars) : [];

  // Recorrido vertical.
  const top = 34 + (titleLines.length + traceLines.length) * LINE_H;
  const headH = Math.max(HEAD_H, ...heads.map((h) => h.lines.length * LINE_H + 16));
  let y = top + headH + 24;
  const drawn = [];
  const bars = [];
  const open = new Map(parts.map((p) => [p.alias, []]));
  const frames = [];
  const stack = [];
  let lastArrowY = null;
  const extend = (lo, hi) => {
    for (const f of stack) {
      f.lo = Math.min(f.lo, lo);
      f.hi = Math.max(f.hi, hi);
    }
  };

  for (const it of seq.items) {
    if (it.type === "message") {
      const lines = messageLines(it.label);
      if (it.from === it.to) {
        const x0 = cx(it.from);
        const h = Math.max(lines.length * LINE_H, LINE_H) + 4;
        drawn.push({ ...it, kind2: "self", x0, y: y + 4, lines, h });
        extend(x0, x0 + 44 + textW(lines.length ? lines : [""]));
        lastArrowY = y + 4 + 18;
        y += h + 30;
      } else {
        y += lines.length * LINE_H;
        const xa = cx(it.from);
        const xb = cx(it.to);
        drawn.push({ ...it, kind2: "line", xa, xb, y: y + 4, lines });
        const mid = (xa + xb) / 2;
        const half = textW(lines.length ? lines : [""]) / 2;
        extend(Math.min(xa, xb, mid - half), Math.max(xa, xb, mid + half));
        lastArrowY = y + 4;
        y += 22;
      }
    } else if (it.type === "activate") {
      open.get(it.who).push({ y0: lastArrowY ?? y, level: open.get(it.who).length });
    } else if (it.type === "deactivate") {
      const b = open.get(it.who).pop();
      if (b) bars.push({ who: it.who, ...b, y1: Math.max(lastArrowY ?? y, b.y0 + 12) });
    } else if (it.type === "note") {
      const lines = wrap(it.text, NOTE_WRAP);
      const w = textW(lines) + 18;
      const h = lines.length * LINE_H + 10;
      const xsOver = it.over.map(cx);
      let left;
      if (it.position === "left of") left = Math.min(...xsOver) - w - 14;
      else if (it.position === "right of") left = Math.max(...xsOver) + 14;
      else {
        const lo = Math.min(...xsOver);
        const hi = Math.max(...xsOver);
        const width = Math.max(w, hi - lo + 40);
        left = (lo + hi) / 2 - width / 2;
        drawn.push({ type: "note", x: left, y, w: width, h, lines });
        extend(left, left + width);
        y += h + 10;
        continue;
      }
      drawn.push({ type: "note", x: left, y, w, h, lines });
      extend(left, left + w);
      y += h + 10;
    } else if (it.type === "fragment") {
      const guard = it.guard ? wrap(it.guard.startsWith("[") ? it.guard : `[${it.guard}]`, GUARD_WRAP) : [];
      const opW = textW([it.op]) + 22;
      const f = { op: it.op, guard, y0: y, lo: Infinity, hi: -Infinity, opW, separators: [], depth: stack.length };
      stack.push(f);
      y += Math.max(1, guard.length) * LINE_H + 16;
    } else if (it.type === "else") {
      const f = stack[stack.length - 1];
      if (!f) continue;
      const guard = it.guard ? wrap(it.guard.startsWith("[") ? it.guard : `[${it.guard}]`, GUARD_WRAP) : [];
      y += 4;
      f.separators.push({ y, guard });
      y += Math.max(1, guard.length) * LINE_H + 10;
    } else if (it.type === "end") {
      const f = stack.pop();
      if (!f) continue;
      y += 4;
      f.y1 = y;
      if (!Number.isFinite(f.lo)) {
        f.lo = xs[0] ?? 40;
        f.hi = f.lo + 120;
      }
      const guardW = Math.max(0, ...[f.guard, ...f.separators.map((s) => s.guard)].map((g) => (g.length ? textW(g) : 0)));
      f.x = f.lo - 16;
      f.w = Math.max(f.hi + 16 - f.x, f.opW + 14 + guardW + 12);
      frames.push(f);
      extend(f.x - 10, f.x + f.w + 10);
      y += 12;
    }
  }
  // Barras sin cerrar: hasta el final.
  for (const [who, list] of open) for (const b of list) bars.push({ who, ...b, y1: y - 10 });
  const bottom = y + 10;

  const barAt = (who, yy) => bars.filter((b) => b.who === who && yy >= b.y0 - 0.5 && yy <= b.y1 + 0.5).reduce((m, b) => Math.max(m, b.level + 1), 0);
  const edgeX = (who, yy, toward) => {
    const lv = barAt(who, yy);
    if (!lv) return cx(who);
    const shift = (lv - 1) * (BAR_W / 2);
    return toward > 0 ? cx(who) + shift + BAR_W / 2 : cx(who) + shift - BAR_W / 2;
  };

  // Extensión total.
  const allX = [
    ...xs.map((v, i) => v - heads[i].w / 2),
    ...xs.map((v, i) => v + heads[i].w / 2),
    ...drawn.flatMap((d) => (d.type === "note" ? [d.x, d.x + d.w] : d.kind2 === "self" ? [d.x0, d.x0 + 44 + textW(d.lines.length ? d.lines : [""])] : [])),
    ...frames.flatMap((f) => [f.x, f.x + f.w]),
  ];
  const minX = Math.min(0, ...allX.map((v) => v - 24));
  const maxX = Math.max(...allX.map((v) => v + 24), 40 + textW(titleLines.length ? titleLines : [""]), 40 + textW(traceLines.length ? traceLines : [""]));
  const width = maxX - minX;
  const height = bottom + 24;

  // Dibujo.
  const out = [];
  const sdX = minX + 10;
  const sdY = top - 6;
  const sdLabel = `sd ${seq.title.split(/\s+—\s+|\s+-\s+|\s*\[/)[0] || "interacción"}`;
  const sdW = textW([sdLabel]) + 24;
  out.push(titleLines.map((l, i) => `<text x="${minX + 14}" y="${22 + i * LINE_H}" class="title">${esc(l)}</text>`).join(""));
  out.push(traceLines.map((l, i) => `<text x="${minX + 14}" y="${22 + (titleLines.length + i) * LINE_H}" class="small">${esc(l)}</text>`).join(""));
  out.push(`<rect class="frame" x="${sdX}" y="${sdY}" width="${width - 20}" height="${bottom - sdY + 8}"/>`);
  out.push(`<path class="box" d="M${sdX},${sdY} L${sdX + sdW},${sdY} L${sdX + sdW},${sdY + 14} L${sdX + sdW - 8},${sdY + 22} L${sdX},${sdY + 22} Z"/><text x="${sdX + 8}" y="${sdY + 15}" class="title">${esc(sdLabel)}</text>`);
  parts.forEach((p, i) => {
    const h = heads[i];
    const x0 = xs[i] - h.w / 2;
    const y0 = top + 18;
    out.push(`<line class="edge dashed" x1="${xs[i]}" y1="${y0 + headH}" x2="${xs[i]}" y2="${bottom}"/>`);
    out.push(`<rect class="box" x="${x0}" y="${y0}" width="${h.w}" height="${headH}"/>`);
    const ty = y0 + headH / 2 - ((h.lines.length - 1) * LINE_H) / 2 + 4;
    out.push(h.lines.map((l, k) => `<text x="${xs[i]}" y="${ty + k * LINE_H}" text-anchor="middle">${esc(l)}</text>`).join(""));
  });
  const guards = [];
  for (const f of frames.sort((a, b) => a.depth - b.depth)) {
    out.push(`<rect class="frame" x="${f.x}" y="${f.y0}" width="${f.w}" height="${f.y1 - f.y0}"/>`);
    out.push(`<path class="box" d="M${f.x},${f.y0} L${f.x + f.opW},${f.y0} L${f.x + f.opW},${f.y0 + 12} L${f.x + f.opW - 7},${f.y0 + 19} L${f.x},${f.y0 + 19} Z"/><text x="${f.x + 7}" y="${f.y0 + 14}" class="title">${esc(f.op)}</text>`);
    guards.push(...f.guard.map((l, k) => [f.x + f.opW + 10, f.y0 + 14 + k * LINE_H, l]));
    for (const s of f.separators) {
      out.push(`<line class="edge dashed" x1="${f.x}" y1="${s.y}" x2="${f.x + f.w}" y2="${s.y}"/>`);
      guards.push(...s.guard.map((l, k) => [f.x + 10, s.y + 14 + k * LINE_H, l]));
    }
  }
  for (const b of bars) {
    const x0 = cx(b.who) - BAR_W / 2 + b.level * (BAR_W / 2);
    out.push(`<rect class="activation" x="${x0}" y="${b.y0}" width="${BAR_W}" height="${Math.max(b.y1 - b.y0, 8)}"/>`);
  }
  for (const d of drawn) {
    if (d.type === "note") {
      const fold = 9;
      out.push(`<path class="box" d="M${d.x},${d.y} L${d.x + d.w - fold},${d.y} L${d.x + d.w},${d.y + fold} L${d.x + d.w},${d.y + d.h} L${d.x},${d.y + d.h} Z"/><path class="edge" d="M${d.x + d.w - fold},${d.y} L${d.x + d.w - fold},${d.y + fold} L${d.x + d.w},${d.y + fold}"/>`);
      out.push(d.lines.map((l, k) => `<text x="${d.x + 9}" y="${d.y + 16 + k * LINE_H}" class="small">${esc(l)}</text>`).join(""));
      continue;
    }
    const cls = d.kind === "reply" ? "edge dashed" : "edge";
    const marker = d.kind === "sync" ? "arrow" : "open";
    if (d.kind2 === "self") {
      const x0 = edgeX(d.from, d.y, 1);
      const y0 = d.y + Math.max(d.lines.length, 1) * LINE_H - 8;
      out.push(`<path class="${cls}" d="M${x0},${y0} L${x0 + 34},${y0} L${x0 + 34},${y0 + 18} L${edgeX(d.from, y0 + 18, 1)},${y0 + 18}" marker-end="url(#${marker})"/>`);
      out.push(d.lines.map((l, k) => `<text x="${x0 + 40}" y="${d.y + 4 + k * LINE_H}" class="elabel">${esc(l)}</text>`).join(""));
      continue;
    }
    const dir = Math.sign(d.xb - d.xa);
    const x1 = edgeX(d.from, d.y, dir);
    const x2 = edgeX(d.to, d.y, -dir);
    out.push(`<line class="${cls}" x1="${x1}" y1="${d.y}" x2="${x2}" y2="${d.y}" marker-end="url(#${marker})"/>`);
    const mid = (d.xa + d.xb) / 2;
    const n = d.lines.length;
    out.push(d.lines.map((l, k) => {
      const ty = d.y - 6 - (n - 1 - k) * LINE_H;
      const w = textW([l]) * 0.9;
      return `<rect class="elabelbg" x="${mid - w / 2 - 3}" y="${ty - 11}" width="${w + 6}" height="${LINE_H - 2}"/><text x="${mid}" y="${ty}" text-anchor="middle" class="elabel">${esc(l)}</text>`;
    }).join(""));
  }
  // Las guardas van encima de las líneas de vida, con fondo blanco para que se lean.
  out.push(guards.map(([gx, gy, l]) => `<rect class="elabelbg" x="${gx - 3}" y="${gy - 12}" width="${textW([l]) + 6}" height="${LINE_H}"/><text x="${gx}" y="${gy}">${esc(l)}</text>`).join(""));
  const svg = svgDoc({ width, height, minX, minY: 0, title: seq.title || "Diagrama de secuencia", body: out.join("\n") });
  const metrics = {
    nodes: parts.length,
    edges: drawn.filter((d) => d.type === "message").length,
    crossings: 0,
    edges_over_nodes: 0,
    overlaps: 0,
    notes: drawn.filter((d) => d.type === "note").length,
    fragments: frames.length,
    unparsed: seq.unparsed.length,
    width: Math.round(width),
    height: Math.round(height),
  };
  return { svg, metrics };
}

/** Una vista por secuencia, con nombre de archivo estable a partir del caso y su título. */
export function sequenceViews(sequences, { notes = false } = {}) {
  return arr(sequences).map((seq, i) => {
    const head = [seq?.use_case_id, seq?.title].filter(Boolean).join(" — ");
    const drawing = toDrawing(seq, { notes });
    const { svg, metrics } = layoutSequence(drawing);
    const warnings = [];
    if (drawing.unparsed.length) warnings.push(`${drawing.unparsed.length} pasos sin dibujar: ${drawing.unparsed.slice(0, 3).join(" | ")}`);
    if (!drawing.participants.length) warnings.push("secuencia sin líneas de vida");
    return { file: `arquitectura/secuencias/${slug(head) || `secuencia-${i + 1}`}.svg`, title: head ? `Secuencia ${head}` : `Secuencia ${i + 1}`, svg, metrics, warnings };
  });
}
