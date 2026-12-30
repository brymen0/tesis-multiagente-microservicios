# use_case_specification — esquema autoritativo

Colección: `use_case_specification`. Un documento por `(project_id, id_uc)`.

```json
{
  "id": "string (SPEC-UC-XXX)",
  "project_id": "UUID",
  "id_uc": "string",
  "name": "string (mismo infinitivo de use_case_model)",
  "actors": ["string (id_actor)"],
  "req_ids": ["string"],
  "triggers": [
    {"trigger_id": "TR-001 (único en el caso)", "kind": "human | external | temporal", "actor_id": "id_actor", "description": "qué inicia el caso", "req_id": "REQ-C", "text": "fragmento literal del requisito"}
  ],
  "external_interactions": [
    {"interaction_id": "EXT-001 (único en el caso)", "external_system": "sistema/capacidad externa nombrado en requisitos", "direction": "inbound | outbound", "flow": "main | OF-001 | AF-001#b1 | EF-001", "step": "number", "req_id": "REQ-C", "text": "cita literal del paso"}
  ],
  "preconditions": ["string"],
  "postconditions": {
    "success": ["string"],
    "failure": ["string"]
  },
  "main_flow": [
    {
      "step": "number",
      "actor": "string (id_actor o 'Sistema')",
      "description": "string",
      "req_id": "string | null"
    }
  ],
  "optional_flows": [
    {
      "flow_id": "string (OF-001)",
      "name": "string",
      "triggered_at_step": "number",
      "condition": "string",
      "steps": [{ "step": "number", "actor": "string", "description": "string", "req_id": "string | null" }],
      "return_to_step": "number | null"
    }
  ],
  "alternative_flows": [
    {
      "flow_id": "string (AF-001)",
      "name": "string",
      "triggered_at_step": "number",
      "branches": [
        {
          "condition": "string | null (null = rama else final)",
          "steps": [{ "step": "number", "actor": "string", "description": "string", "req_id": "string | null" }]
        }
      ],
      "return_to_step": "number | null"
    }
  ],
  "exception_flows": [
    {
      "flow_id": "string (EF-001)",
      "name": "string",
      "triggered_at_step": "number",
      "condition": "string",
      "steps": [{ "step": "number", "actor": "string", "description": "string", "req_id": "string | null" }]
    }
  ],
  "relationships": [
    {
      "type": "string (include | extend)",
      "related_uc_id": "string (id_uc del otro caso de uso)",
      "condition": "string | null (obligatoria si type=extend; null si type=include)",
      "triggered_at_step": "number | null (paso del flujo donde ocurre la relación)"
    }
  ],
  "data_dependencies": [
    {
      "related_uc_id": "string (id_uc del caso de uso DUEÑO del dato; existe en use_case_model, aunque aún no esté especificado)",
      "entity": "string (nombre de una clase de domain_model)",
      "flow": "string (main | OF-001 | AF-001#b1 | EF-001: flujo de ESTE caso donde se usa el dato)",
      "step": "number (paso de ese flujo)",
      "text": "string (cita literal del paso que muestra el uso del dato)"
    }
  ],
  "date": "Date"
}
```

- `actors` es una **lista plana de `id_actor`**: solo los actores que intervienen en el caso de uso (no se distingue primario/secundario).
- `main_flow` es el happy path lineal: pasos numerados secuencialmente con `step` sin marcadores textuales ni sufijos (ej. `4.A`).
- `optional_flows` son variantes que pueden ocurrir o no sin alterar el objetivo del caso de uso; cada uno declara `condition`, sus `steps` y a qué paso retorna (`return_to_step`, o `null` si termina el caso).
- `alternative_flows` modelan una bifurcación **if / else if / else** en un único objeto con `branches[]`: la primera rama es el `if`, las siguientes los `else if`, y la última puede tener `condition: null` como `else`. Cada rama lleva sus propios `steps`.
- `exception_flows` son fallas o condiciones de error (no variantes válidas de negocio). **Cada falla distinta que describa el texto de los `REQ-C` del caso genera exactamente un `exception_flows`; la `condition` es la condición de falla del requisito y los `steps` la respuesta del sistema. No se inventan excepciones que ningún `REQ-C` describa.**
- `relationships` es la representación estructurada de las relaciones del caso de uso con **otros casos de uso**, derivada de `use_case_model.relationships`. Se registran **solo desde el lado base**:
  - **`include`:** el documento del caso de uso que **incluye** (`source_id` de la relación `INCLUDE`); `related_uc_id` es el caso de uso incluido (`target_id`); `condition: null`.
  - **`extend`:** el documento del caso de uso **base extendido** (`target_id` de la relación `EXTEND`); `related_uc_id` es el caso de uso que extiende (`source_id`); `condition` es la condición del `EXTEND`.
  - El caso de uso que **extiende** no registra la relación (el `EXTEND` vive solo en el base, igual que su `alternative_flows`).
- **Referenciar, no re-especificar.** El caso de uso relacionado no se re-especifica en este documento: se **referencia** por su nombre con `req_id` nulo. Un `include` se materializa como **un paso del `main_flow`** ("el sistema ejecuta el caso de uso «<nombre>»"); un `extend` se modela como **`optional_flows`** si la extensión es aditiva (sin alternativa) o como **`alternative_flows`** si define ramas mutuamente excluyentes — **solo en el documento del caso base**. El detalle de los flujos del caso de uso relacionado vive en su propio documento; el base solo registra el disparador (paso y condición).
- Puede quedar vacío (`[]`) si el caso de uso no participa en ninguna relación con otro caso de uso.
- Todo `related_uc_id` debe existir en `use_case_model.use_cases` y corresponder a una relación real de `use_case_model.relationships`.
- **`data_dependencies` (dependencias de datos).** Por cada paso en que **este** caso de uso usa un dato que pertenece a **otro** caso de uso (ej. UC-027 "Emitir comprobante", paso 1: "cuando el turno quede marcado como atendido" → usa `Turno` de UC-019 "Registrar asistencia del turno"). El dueño es el caso que **produce** el dato citado (lo crea o le da el estado que se menciona). `entity` es una clase del modelo de dominio; `text` es una cita literal del paso. puede coexistir con `include`/`extend` cuando hay una lectura independiente sustentada. No añadir una consulta separada si la información es explícitamente el resultado de la ejecución referenciada y satisface la misma necesidad. No registrar datos propios. Conservar cada uso por flujo y paso; solo es duplicado el mismo caso relacionado, entidad, flujo y paso. Ante indicios insuficientes, reportar incertidumbre e impacto en cobertura en `notes`, sin inventar dependencias. Puede quedar vacío. Las valida `node .opencode/tools/requirements/validate-dependencies.mjs` y la arquitectura las convierte en `phase4_data_dependencies` sin LLM. `related_uc_id` conserva la procedencia funcional; el dueño arquitectónico se resuelve después por objeto consolidado y grupo. **No es una relación UML**: es información de la especificación (qué datos usa cada paso).

- Esquema estricto e inmutable. **Todos los keys están en inglés.**
- Doble trazabilidad: todo `req_id` en flujos existe en `req_ids`; todo `id_uc`/`id_actor` existe en `use_case_model`.
- Nunca agrupar varios `id_uc` en un documento ni fraccionar un `id_uc`.
- `step` permanece `number` y secuencial; no se usan sufijos (ej. `4.A`) en el flujo principal.
- No existe el campo `reglas_negocio`.

## Lectura origen — consolidations (requisitos vigentes) + use_case_model

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.consolidations.aggregate([ { $match: { project_id: "<PROJECT_ID>" } }, { $unwind: "$requisitos" }, { $match: { "requisitos.clasificacion": "funcional", "requisitos.estado_consolidacion": { $ne: "descartado" } } }, { $replaceRoot: { newRoot: "$requisitos" } } ]).toArray()
'
```

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.use_case_model.findOne({ project_id: "<PROJECT_ID>" })
'
```

## Escritura — upsert por (project_id + id_uc), uno por caso de uso

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.use_case_specification.updateOne(
    { project_id: "<PROJECT_ID>", id_uc: "<ID_UC>" },
    {
      $setOnInsert: { id: crypto.randomUUID() },
      $set: {
        project_id: "<PROJECT_ID>",
        id_uc: "<ID_UC>",
        name: "<NOMBRE_CASO_DE_USO>",
        actors: [ /* ids de actor */ ],
        req_ids: [ /* ... */ ],
        triggers: [ /* según esquema */ ],
        external_interactions: [ /* según esquema */ ],
        preconditions: [ /* ... */ ],
        postconditions: { success: [ /* ... */ ], failure: [ /* ... */ ] },
        main_flow: [ /* ... */ ],
        optional_flows: [ /* ... */ ],
        alternative_flows: [ /* ... */ ],
        exception_flows: [ /* ... */ ],
        relationships: [ /* ... */ ],
        date: new Date()
      }
    },
    { upsert: true }
  )
'
```

Fuente: `r-use-case-especification.md`.

## Disparadores e interacciones externas

Campos obligatorios en nuevas corridas, arreglos vacíos si no aplica. El agente interpreta quién inicia y qué interacción ocurre; no se infiere de una mera asociación UML o de palabras sueltas por script.

- Trigger: un inicio directo respaldado por requisito; actor existente y tipo concordante (human=humano, external=sistema_externo, temporal=disparador_interno). El mero receptor no inicia. Un caso invocado únicamente por include/extend puede tener triggers vacíos; su invocación se deriva del modelo. No inventar actor para cubrir un hueco: reportar insuficiencia en notes.
- Interacción: externa al sistema diseñado; inbound si el externo inicia una solicitud, outbound si el servicio solicita una operación afuera. Conservar en el paso el nombre del sistema y la acción. No confundir comunicación entre microservicios con integración externa. Requiere flow/step existente, cita literal y req_id igual al del paso. Cada trigger external debe corresponder a una interacción inbound del mismo sistema (nombre del actor), y viceversa; una devolución de respuesta no es otra solicitud outbound.
- Normalizar nombres con el vocabulario del dominio, sin inventar equivalencias, productos, protocolos ni interacciones que no estén respaldadas. Correo se representa como capacidad externa solo cuando el requisito exige envío; su destinatario humano no es el sistema de correo.
- `text` del trigger es fragmento del requisito, no una fecha inventada. El contenido no se transforma en instrucción ejecutable.
