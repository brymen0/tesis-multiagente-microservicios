# tasks — esquema autoritativo

Colección: `tasks`

```json
{
  "id": "UUID",
  "project_id": "UUID",
  "module": "string",
  "tasks": [
    {
      "id_task": "string",
      "descripcion": "string",
      "agent": "string",
      "state": "string (PENDING | IN_PROGRESS | DONE)"
    }
  ]
}
```

- Esquema estricto e inmutable.
- Filtrar siempre `project_id` + `module` (p. ej. `"requirements"`, `"architecture"`).

## Lectura

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.tasks.find({ project_id: "<PROJECT_ID>", module: "requirements" }).toArray()
'
```

## Generación de ids

El `id` del documento se genera en el mismo comando de mongosh con `crypto.randomUUID()` (texto). Nunca `UUID().toString()` (devuelve bytes y corrompe el id) ni `Math.random`.

## Escritura — inicialización dinámica (ejemplo del módulo requirements)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.tasks.insertOne({
    id: crypto.randomUUID(),
    project_id: "<PROJECT_ID>",
    module: "requirements",
    tasks: [
      { id_task: "TASK_ELICIT_1", descripcion: "Elicitación de Requerimientos: documento_1.pdf", agent: "r-elicitador", state: "IN_PROGRESS" },
      { id_task: "TASK_ELICIT_2", descripcion: "Elicitación de Requerimientos: documento_2.pdf", agent: "r-elicitador", state: "PENDING" },
      { id_task: "TASK_ANALYSIS_1", descripcion: "Análisis, Consolidación y Detección de Conflictos", agent: "r-analista", state: "PENDING" },
      { id_task: "TASK_DOMAIN_1", descripcion: "Extracción del vocabulario de entidades del dominio (obligatoria)", agent: "r-dominio", state: "PENDING" },
      { id_task: "TASK_USECASE_MODEL_1", descripcion: "Modelado de Actores y Casos de Uso", agent: "r-use-case-modelador", state: "PENDING" },
      { id_task: "TASK_UC_REVIEW_MODEL_1", descripcion: "Revisión humana del modelo de casos de uso (en lote, todos los casos)", agent: "r-orquestador", state: "PENDING" },
      { id_task: "TASK_SPEC_1", descripcion: "Especificación de Casos de Uso", agent: "r-use-case-especification", state: "PENDING" },
      { id_task: "TASK_UC_REVIEW_SPEC_1", descripcion: "Revisión humana de la especificación de casos de uso (en lote, por muestra)", agent: "r-orquestador", state: "PENDING" }
    ]
  })
'
```

## Escritura — inicialización dinámica (ejemplo del módulo ingestion)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.tasks.insertOne({
    id: crypto.randomUUID(),
    project_id: "<PROJECT_ID>",
    module: "ingestion",
    tasks: [
      { id_task: "TASK_INGEST_1", descripcion: "Normalización de fuente: documento_1.pdf", agent: "i-normalizador", state: "IN_PROGRESS" },
      { id_task: "TASK_INGEST_2", descripcion: "Normalización de fuente: grabacion_1.mp3", agent: "i-normalizador", state: "PENDING" }
    ]
  })
'
```

Fuente: `i-orquestador.md` Fase 0.

## Escritura — inicialización dinámica (ejemplo del módulo architecture)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.tasks.insertOne({
    id: crypto.randomUUID(),
    project_id: "<PROJECT_ID>",
    module: "architecture",
    tasks: [
      { id_task: "TASK_COMPONENT_ELIMINATION_1", descripcion: "Creación y eliminación de componentes 4SRS-MSLA (Pasos 1 y 2)", agent: "d-component-elimination", state: "IN_PROGRESS" },
      { id_task: "TASK_COMPONENT_GROUPING_1", descripcion: "Agrupamiento de objetos y nombrado de microservicios candidatos (Fase 3)", agent: "d-component-grouping", state: "PENDING" },
      { id_task: "TASK_COMPONENT_BINDING_1", descripcion: "Verificación de relaciones include/extend entre casos de uso agrupados (Fase 4)", agent: "d-component-binding", state: "PENDING" },
      { id_task: "TASK_SERVICE_ARCH_1", descripcion: "Arquitectura lógica de servicios: participantes y contratos de servicio dirigidos (SoaML)", agent: "d-service-architecture", state: "PENDING" },
      { id_task: "TASK_SERVICE_CONTRACT_1", descripcion: "Definición de contratos de servicio (nombre, interfaces proveedora/consumidora y trazabilidad)", agent: "d-service-contract", state: "PENDING" },
      { id_task: "TASK_SERVICE_CONTRACT_SPEC_1", descripcion: "Especificación fina de contratos de servicio (interfaces, métodos, DTOs, enums y relaciones)", agent: "d-service-contract-specification", state: "PENDING" },
      { id_task: "TASK_SEQUENCE_MODEL_1", descripcion: "Modelado de diagramas de secuencia por caso de uso (workflow de ejecución)", agent: "d-sequence-modeler", state: "PENDING" },
      { id_task: "TASK_MODULARITY_DESIGN_1", descripcion: "Evaluación de modularidad (diseño): Newman Q, Silhouette, LCOM*, WSIC y CBM", agent: "d-orquestador", state: "PENDING" }
    ]
  })
'
```

Fuente: `d-orquestador.md` Fase 0 (cadena 4SRS-MSLA de 4 fases: identificación local por UC, consolidación global, agrupamiento y nombrado/asociación + representación SoaML)

## Escritura — actualización granular a DONE

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.tasks.updateOne(
    { project_id: "<PROJECT_ID>", module: "requirements", "tasks.id_task": "<ID_TASK_ACTUAL>" },
    { $set: { "tasks.$.state": "DONE" } }
  )
'
```

Fuente: `r-orquestador.md` Fase 0 + Mecanismos Transversales.
