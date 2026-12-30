/**
 * architecture/sequence-steps.mjs
 *
 * Recorrido de la estructura JSON de los diagramas de secuencia (`sequence_diagrams.sequences`), compartido por los
 * validadores y por el dibujo. Un paso es un mensaje, una nota o un fragmento combinado con operandos anidados.
 */

export const MESSAGE_KINDS = ["sync", "async", "reply"];
export const OPERATORS = ["opt", "alt", "loop", "break", "par", "critical"];
export const GUARDED = ["opt", "alt", "loop", "break"];

const arr = (v) => (Array.isArray(v) ? v : []);

/** Mensajes y notas en orden de lectura, entrando en los operandos de los fragmentos. */
export function flattenSteps(steps, out = []) {
  for (const s of arr(steps)) {
    if (s?.type === "fragment") for (const o of arr(s.operands)) flattenSteps(o?.steps, out);
    else out.push(s);
  }
  return out;
}

export const messagesOf = (seq) => flattenSteps(seq?.steps).filter((s) => s?.type === "message");

/** Mensajes con los operadores de los fragmentos que los contienen (`operators`, de afuera hacia adentro). */
export function messagesInContext(steps, operators = [], out = []) {
  for (const s of arr(steps)) {
    if (s?.type === "fragment") for (const o of arr(s.operands)) messagesInContext(o?.steps, [...operators, s.operator], out);
    else if (s?.type === "message") out.push({ ...s, operators });
  }
  return out;
}
