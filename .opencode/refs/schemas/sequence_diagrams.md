# sequence_diagrams — esquema autoritativo

Colección: `sequence_diagrams`. **Un documento por `(project_id, module: "architecture")`.**

```json
{
  "id": "UUID",
  "project_id": "UUID",
  "module": "architecture",
  "operation_calls": [{"use_case_id": "caso de la secuencia", "operation_id": "operación del catálogo", "from": "alias", "to": "alias", "interaction_id": "id global externo o null", "trigger_id": "id global de trigger o null", "flow": "flujo o null", "step": "paso o null"}],
  "sequences": [
    {
      "use_case_id": "UC-xxx",
      "title": "nombre del caso de uso",
      "service_name": "servicio responsable (phase3_grouping)",
      "contracts": [{"contract_name": "contrato en el que participa", "role": "provider | consumer"}],
      "participants": [{"alias": "alias del plan de frontera o Gateway", "name": "nombre real"}],
      "steps": [
        {"type": "message", "from": "alias", "to": "alias", "kind": "sync | async | reply", "label": "firma canónica o tipo de retorno"},
        {"type": "note", "over": ["alias"], "text": "paso descriptivo"},
        {"type": "fragment", "operator": "opt | alt | loop | break | par | critical", "operands": [{"guard": "condición", "steps": []}]}
      ]
    }
  ],
  "date": "Date"
}
```

- Inmutabilidad estricta: no agregar, omitir ni renombrar campos.
- **Una secuencia por cada `use_case_specification`** (proyecto con 37 casos → 37 elementos en `sequences`), ordenadas por `use_case_id`, sin repetir caso. Incluye internos, hojas, intermedios y temporales: un caso sin contrato lleva `contracts: []` y su ejecución canónica igual. No sustituir la ejecución por notas.
- Cada secuencia modela el workflow de su caso con trazabilidad `UC → microservicio (phase3_grouping)` + `contrato provider/consumer (service_contracts)` + `método (catálogo)`; nunca contradictoria ni con elementos que no existan en las fuentes. `service_name` es el de `phase3_grouping`; `contracts` usa `contract_name`/`role` de `service_contracts`/`service_architecture`.
- **Pasos.** `message` con `kind`: `sync` (llamada), `async` (solo si la fuente la declara asíncrona; no inferir) o `reply` (retorno al invocador, con el tipo de retorno en `label`). `note` para pasos descriptivos sin método; la ejecución de un include/extend nunca es una nota: es un mensaje con la firma canónica del caso ejecutado (interno: del servicio a sí mismo; extend: dentro de un `opt`/`alt`/`break`), con su registro en `operation_calls` (A2, BIT-220). `fragment` para flujos alternativos, opcionales, repetidos o de excepción: cada operando tiene su `guard` (obligatoria en `opt`, `alt`, `loop` y `break`) y sus propios `steps`, que pueden anidar fragmentos. Todo alias usado en `from`, `to` y `over` está declarado en `participants`. Las barras de ejecución no se declaran: el dibujo las deduce.
- La lectura y la escritura se filtran siempre por `project_id` y `module: "architecture"`.
- No incluir actores humanos, URLs, rutas REST, verbos HTTP, cabeceras ni código de implementación: la secuencia modela el workflow lógico entre interfaces/microservicios.
- Sin PlantUML ni otra notación de diagrama: la imagen la dibuja `.opencode/tools/views/sequence-svg.mjs` (vía `render-views.mjs`) desde `sequences`.

## Fuentes de lectura

| Colección                          | Esquema autoritativo                                          | Uso                                                          |
| ---------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------ |
| `components_derivation`            | `.opencode/refs/schemas/components_derivation.md`             | `phase3_grouping` (UC→microservicio `service_name`/`group_id`) + `phase4_associations` (UC cruza `cross`/`internal`, `source_port`/`target_port`) |
| `service_contracts`                | `.opencode/refs/schemas/service_contracts.md`                 | Mapa caso de uso → interfaz (`use_case_ids`, provider/consumer) |
| `service_contract_specifications`  | `.opencode/refs/schemas/service_contract_specifications.md`   | Interfaces, métodos (firmas) y trazabilidad por caso de uso   |
| `use_case_specification`           | `.opencode/refs/schemas/use_case_specification.md`            | Flujos principal, opcionales, alternativos (ramas) y excepción |
| `use_case_model`                   | `.opencode/refs/schemas/use_case_model.md`                    | Nombres de los casos de uso                                  |
| `consolidations`                             | `.opencode/refs/schemas/consolidations.md`                              | Requisitos `REQ-C` referenciados en los pasos y métodos          |

> No consultar colecciones que no tengan un esquema autoritativo en `.opencode/refs/schemas/`. Si se incorpora una nueva fuente, crear primero su schema.

## Lectura

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.sequence_diagrams.findOne({ project_id: "<PROJECT_ID>", module: "architecture" })
'
```

## Escritura — upsert por proyecto y módulo

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.sequence_diagrams.updateOne(
    { project_id: "<PROJECT_ID>", module: "architecture" },
    {
      $setOnInsert: { id: crypto.randomUUID() },
      $set: {
        project_id: "<PROJECT_ID>",
        module: "architecture",
        operation_calls: [ /* referencias a llamadas presentes en sequences */ ],
        sequences: [ /* una secuencia por caso de uso, ordenadas por use_case_id */ ],
        date: new Date()
      }
    },
    { upsert: true }
  )
'
```

Fuente: `d-sequence-modeler.md`. Validación: `validate-sequences.mjs` (estructura y doble retorno) y `validate-service-specifications.mjs --stage sequences` (correspondencia con el catálogo).

## Catálogo y límites

Leer service_specifications y boundary_plan. `operation_calls` registra cada ejecución/puerto externo representado; no sustituye a la secuencia. Usar los alias del plan de frontera (service.alias, external_system.alias, activation.alias) y `Gateway`; en `participants`, `name` es el nombre real del catálogo para ese alias. Cada mensaje de catálogo tiene `kind: "sync"` (o `async` si la fuente lo declara) y `label` exactamente igual a `<name>(<parametro>: <tipo>, ...): <return_type>`, y una entrada en `operation_calls` con el mismo `from`/`to`. No inventar firmas. Cada caso tiene una llamada de ejecución; triggers temporales desde su alias, externos desde el sistema externo, humanos desde Gateway; casos solo internos mediante llamada a sí mismo o desde el servicio invocador. Outbound en el paso citado y con interaction_id; inbound enlazado a su ejecución. Consultas de datos conservan su contrato y evidencia.
