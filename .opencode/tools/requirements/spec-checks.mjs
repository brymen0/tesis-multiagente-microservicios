/**
 * requirements/spec-checks.mjs
 *
 * Comprobaciones estructurales de las especificaciones de casos de uso (A3, BIT-221). Solo lectura.
 *
 * `unbranchedChecks`: verificaciones sin rama de fallo. Un paso del flujo principal que verifica, valida, comprueba
 * o controla algo, o una consulta a un sistema externo (interacción de salida), tiene dos resultados posibles. Si en
 * ese paso no sale ningún flujo de excepción, alternativo u opcional, ni un extend, la especificación solo describe el
 * resultado positivo y en el diseño la verificación «siempre pasa». Es un aviso, no un error: puede haber
 * verificaciones que no fallen; el especificador agrega la excepción mínima o lo justifica en su reporte.
 *
 * Mira la estructura, no las palabras de los REQ-C: el léxico de prohibiciones (`prohibitionWarnings`) no detectaba
 * los casos de validación externa y, ampliado, daba la mitad de falsos positivos (corrida de prueba 2026-11-23).
 */

const arr = (v) => (Array.isArray(v) ? v : []);
const text = (v) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Verbos de verificación. No incluye «autoriza» ni «confirma» (registran o cierran) ni el sustantivo «control» («para el control de gastos»). */
export const CHECK_VERB = /\b(?:verific\w*|valid\w*|comprueb\w*|comprob\w*|controla\w*|controlar|chequ\w*|determina\s+si)\b/;

/** Pasos del flujo principal desde los que sale una rama (excepción, alternativo, opcional o extend). */
export function branchedSteps(spec) {
  const flows = [...arr(spec?.exception_flows), ...arr(spec?.alternative_flows), ...arr(spec?.optional_flows)];
  const rels = arr(spec?.relationships).filter((r) => String(r?.type).toLowerCase() === "extend");
  return new Set([...flows, ...rels].map((f) => Number(f?.triggered_at_step)).filter(Number.isFinite));
}

/** Un aviso por caso con sus pasos de verificación y consultas externas sin rama de fallo. */
export function unbranchedChecks(specs = []) {
  return arr(specs).flatMap((spec) => {
    const branched = branchedSteps(spec);
    const pasos = arr(spec?.main_flow)
      .filter((p) => CHECK_VERB.test(text(p?.description)) && !branched.has(Number(p?.step)))
      .map((p) => ({ step: p.step, description: p.description, req_id: p.req_id ?? null }));
    const externos = arr(spec?.external_interactions)
      .filter((x) => x?.direction === "outbound" && (x?.flow ?? "main") === "main" && !branched.has(Number(x?.step)))
      .map((x) => ({ interaction_id: x.interaction_id, external_system: x.external_system, step: x.step, req_id: x.req_id ?? null }));
    if (!pasos.length && !externos.length) return [];
    return [{
      id_uc: spec.id_uc,
      pasos,
      externos,
      aviso: "Verificación o consulta externa sin rama de fallo: la especificación solo describe el resultado positivo.",
      revisar: "Agrega la excepción mínima en ese paso (el sistema informa el motivo y el caso termina o vuelve al paso), con el req_id del paso; o explica por qué no puede fallar.",
    }];
  }).sort((a, b) => String(a.id_uc).localeCompare(String(b.id_uc)));
}
