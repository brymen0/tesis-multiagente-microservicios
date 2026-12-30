# service_contract_specifications — esquema autoritativo

Colección: `service_contract_specifications`. **Un documento por contrato de servicio especificado**, con clave lógica `(project_id, module: "architecture", service_contract_id)`.

```json
{
  "id": "UUID",
  "project_id": "UUID",
  "module": "architecture",
  "service_contract_id": "UUID (id del documento en service_contracts)",
  "contract_name": "string",
  "interfaces": [
    {
      "interface_id": "string (ej. IF-001, único dentro del documento)",
      "interface_name": "string (coincide con interface_name de service_contracts)",
      "service_name": "string (coincide con service_name de service_contracts)",
      "role": "provider | consumer",
      "stereotype": "providerInterface | consumerInterface",
      "methods": [
        {
          "operation_id": "EXEC:<id_uc> o null (consulta de datos)",
          "method_id": "string (ej. M-001, único dentro del documento)",
          "name": "string",
          "parameters": [
            { "name": "string", "type": "string (DTO, enum o primitivo)" }
          ],
          "return_type": "string (DTO, enum o primitivo; 'void' si no retorna)",
          "traceability": {
            "use_case_id": "string | null",
            "data_dependency_ids": ["string"],
            "requirements": ["string"]
          }
        }
      ]
    }
  ],
  "dtos": [
    {
      "dto_id": "string (ej. DTO-001, único dentro del documento)",
      "name": "string",
      "kind": "DTO | ENTITY | VALUE_OBJECT",
      "fields": [
        { "name": "string", "type": "string (DTO, enum o primitivo)" }
      ]
    }
  ],
  "enums": [
    {
      "enum_id": "string (ej. ENUM-001, único dentro del documento)",
      "name": "string",
      "values": ["string"]
    }
  ],
  "relationships": [
    {
      "relation_id": "string (ej. REL-001, único dentro del documento)",
      "type": "ASSOCIATION | DEPENDENCY | REALIZATION | INHERITANCE",
      "source_id": "string (interface_id, dto_id o enum_id)",
      "target_id": "string (interface_id, dto_id o enum_id)",
      "label": "string | null",
      "multiplicity_source": "string | null",
      "multiplicity_target": "string | null"
    }
  ],
  "date": "Date"
}
```

- Inmutabilidad estricta: no agregar, omitir ni renombrar campos.
- `service_contract_id` referencia el `id` del documento de `service_contracts` que se especifica; `contract_name` coincide con el de ese documento.
- Los identificadores (`interface_id`, `method_id`, `dto_id`, `enum_id`, `relation_id`) son únicos dentro del documento.
- **Trazabilidad obligatoria.** Todo método debe tener trazabilidad a `use_case_id`/`requirements`, y **todo requisito de la interfaz del contrato origen debe quedar cubierto por al menos un método** de esa interfaz. Ningún requisito queda sin método.
- **Tipos referenciados.** Todo tipo usado en `parameters`, `return_type` o `fields` debe existir en `dtos` o `enums` del mismo documento, o ser un primitivo conocido. Toda relación debe apuntar a un `interface_id`, `dto_id` o `enum_id` existente.
- **Interfaces.** Exactamente una interface con `role: "provider"` (`stereotype: "providerInterface"`) y una con `role: "consumer"` (`stereotype: "consumerInterface"`), alineadas con las del contrato de `service_contracts` (`interface_name`, `service_name` y `role` coinciden).
- **Métodos.** Las firmas describen métodos de software con parámetros y retorno; `return_type` es `"void"` cuando el método no retorna valor. No se incluyen URLs, rutas REST, verbos HTTP, protocolos ni código de implementación.
- `dtos` describe las estructuras de datos de entrada/salida (sus `fields`), no tablas de base de datos ni esquemas de persistencia.
- Los diagramas no se guardan aquí: las vistas en SVG las genera `.opencode/tools/views/render-views.mjs` desde estos datos.

## Fuentes de lectura

| Colección                | Esquema autoritativo                                        | Uso                                                       |
| ------------------------ | ----------------------------------------------------------- | --------------------------------------------------------- |
| `service_contracts`      | `.opencode/refs/schemas/service_contracts.md`               | Interfaces (nombre/servicio/rol) y requisitos del contrato |
| `domain_model`           | `.opencode/refs/schemas/domain_model.md`                    | Entidades y atributos para derivar DTOs y tipos           |
| `use_case_specification` | `.opencode/refs/schemas/use_case_specification.md`          | Semántica de los flujos y trazabilidad por paso           |
| `consolidations`                   | `.opencode/refs/schemas/consolidations.md`                            | Requisitos `REQ-C` asociados a cada método                   |

> No consultar colecciones que no tengan un esquema autoritativo en `.opencode/refs/schemas/`. Si se incorpora una nueva fuente, crear primero su schema.

## Lectura

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.service_contract_specifications.find({ project_id: "<PROJECT_ID>", module: "architecture" }).toArray()
'
```

Lectura de una especificación puntual:

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.service_contract_specifications.findOne({ project_id: "<PROJECT_ID>", module: "architecture", service_contract_id: "<SERVICE_CONTRACT_ID>" })
'
```

## Escritura — upsert por (project_id, module, service_contract_id)

Un `updateOne` por contrato especificado; repetir el patrón para cada contrato.

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.service_contract_specifications.updateOne(
    { project_id: "<PROJECT_ID>", module: "architecture", service_contract_id: "<SERVICE_CONTRACT_ID>" },
    {
      $setOnInsert: { id: crypto.randomUUID() },
      $set: {
        project_id: "<PROJECT_ID>",
        module: "architecture",
        service_contract_id: "<SERVICE_CONTRACT_ID>",
        contract_name: "<CONTRACT_NAME>",
        interfaces: [ /* ... */ ],
        dtos: [ /* ... */ ],
        enums: [ /* ... */ ],
        relationships: [ /* ... */ ],
        date: new Date()
      }
    },
    { upsert: true }
  )
'
```

Fuente: `d-service-contract-specification.md`.

- **** método de ejecución: `use_case_id` y `data_dependency_ids: []`. Consulta: `use_case_id: null`, referencias a dependencias del contrato y requisitos sustentados por sus pasos. Toda dependencia cross debe tener consulta en el proveedor dueño. Puede compartirse consulta si las necesidades son compatibles. La regla de un método por caso inbound solo aplica a ejecución. Paso sin `req_id`: reportar trazabilidad incompleta, sin inventarlo. Leer también Fase 4 de `components_derivation`.

## Operaciones canónicas

Antes de contratos se genera el catálogo por servicio (`service_specifications.md`). Cada método de ejecución copia operation_id, nombre, parámetros y retorno de la operación canónica del proveedor. Las consultas llevan operation_id=null y su trazabilidad data_dependency_ids existente. La ejecución se identifica por use_case_id; una consulta no la sustituye. No incorporar métodos outbound a contratos internos/públicos. Los tipos del catálogo se reutilizan con idéntica definición. Catálogo requerido en nuevas corridas, aunque no haya contratos.
