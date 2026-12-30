#!/usr/bin/env node
/**
 * Comprueba que cada agente de `.opencode/agents/` cumple `PLANTILLA-DE-AGENTES.md` (D-020).
 * Determinista, sin LLM. Salida: una linea por problema; codigo 1 si hay errores (las advertencias no fallan).
 * Uso: node .opencode/tools/agents/check-agents.mjs [directorio_de_agentes]
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SECCIONES = [
  ["Rol", /^rol\b/],
  ["Contexto y entradas", /^contexto y entradas/],
  ["Proceso", /^proceso/],
  ["Formato de salida", /^formato de salida/],
  ["Reglas obligatorias", /^reglas obligatorias/],
];
const OBLIGATORIOS = ["description", "mode", "permission", "temperature", "steps"];
const AGENTE_CON_MODELO = "orquestador";

/** Encabezados de primer nivel fuera de los bloques de codigo. */
export function encabezadosNivel1(cuerpo) {
  const out = [];
  let cerca = false;
  for (const linea of cuerpo.split("\n")) {
    if (linea.trimStart().startsWith("```")) { cerca = !cerca; continue; }
    if (!cerca) { const m = linea.match(/^# (.+)$/); if (m) out.push(m[1].trim()); }
  }
  return out;
}

/** Devuelve { errores, avisos } de un agente. */
export function revisarAgente(nombre, texto) {
  const errores = [], avisos = [];
  const m = texto.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return { errores: ["sin frontmatter"], avisos };
  const [, fm, cuerpo] = m;
  const claves = new Set([...fm.matchAll(/^([a-z_]+):/gm)].map((x) => x[1]));
  for (const c of OBLIGATORIOS) if (!claves.has(c)) errores.push(`falta \`${c}\` en el frontmatter`);
  const pasos = fm.match(/^steps:\s*(\d+)\s*$/m);
  if (claves.has("steps") && (!pasos || Number(pasos[1]) < 5)) errores.push("`steps` debe ser un entero de al menos 5");
  if (claves.has("skills")) errores.push("`skills:` no se usa (D-020)");
  if (claves.has("model") && nombre !== AGENTE_CON_MODELO) errores.push("`model` solo va en el orquestador general (hereda del padre)");
  if (/^  bash: allow\s*$/m.test(fm)) avisos.push("`bash: allow` sin patrones (D-020)");
  for (const clave of ["bash", "read", "task"]) {
    const bloque = fm.match(new RegExp(`^  ${clave}:\\n((?:    .*\\n?)+)`, "m"));
    if (!bloque) continue;
    const reglas = bloque[1].split("\n").filter((l) => l.trim());
    if (reglas.some((l) => /^\s*"\*": deny\s*$/.test(l)) && !/^\s*"\*": deny\s*$/.test(reglas[0])) {
      errores.push(`en \`${clave}\` el \`"*": deny\` debe ir primero (gana la ultima regla que coincide; al final oculta la herramienta)`);
    }
  }
  const enc = encabezadosNivel1(cuerpo);
  let i = 0;
  for (const [nombreSeccion, re] of SECCIONES) {
    const j = enc.findIndex((h, k) => k >= i && re.test(h.toLowerCase()));
    if (j < 0) { errores.push(`falta la seccion \`# ${nombreSeccion}\` o esta fuera de orden`); continue; }
    i = j + 1;
  }
  if (enc.length !== SECCIONES.length) errores.push(`hay ${enc.length} secciones de primer nivel (deben ser ${SECCIONES.length}): ${enc.join(" | ")}`);
  return { errores, avisos };
}

function main() {
  const aqui = dirname(fileURLToPath(import.meta.url));
  const dir = resolve(process.argv[2] || join(aqui, "..", "..", "agents"));
  let nErr = 0, nAv = 0, n = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".md")).sort()) {
    const nombre = f.slice(0, -3);
    const { errores, avisos } = revisarAgente(nombre, readFileSync(join(dir, f), "utf8"));
    n++; nErr += errores.length; nAv += avisos.length;
    for (const e of errores) console.log(`ERROR  ${nombre}: ${e}`);
    for (const a of avisos) console.log(`AVISO  ${nombre}: ${a}`);
  }
  console.log(`${n} agentes, ${nErr} errores, ${nAv} avisos`);
  process.exit(nErr ? 1 : 0);
}
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
