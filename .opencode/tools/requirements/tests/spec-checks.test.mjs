// Pruebas de spec-checks.mjs (A3): verificaciones sin rama de fallo.
// Ejecutar: node --test .opencode/tools/requirements/tests/spec-checks.test.mjs
// Dominio ficticio de biblioteca: no es el caso de estudio.
import { test } from "node:test";
import assert from "node:assert/strict";
import { unbranchedChecks, branchedSteps, CHECK_VERB } from "../spec-checks.mjs";
import { validateDependencies } from "../validate-dependencies.mjs";
import { specificationReview } from "../review-gate.mjs";

const paso = (step, description, req_id = "REQ-C-1") => ({ step, actor: "Sistema", description, req_id });

const reservar = {
  id_uc: "UC-002",
  main_flow: [
    paso(1, "El socio selecciona el libro."),
    paso(2, "El sistema verifica que el libro no esté en reparación."),
    paso(3, "El sistema registra la reserva."),
    paso(4, "El sistema confirma la reserva."),
  ],
  exception_flows: [], alternative_flows: [], optional_flows: [], relationships: [], external_interactions: [],
};

test("verbos de verificación: sí verifica/valida/comprueba/controla/determina si; no autoriza ni confirma", () => {
  for (const t of ["verifica que", "valida las credenciales", "comprueba el saldo", "controla el acceso", "determina si"]) assert.ok(CHECK_VERB.test(t), t);
  for (const t of ["registra la autorizacion", "autoriza el prestamo", "confirma la reserva", "consulta el catalogo", "registra el pago para el control de gastos"]) assert.ok(!CHECK_VERB.test(t), t);
});

test("un paso que verifica sin rama de fallo genera aviso", () => {
  const r = unbranchedChecks([reservar]);
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].pasos.map((p) => p.step), [2]);
  assert.deepEqual(r[0].externos, []);
});

test("una excepción, alternativa, opcional o extend en ese paso cubre la verificación", () => {
  for (const extra of [
    { exception_flows: [{ flow_id: "EF-001", triggered_at_step: 2, steps: [] }] },
    { alternative_flows: [{ flow_id: "AF-001", triggered_at_step: 2, branches: [] }] },
    { optional_flows: [{ flow_id: "OF-001", triggered_at_step: 2, steps: [] }] },
    { relationships: [{ type: "extend", related_uc_id: "UC-009", triggered_at_step: 2 }] },
  ]) assert.deepEqual(unbranchedChecks([{ ...reservar, ...extra }]), [], JSON.stringify(extra));
  // Una rama en otro paso no cubre esta verificación.
  assert.equal(unbranchedChecks([{ ...reservar, exception_flows: [{ triggered_at_step: 3, steps: [] }] }]).length, 1);
  assert.deepEqual([...branchedSteps({ relationships: [{ type: "include", triggered_at_step: 1 }] })], []);
});

test("una consulta externa de salida sin rama genera aviso; la de entrada no", () => {
  const validar = {
    id_uc: "UC-005", main_flow: [paso(1, "El sistema solicita los datos del socio al registro civil."), paso(2, "El sistema registra los datos.")],
    external_interactions: [{ interaction_id: "EXT-001", external_system: "Registro civil", direction: "outbound", flow: "main", step: 1, req_id: "REQ-C-1" }],
  };
  const r = unbranchedChecks([validar]);
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].externos.map((x) => x.external_system), ["Registro civil"]);
  const entrada = { ...validar, external_interactions: [{ ...validar.external_interactions[0], direction: "inbound" }] };
  assert.deepEqual(unbranchedChecks([entrada]), []);
});

test("validate-dependencies informa los avisos sin cambiar ok", () => {
  const r = validateDependencies({
    useCaseModel: { use_cases: [{ id_uc: "UC-002" }] },
    specs: [reservar],
    domainModel: { clases: [{ nombre: "Libro" }] },
  });
  assert.equal(r.ok, true);
  assert.equal(r.unbranched_checks.length, 1);
  assert.ok(r.warnings.some((w) => w.startsWith("UC-002: verificación sin rama de fallo en paso 2")));
});

test("la 6-bis agrega a la muestra el caso con verificación sin rama", () => {
  const model = {
    areas: [{ nombre: "Prestamos" }],
    use_cases: [
      { id_uc: "UC-001", nombre: "Prestar libro", area: "Prestamos", req_ids: ["REQ-C-1"] },
      { id_uc: "UC-002", nombre: "Reservar libro", area: "Prestamos", req_ids: ["REQ-C-1"] },
      { id_uc: "UC-003", nombre: "Devolver libro", area: "Prestamos", req_ids: ["REQ-C-1"] },
    ],
    relationships: [{ type: "INCLUDE", source_id: "UC-001", target_id: "UC-003" }],
  };
  const r = specificationReview(model, [reservar], [], 1);
  const fila = r.sample.find((s) => s.id_uc === "UC-002");
  assert.ok(fila, JSON.stringify(r.sample));
  assert.match(fila.motivo, /verificación sin rama de fallo/);
  assert.equal(r.unbranched_checks.length, 1);
});
