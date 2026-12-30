# human_decisions — esquema autoritativo

Colección: `human_decisions`. Un documento por evento de la **Compuerta Humana**: toda intervención del usuario (una pregunta de un subagente o un conflicto detectado por `r-analista`) que destraba un ítem ambiguo. Es la **fuente única de verdad** de las decisiones humanas; `workflows` es solo el log de proceso.

```json
{
  "id": "UUID",
  "project_id": "UUID",
  "module": "string (ingestion | requirements | architecture)",
  "phase": "string (fase que plantea la duda, ej. \"1\")",
  "kind": "string (question | conflict | review)",
  "subject_ref": {
    "kind": "string (requirement | use_case | conflict; `ears_req` solo aparece en corridas anteriores al retiro de EARS)",
    "key": "string (Q-001 | REQ-...-NNN | REQ-C-XXX | UC-009 | C-001)",
    "fuente_id": "string | null (solo para preguntas de elicitación, evita colisión de Q-id entre fuentes)"
  },
  "source_agent": "string (subagente que planteó la duda)",
  "question": "string | null",
  "justification": "string (por qué el ítem es ambiguo)",
  "proposed_default": "object | null (mejor propuesta del agente)",
  "decision": "object | null (respuesta del usuario; null mientras PENDING)",
  "iteration": "number",
  "resolution": "string (PENDING | RESOLVED | NO_RESUELTO)",
  "date": "Date"
}
```

- Esquema estricto e inmutable.
- **Escritura exclusiva por scripts:** los orquestadores abren/cierran preguntas y conflictos con `question-gate.mjs`, y revisiones con `review-gate.mjs`. No insertan eventos mediante `mongosh` ni con comandos propios. Los ejemplos siguientes usan esos scripts; los campos del esquema describen lo que ellos persisten.
- **Append-only:** nunca se actualiza un evento; el cierre es un documento nuevo con `resolution: "RESOLVED"` (o `"NO_RESUELTO"`) e `iteration: 2`.
- `kind: "question"` cubre las preguntas de `r-elicitador` y `r-use-case-modelador` (incluida la pregunta `AREAS`); `kind: "conflict"` cubre los conflictos detectados por `r-analista` (absorbe la antigua colección `conflict_resolutions`).
- `kind: "review"` cubre las **compuertas de revisión** que abre el **orquestador** (no un subagente) para que el usuario valide un artefacto ya persistido (p. ej. el modelo de casos de uso o su especificación). `source_agent` es el orquestador (`r-orquestador` / `d-orquestador`); `subject_ref.kind: "use_case"` con `key` = `id_uc`; `decision` = `{ approved: boolean, changes: [...], via?: string }`. Las revisiones se abren y cierran **en lote** con `.opencode/tools/requirements/review-gate.mjs` (un evento por caso de uso, append-only): `via` registra cómo se decidió (`batch_default` aprobado por omisión, `batch_exception` objetado con `changes`, `no_response` con `resolution: "NO_RESUELTO"`). La Fase 5 (modelo) cubre todos los casos; la Fase 6 (especificación) solo una muestra determinista.
- `decision` es la respuesta explícita del usuario; su forma depende del ítem (por eso es `object` sin tipar). En preguntas/conflictos nuevos, el script conserva `decision.answer` y registra `decision.via` (`user_answer`, `accepted_default`, `deferred` o `no_response`); no reconstruyas estos campos a mano. Los eventos anteriores sin `via` son históricos, no un ejemplo para nuevas corridas.
- La trazabilidad al artefacto se cierra por `subject_ref`: un requisito con `origen_pregunta` apunta al `key` de la pregunta; un consolidado con `preguntas_origen` apunta a los `Q-id` de elicitación.

## Compuerta Humana (protocolo reutilizable)

Mecanismo **append-only** para que cualquier fase consulte al usuario ante un ítem ambiguo, sin bloquear el resto del flujo. Se apoya en dos eventos de `human_decisions`:

1. **Apertura (`PENDING`).** Cuando un subagente detecta un ítem ambiguo y no puede decidir automáticamente, el suborquestador ejecuta el script de apertura, que inserta un documento con:
   - `resolution: "PENDING"`, `decision: null`, `iteration: 1`.
   - `source_agent` = subagente que planteó la duda, `question` y `justification` explican la duda y su ambigüedad, y `proposed_default` contiene la mejor propuesta del agente.
   - El ítem **no se decide** en el artefacto: queda pendiente de resolución.
2. **Cierre (`RESOLVED`).** El suborquestador consolida todos los `resolution: "PENDING"` abiertos, los presenta agrupados al usuario y aguarda sus respuestas. Ejecuta el script de cierre, que inserta un **nuevo** documento por respuesta (nunca actualiza el de apertura):
   - `resolution: "RESOLVED"`, `decision` con la respuesta del usuario, `iteration: 2`.

**Detección de decisiones abiertas.** Una decisión está abierta si, para el mismo `(project_id, subject_ref.kind, subject_ref.key, subject_ref.fuente_id, phase)`, el evento más reciente por `date` tiene `resolution: "PENDING"` (no se actualiza in-place; se compara el último evento).

**Reinyección.** Tras resolver, el suborquestador reinvoca al subagente que planteó la duda con `iteracion: 2`, pasándole las respuestas. **Máximo 1 reinyección por ítem.** Si el usuario no responde o el agente sigue sin poder resolver, se inserta un evento con `resolution: "NO_RESUELTO"` y se documenta en el resumen de cierre. Un `NO_RESUELTO` que impide continuar su fase se refleja en `workflows` con `state: "BLOCKED"`.

## Lectura — decisiones de un proyecto

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.human_decisions.find({ project_id: "<PROJECT_ID>" }).toArray()
'
```

## Lectura — decisiones abiertas de un módulo

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.human_decisions.aggregate([
    { $match: { project_id: "<PROJECT_ID>", module: "architecture" } },
    { $sort: { date: -1 } },
    { $group: { _id: { key: "$subject_ref.key", fuente: "$subject_ref.fuente_id", phase: "$phase" }, ultimo: { $first: "$$ROOT" } } },
    { $match: { "ultimo.resolution": "PENDING" } },
    { $replaceRoot: { newRoot: "$ultimo" } }
  ]).toArray()
'
```

## Generación de ids

Los scripts generan el `id` de cada evento con `crypto.randomUUID()`, como UUID de texto. No generes ni insertes estos ids a mano. Nunca uses `UUID().toString()` (devuelve bytes y corrompe el id), `Math.random` ni ids inventados.

## Escritura — preguntas y conflictos por script

Apertura (Fase 1; para conflictos usa `--phase 2`, `kind: "conflict"` y su `key`):

```bash
node .opencode/tools/requirements/question-gate.mjs open --project "<PROJECT_ID>" --phase 1 <<'JSON'
[
  {
    "kind": "question",
    "key": "Q-001",
    "fuente_id": "<FUENTE_ID>",
    "source_agent": "r-elicitador",
    "question": "<PREGUNTA_AL_USUARIO>",
    "justification": "<POR_QUE_ES_AMBIGUO>",
    "proposed_default": null
  }
]
JSON
```

Cierre tras la respuesta explícita del usuario; el script conserva la apertura e inserta el cierre con su vía de respuesta:

```bash
node .opencode/tools/requirements/question-gate.mjs close --project "<PROJECT_ID>" --phase 1 <<'JSON'
[
  { "key": "Q-001", "fuente_id": "<FUENTE_ID>", "answer": "<RESPUESTA_LITERAL_DEL_USUARIO>" }
]
JSON
node .opencode/tools/requirements/question-gate.mjs status --project "<PROJECT_ID>" --phase 1
```

Antes de reinyectar, comprueba `pendientes: 0` y conserva `por_via`. `--rest default` solo se usa si el usuario aceptó expresamente los supuestos; `--rest no_response` registra lo no respondido como `NO_RESUELTO`. Sin `--rest`, faltan respuestas → error: no lo evites insertando eventos propios. En Arquitectura añade `--module architecture` y usa la fase/clave de la compuerta.

## Escritura — revisiones en lote por script

La Fase 5 revisa el modelo completo; la Fase 6, una muestra de especificaciones. El orquestador usa:

```bash
node .opencode/tools/requirements/review-gate.mjs open --project "<PROJECT_ID>" --phase 5
```

Solo después de que el usuario diga «aprobar todos», el cierre sin excepciones es:

```bash
node .opencode/tools/requirements/review-gate.mjs close --project "<PROJECT_ID>" --phase 5
node .opencode/tools/requirements/review-gate.mjs status --project "<PROJECT_ID>" --phase 5
```

Con objeciones se usa `close --except ... --changes-file ...`; sin respuesta, `close --no-response`. El script registra `decision.via` y respeta append-only. No uses `insertOne`/`insertMany` como alternativa. `phase` distingue la revisión del **modelo** (`"5"`) de la de la **especificación** (`"6"`): el mismo `subject_ref.key` puede tener ambas sin colisionar.

Fuente: `r-orquestador.md`, `d-orquestador.md`, skill `human-gate`, `question-gate.mjs` y `review-gate.mjs` (D-024).
