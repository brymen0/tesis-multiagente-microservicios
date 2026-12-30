/**
 * views/svg-common.mjs
 *
 * Piezas comunes de los dibujos SVG (texto, estilo y puntas de flecha), compartidas por render-views.mjs y
 * sequence-svg.mjs para que todas las vistas se vean iguales.
 */

export const FONT = 12;
export const CHAR_W = 0.6 * FONT;
export const LINE_H = 16;
export const arr = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

export function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Parte un texto en líneas de como máximo `max` caracteres, sin cortar palabras salvo que una sola no quepa. */
export function wrap(text, max = 26) {
  const words = String(text ?? "").split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= max) cur += " " + w;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines.flatMap((l) => (l.length > max * 1.6 ? l.match(new RegExp(`.{1,${max}}`, "g")) : [l])) : [""];
}

export function slug(s) {
  return String(s ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "vista";
}

export const textW = (lines) => Math.max(...lines.map((l) => l.length)) * CHAR_W;

export const STYLE = `
  text { font-family: 'DejaVu Sans', Arial, sans-serif; font-size: ${FONT}px; fill: #111; }
  .title { font-weight: bold; }
  .small { font-size: 10.5px; fill: #333; }
  .box { fill: #ffffff; stroke: #222; stroke-width: 1.2; }
  .boundary { fill: #fafafa; stroke: #555; stroke-width: 1.2; stroke-dasharray: 6 4; }
  .service { fill: #f2f2f2; stroke: #222; stroke-width: 1.4; }
  .sc { fill: #ffffff; stroke: #333; stroke-width: 1.2; stroke-dasharray: 6 4; }
  .ghost { fill: #ffffff; stroke: #888; stroke-width: 1; stroke-dasharray: 4 3; }
  .ext { fill: #ffffff; stroke: #222; stroke-width: 1.2; stroke-dasharray: 2 2; }
  .edge { fill: none; stroke: #333; stroke-width: 1.1; }
  .dashed { stroke-dasharray: 5 4; }
  .frame { fill: none; stroke: #444; stroke-width: 1.1; }
  .activation { fill: #f2f2f2; stroke: #222; stroke-width: 1; }
  .elabel { font-size: 10.5px; fill: #222; }
  .elabelbg { fill: #ffffff; opacity: 0.9; }`;

export const DEFS = `
  <marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#333"/></marker>
  <marker id="open" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="9" markerHeight="9" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10" fill="none" stroke="#333" stroke-width="1.3"/></marker>
  <marker id="triangle" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="10" markerHeight="10" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#fff" stroke="#333" stroke-width="1.2"/></marker>`;

/** Documento SVG completo con fondo blanco, título y estilo común. */
export function svgDoc({ width, height, minX = 0, minY = 0, title, body }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(width)}" height="${Math.ceil(height)}" viewBox="${minX} ${minY} ${Math.ceil(width)} ${Math.ceil(height)}">
<title>${esc(title)}</title>
<style>${STYLE}</style>
<defs>${DEFS}</defs>
<rect x="${minX}" y="${minY}" width="${Math.ceil(width)}" height="${Math.ceil(height)}" fill="#ffffff"/>
${body}
</svg>
`;
}
