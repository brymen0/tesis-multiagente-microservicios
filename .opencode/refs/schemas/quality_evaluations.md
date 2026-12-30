# quality_evaluations — esquema autoritativo

Colección: `quality_evaluations`. Un documento por `(project_id, model)`.

```json
{
  "id": "UUID",
  "project_id": "UUID",
  "model": "string (modelo evaluador efectivo de esta invocación)",
  "estado": "en_curso | completa",
  "evaluaciones_individuales": [
    {
      "req_id": "string",
      "criterios": [
        {
          "nombre": "string (una de las 9 individuales ISO 29148)",
          "score": "number (0 | 1)",
          "justificacion": "string"
        }
      ]
    }
  ],
  "evaluacion_conjunto": [
    {
      "nombre": "string (una de las 5 de conjunto)",
      "score": "number (0 | 1)",
      "justificacion": "string"
    }
  ],
  "date": "Date"
}
```

- Esquema estricto e inmutable.
- `score` es **binario**: `1` = cumple la característica, `0` = no cumple.
- Cada invocación es independiente: no leer otros documentos del mismo `project_id`.
- Todo score `0` exige `justificacion` con evidencia literal que señale qué falta.
- `estado`: `en_curso` desde la apertura hasta guardar la evaluación de conjunto; `completa` al final. Una evaluación `en_curso` no entra al consenso y `judges.mjs` la marca `incompleta`. Un documento sin `estado` es de una versión anterior y se considera completo.

## Escritura — por lotes, con mongosh y heredoc

La evaluación completa de un proyecto real no cabe en una sola respuesta del modelo (CEPAUC: 131 requisitos × 14 características ≈ 79K tokens; varios modelos tienen una salida máxima de 32K o 65K). Por eso se escribe en **tres pasos**, siempre sobre el mismo documento (filtro `project_id` + `model`). El heredoc con delimitador entre comillas (`'JS_EOF'`) evita que el shell interprete comillas, `$` o acentos de las justificaciones (texto libre).

**Paso 1 — apertura (una vez, antes del primer lote).** Reemplaza cualquier evaluación previa del mismo modelo (un documento por `(project_id, model)`):

```bash
docker exec -i tesis_mongodb mongosh --username admin --password admin --authenticationDatabase admin tesis --quiet <<'JS_EOF'
db.quality_evaluations.replaceOne(
  { project_id: "<PROJECT_ID>", model: "<MODELO_EFECTIVO>" },
  { id: "QE-<PROJECT_ID>-<MODELO_EFECTIVO>", project_id: "<PROJECT_ID>", model: "<MODELO_EFECTIVO>", estado: "en_curso", evaluaciones_individuales: [], evaluacion_conjunto: [], date: new Date() },
  { upsert: true }
);
JS_EOF
```

**Paso 2 — un lote de hasta 20 requerimientos (repetir hasta cubrirlos todos, en orden de `id`):**

```bash
docker exec -i tesis_mongodb mongosh --username admin --password admin --authenticationDatabase admin tesis --quiet <<'JS_EOF'
db.quality_evaluations.updateOne(
  { project_id: "<PROJECT_ID>", model: "<MODELO_EFECTIVO>" },
  { $push: { evaluaciones_individuales: { $each: [
    { "req_id": "REQ-C-001", "criterios": [
      { "nombre": "Verificable", "score": 1, "justificacion": "El umbral \"60 segundos\" permite comprobación objetiva." },
      { "nombre": "Completo", "score": 0, "justificacion": "Dice \"en un máximo de 60\" sin unidad; falta la unidad de tiempo." }
    ] }
  ] } } }
);
JS_EOF
```

**Paso 3 — cierre (una vez, tras el último lote):** guarda la evaluación de conjunto y marca el documento como completo.

```bash
docker exec -i tesis_mongodb mongosh --username admin --password admin --authenticationDatabase admin tesis --quiet <<'JS_EOF'
db.quality_evaluations.updateOne(
  { project_id: "<PROJECT_ID>", model: "<MODELO_EFECTIVO>" },
  { $set: { estado: "completa", evaluacion_conjunto: [
    { "nombre": "Consistente", "score": 1, "justificacion": "No se detectan contradicciones entre los requerimientos evaluados." }
  ] } }
);
JS_EOF
```

Cada `updateOne` debe reportar `matchedCount: 1`; si da 0, la apertura no se hizo y hay que repetirla antes de seguir. No reenvíes un lote ya guardado (`$push` lo duplicaría): si dudas, consulta qué `req_id` ya tiene **tu** documento y continúa desde el siguiente.

Fuente: `r-validador.md`. Marco ISO y escala binaria 0/1 siguen en ese agente.
