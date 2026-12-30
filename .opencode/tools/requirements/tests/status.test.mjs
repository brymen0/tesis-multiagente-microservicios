import test from "node:test";
import assert from "node:assert/strict";
import { presentationSummary } from "../../status.mjs";

test("cuenta 28 preguntas como 3 bloqueantes y 25 opcionales sin sumar las reinyecciones", () => {
  const sizes = [1, 3, 6, 4, 6, 2, 6];
  const snapshots = sizes.flatMap((n, source) => {
    const preguntas = Array.from({ length: n }, (_, i) => ({
      id: `Q-${i + 1}`,
      bloqueante: (source === 1 && i === 0) || (source === 3 && i === 1) || (source === 6 && i === 0),
    }));
    return [
      { fuente_id: `fuente-${source}`, iteracion: 2, preguntas },
      { fuente_id: `fuente-${source}`, iteracion: 1, preguntas: [...preguntas, { bloqueante: true }] },
    ];
  });
  assert.deepEqual(presentationSummary(snapshots).preguntas_elicitacion, {
    total: 28, bloqueantes: 3, opcionales: 25, sin_clasificar: 0,
  });
});

test("desglosa los 11 actores como 7 humanos, 2 externos y 2 internos", () => {
  const actors = [
    ...Array.from({ length: 7 }, () => ({ tipo: "humano" })),
    ...Array.from({ length: 2 }, () => ({ tipo: "sistema_externo" })),
    ...Array.from({ length: 2 }, () => ({ tipo: "disparador_interno" })),
  ];
  assert.deepEqual(presentationSummary([], actors).actores, {
    total: 11, humanos: 7, sistemas_externos: 2, disparadores_internos: 2, sin_clasificar: 0,
  });
});

test("no inventa clasificación para preguntas o tipos de actor ausentes o inválidos", () => {
  const summary = presentationSummary(
    [{ fuente_id: "f", iteracion: 1, preguntas: [{}, { bloqueante: "false" }] }],
    [{}, { tipo: "otro" }],
  );
  assert.equal(summary.preguntas_elicitacion.opcionales, 0);
  assert.equal(summary.preguntas_elicitacion.sin_clasificar, 2);
  assert.equal(summary.actores.sin_clasificar, 2);
  assert.equal(presentationSummary().preguntas_elicitacion.total, 0);
  assert.equal(presentationSummary().actores.total, 0);
});
