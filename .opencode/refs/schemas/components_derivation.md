# components_derivation — esquema autoritativo

Colección: `components_derivation`. **Un documento por `(project_id, module: "architecture", phase: 1|2|3|4)`.**

Es la colección única de traza de las 4 fases del 4SRS-MSLA. Cada fase es un **documento independiente** identificado por `phase` (int 1 a 4) para evitar lecturas masivas: un agente que solo necesita Fase 4 no carga los ~30KB de Fases 1-3. Cada agente de la cadena escribe **solo su fase** mediante `upsert` por `{ project_id, module, phase }`. Es la **única fuente** para agrupamiento y asociaciones; no existe colección `components` separada (eliminada por duplicar información).

**Índice único recomendado:** `db.components_derivation.createIndex({ project_id: 1, module: 1, phase: 1 }, { unique: true })`

```json
// Documento Fase 1 — phase: 1
{
  "id": "UUID",
  "project_id": "UUID",
  "module": "architecture",
  "phase": 1,
  "phase_label": "phase1_local_identification",
  "phase1_local_identification": [
    {
      "id_uc": "string (ej. UC-009)",
      "pattern": "string (Ø | i | c | d | ic | di | cd | icd)",
      "objects": [
        {
          "type": "string (interfaz | control | dato)",
          "name": "string (nombre local, ej. UserData)",
          "justification": "string (por qué sobrevive ese objeto)"
        }
      ]
    }
  ],
  "date": "Date"
}
```

```json
// Documento Fase 2 — phase: 2
{
  "id": "UUID",
  "project_id": "UUID",
  "module": "architecture",
  "phase": 2,
  "phase_label": "phase2_global_consolidation",
  "phase2_global_consolidation": [
    {
      "object_id": "string (C-<id_uc>-<tipo> del representante)",
      "type": "string (interfaz | control | dato)",
      "name": "string (nombre final basado en la entidad de dominio)",
      "origin": ["string (id_uc que lo originaron)"],
      "implicit_requirements": [
        { "statement": "string", "source_uc": "string" }
      ]
    }
  ],
  "date": "Date"
}
```

```json
// Documento Fase 3 — phase: 3
{
  "id": "UUID",
  "project_id": "UUID",
  "module": "architecture",
  "phase": 3,
  "phase_label": "phase3_grouping",
  "strategy": "string (areas | clustering: estrategia de la propuesta elegida)",
  "source_run": "number (run de clustering_evaluations del que proviene el reparto)",
  "human_decision_ref": "string | null (id de human_decisions que cerró la compuerta; null si se adoptó la propuesta por defecto)",
  "phase3_grouping": [
    {
      "group_id": "string (ej. GRP-001)",
      "service_name": "string (nombre del microservicio, ej. UserService)",
      "object_ids": ["string (object_id consolidados)"],
      "use_case_ids": ["string (id_uc que originaron los objetos del grupo)"]
    }
  ],
  "data_ownership": [
    {
      "object_id": "string (objeto dato con casos de origen en más de un grupo)",
      "name": "string",
      "owner_group": "string (group_id dueño; el objeto está en su object_ids)",
      "origin_groups": ["string (group_id de los casos de origen)"],
      "source": "string (human_confirmed | human_changed | default)",
      "decision_ref": "string | null (id del cierre en human_decisions)"
    }
  ],
  "data_consumption": [
    {
      "object_id": "string",
      "entity": "string",
      "owner_group": "string",
      "consumer_groups": ["string (group_id que lo usan sin ser dueños)"],
      "use_case_ids": ["string (casos de uso consumidores)"]
    }
  ],
  "date": "Date"
}
```

```json
// Documento Fase 4 — phase: 4
{
  "id": "UUID",
  "project_id": "UUID",
  "module": "architecture",
  "phase": 4,
  "phase_label": "phase4_associations",
  "phase4_associations": [
    {
      "relation_id": "string (determinista, ej. REL-<source_uc>-<target_uc>)",
      "source_uc": "string (id_uc origen de la relación)",
      "target_uc": "string (id_uc destino de la relación)",
      "type": "string (include | extend)",
      "condition": "string | null (condición del extend; null si include)",
      "evidence": "null (evidencia del consumo en phase4_data_dependencies)",
      "source_group": "string (group_id del source_uc)",
      "target_group": "string (group_id del target_uc)",
      "scope": "string (internal | cross)",
      "source_port": "string | null (outbound si la relación cruza de grupo; null si internal)",
      "target_port": "string | null (inbound si el target_uc es invocado; null si no)"
    }
  ],
  "phase4_data_dependencies": [
    {
      "dependency_id": "string (determinista, calculado por script)",
      "consumer_uc": "string",
      "related_uc": "string (procedencia funcional; no se ejecuta)",
      "object_id": "string (objeto dato de Fase 2)",
      "entity": "string (entidad del dominio)",
      "consumer_group": "string (grupo del consumidor)",
      "owner_group": "string (grupo que contiene el objeto dato)",
      "scope": "internal | cross",
      "delivery": "invocation | query (solo en scope cross; calculado por script)",
      "evidence": { "flow": "string", "step": "number", "text": "string", "req_id": "string | null" }
    }
  ],
  "date": "Date"
}
```

- Esquema estricto e inmutable: no agregar, omitir ni renombrar campos. **Todos los keys están en inglés** (`type`, `name`, `justification`, `origin`); los **valores** de `type` (`interfaz`/`control`/`dato`) y de `name` permanecen en español por ser vocabulario de negocio.
- Cada fase la escribe su responsable (la Fase 1, el script `component-elimination.mjs` y, para las excepciones, `d-component-elimination`; las demás, su agente) y no la reescribe otra fase; la persistencia es un `upsert` por `{ project_id, module: "architecture", phase }` con `$set` del bloque de esa fase y `$setOnInsert: { id }`.
- **Fase 1** (`phase:1, phase1_local_identification`): por cada caso de uso se generan por defecto los 3 objetos (interfaz, control, dato) con id determinista `C-<id_uc>-<tipo>`, se decide cuáles sobreviven y se registran en `objects` (solo los sobrevivientes). `pattern` refleja cuáles sobrevivieron (`i`=interfaz, `c`=control, `d`=dato). La escribe el script `component-elimination.mjs --mode propose --persist` (Paso 1 y eliminación local de la interfaz; control y dato propuestos); `d-component-elimination` solo reemplaza las entradas de los casos en revisión con `persist-phase1.mjs`. Los candidatos descartados no se persisten. Los nombres de la Fase 1 son locales y mecánicos; el nombre final y la fusión están en la Fase 2. El método pide además una descripción de los requisitos de cada objeto (micro-paso 2iv); este esquema no la guarda (desvío declarado).
- **Fase 2** (`phase:2, phase2_global_consolidation`): se comparan los objetos sobrevivientes de todos los casos de uso, se fusionan los duplicados semánticos en un `object_id` representante y `origin` lista los casos de uso que lo originaron. `implicit_requirements` es opcional (solo si se descubren). **Solo persiste `phase2_global_consolidation` en `components_derivation` phase 2** (no existe colección `components`).
- **Fase 3** (`phase:3, phase3_grouping`): agrupa los `object_ids` consolidados en grupos (microservicios candidatos) y asigna a cada grupo su `service_name`. El reparto proviene de **una de dos propuestas** (por áreas funcionales o por clustering; ver `clustering_evaluations.md`) que elige la persona en la Compuerta Humana de la fase. Cada `i-type` (frontera de entrada/controlador y/o salida) se agrupa con el caso de uso que la origina. `use_case_ids` lista los casos de uso que originaron los objetos del grupo. No existe package agregador de clientes; cada microservicio es cliente-agnóstico. **Solo persiste `phase3_grouping`**.
- **Fase 4** (`phase:4, phase4_associations`): verifica las relaciones `include`/`extend` entre casos de uso ya agrupados (fuente: el modelo de casos de uso; `use_case_specification.relationships` registra la misma relación desde el lado base). **Dirección normalizada:** `source_uc` es el caso de uso que **llama** y `target_uc` el **llamado**; en un `include` coincide con el modelo (incluyente → incluido) y en un `extend` se invierte respecto al modelo UML (extensor → base): `source_uc` = base y `target_uc` = extensor, porque en ejecución el base ejecuta al extensor. Por cada relación resuelve el grupo de origen y destino (`source_group`/`target_group`) y marca `scope`: `internal` si ambos casos de uso caen en el mismo grupo (llamada in-process, no genera contrato), `cross` si caen en grupos distintos (evidencia interacción entre microservicios). Preserva `type` y `condition`. Además deriva la semántica hexagonal: `source_port` es `outbound` cuando `scope: "cross"` (el llamador necesita una interfaz de infraestructura/puerto de salida) y `null` cuando `internal`; `target_port` es `inbound` siempre que el caso de uso destino sea invocado (expone su puerto de entrada/controlador)..
- Trazabilidad: todo `object_id` referenciado existe en `phase1_local_identification`; todo `object_ids` de un grupo referencia `phase2_global_consolidation`; todo `source_uc`/`target_uc` de una relación es un caso de uso que pertenece a `source_group`/`target_group` respectivamente.
- **Consumo de datos.** `phase4_data_dependencies` contiene exactamente `dependencies` de `validate-flow.mjs --mode derive`. Conserva evidencia y caso relacionado; el dueño determina proveedor y alcance. Incluye consumos internos y cruzados. Los `flow` legados no son válidos: regenerar Fase 4. No inferir dueño del caso relacionado ni inventar coincidencias de entidades.
- `delivery` (solo en dependencias `cross`): `invocation` si el servicio dueño del dato ya invoca (include/extend) al servicio consumidor, de modo que el dueño pasa el dato en la propia invocación y **no hay contrato ni método de consulta de vuelta** (evita el ciclo dueño → consumidor → dueño); `query` en los demás casos, donde el consumidor consulta al dueño. Lo calcula el script; no se edita a mano.
- `phase4_associations` (phase:4) es la fuente que consume `d-service-architecture`: las relaciones con `scope: "cross"` evidencian interacciones entre microservicios; las `internal` no generan contrato.

## Fuentes de lectura

| Colección                | Esquema autoritativo                               | Uso                                                       |
| ------------------------ | -------------------------------------------------- | --------------------------------------------------------- |
| `use_case_model`         | `.opencode/refs/schemas/use_case_model.md`         | Casos de uso, actores y relaciones (include/extend/assoc)  |
| `use_case_specification` | `.opencode/refs/schemas/use_case_specification.md` | Flujos `main_flow`, `optional_flows`, `alternative_flows`, `exception_flows` y `preconditions`/`postconditions` |
| `domain_model`           | `.opencode/refs/schemas/domain_model.md`           | Vocabulario de entidades (clases y atributos)             |
| `consolidations`          | `.opencode/refs/schemas/consolidations.md`         | Requisitos `REQ-C` vigentes que sustentan cada caso de uso                  |

> No consultar colecciones que no tengan un esquema autoritativo en `.opencode/refs/schemas/`. Si se incorpora una nueva fuente, crear primero su schema.

## Lectura — por fase (selectiva)

```bash
# Solo Fase 1
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.components_derivation.findOne({ project_id: "<PROJECT_ID>", module: "architecture", phase: 1 })
'
# Solo Fase 3 (agrupamiento) — sin cargar Fase1/2
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.components_derivation.findOne({ project_id: "<PROJECT_ID>", module: "architecture", phase: 3 })
'
# Asociaciones y dependencias de datos — Fase 4
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.components_derivation.findOne({ project_id: "<PROJECT_ID>", module: "architecture", phase: 4 }, { phase4_associations: 1, phase4_data_dependencies: 1 })
'
```

## Escritura — upsert por fase

Cada agente actualiza únicamente su fase; **no** sobrescribe las demás.

**Excepción — Fase 1.** El arreglo completo lo escribe un solo escritor, `component-elimination.mjs --mode propose --persist`. Las correcciones de casos sueltos se escriben con `.opencode/tools/architecture/persist-phase1.mjs`, que reemplaza o añade la entrada de un caso en una sola operación atómica (actualización con pipeline, ordenada por `id_uc`), con un índice único por `(project_id, module, phase)`. `component-elimination.mjs --mode check` comprueba una entrada por caso de uso y la cobertura de la Fase 2.

```bash
# Fase 1
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.components_derivation.updateOne(
    { project_id: "<PROJECT_ID>", module: "architecture", phase: 1 },
    {
      $setOnInsert: { id: crypto.randomUUID() },
      $set: {
        project_id: "<PROJECT_ID>",
        module: "architecture",
        phase: 1,
        phase_label: "phase1_local_identification",
        phase1_local_identification: [ /* ... */ ],
        date: new Date()
      }
    },
    { upsert: true }
  )
'
# Fase 4
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.components_derivation.updateOne(
    { project_id: "<PROJECT_ID>", module: "architecture", phase: 4 },
    {
      $setOnInsert: { id: crypto.randomUUID() },
      $set: {
        project_id: "<PROJECT_ID>",
        module: "architecture",
        phase: 4,
        phase_label: "phase4_associations",
        phase4_associations: [ /* ... */ ],
        phase4_data_dependencies: [ /* copia exacta del script */ ],
        date: new Date()
      }
    },
    { upsert: true }
  )
'
```

Fuente: `component-elimination.mjs` y `d-component-elimination.md` (Fases 1 y 2), `d-component-grouping.md` (Fase 3), `d-component-binding.md` (Fase 4). Los diagramas no se guardan aquí: las vistas en SVG las genera `.opencode/tools/views/render-views.mjs` desde estos datos.
- **`data_ownership` y `data_consumption` son opcionales** (el bloque es válido sin ellos: grupos sin datos compartidos o corridas anteriores). Los escribe **solo** `tools/architecture/shared-data.mjs --mode apply`, invocado por `d-orquestador` tras la compuerta de propiedad de datos; ningún agente los toca. `data_ownership` lista únicamente los datos con casos de origen en más de un grupo. `data_consumption` se recalcula con el dueño final: un dato figura si algún caso de uso de otro grupo lo usa según `use_case_specification.data_dependencies`. Los roles se excluyen de la lista de varios creadores; sus dependencias explícitas de consumo se conservan. Si el bloque de Fase 3 se reescribe (nueva elección o `moves`), estos campos se pierden y hay que repetir la compuerta de propiedad.

- Los contratos se derivan de la unión de asociaciones de ejecución cruzadas y dependencias de datos cruzadas. Cada dependencia se dirige a `owner_group`; `related_uc` no tiene que pertenecer a ese grupo. `data_consumption` debe existir tras apply y coincidir con el resumen de dependencias cruzadas; su ausencia u obsolescencia bloquea Fase 4. Los consumos explícitos de roles también se conservan.
