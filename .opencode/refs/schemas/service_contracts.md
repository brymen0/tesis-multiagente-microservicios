# service_contracts — esquema autoritativo

Colección: `service_contracts`. **Un documento por contrato de servicio**, con clave lógica `(project_id, module: "architecture", contract_name)`.

```json
{
  "id": "UUID",
  "project_id": "UUID",
  "module": "architecture",
  "contract_name": "string",
  "data_dependency_ids": ["string (dependencias cross de Fase 4 del par dirigido)"],
  "provider_interface": {
    "interface_name": "string (ej. StockProvider)",
    "service_name": "string (microservicio que la implementa, ej. StockService)",
    "role": "provider",
    "use_case_ids": ["string"],
    "requirements": ["string"]
  },
  "consumer_interface": {
    "interface_name": "string (ej. OrderConsumer)",
    "service_name": "string (microservicio que la implementa, ej. OrderService)",
    "role": "consumer",
    "use_case_ids": ["string"],
    "requirements": ["string"]
  },
  "date": "Date"
}
```

- Inmutabilidad estricta: no agregar, omitir ni renombrar campos.
- Un contrato de servicio sigue la relación SOA 1:1 **dirigida**: **exactamente un `provider_interface` y un `consumer_interface`**. Cada contrato es una única dirección; si existen relaciones en ambos sentidos entre los mismos dos servicios, son **dos contratos** distintos (uno por dirección).
- `contract_name` es único por proyecto y módulo; coincide con el nombre del contrato de `service_architecture` (`<Consumidor>To<Proveedor>`).
- `interface_name` es el nombre de la interfaz (el puerto); es libre y no lleva prefijo obligatorio. `service_name` es el microservicio participante que la implementa o consume; coincide con el `name` del participante correspondiente de `service_architecture`.
- `role` es explícito en cada interfaz (`provider` en una, `consumer` en la otra).
- `use_case_ids` y `requirements` son la trazabilidad de cada interfaz, derivada de `components_derivation.phase4_associations` (relaciones `scope: "cross"` del par dirigido):
  - **`provider_interface` (puerto de entrada / inbound port):** los casos de uso **invocados** (`target_uc` del `target_group`) y sus requisitos `REQ-C`. Estos son los controladores que se materializarán como métodos.
  - **`consumer_interface` (puerto de salida / outbound port):** los casos de uso que **invocan** (`source_uc` del `source_group`). Normalmente queda vacío (`[]`), porque el consumidor solo llama al proveedor; solo lleva contenido si el proveedor invoca un caso de uso del consumidor en esta misma dirección.
    - El consumo se registra en `data_dependency_ids`; no añade casos inbound. Un contrato solo de consulta puede tener listas de casos/requisitos vacías: su respaldo está en las dependencias y su evidencia.
  - Todo requisito vive en exactamente una de las dos interfaces; ninguno queda sin asignar ni duplicado.
- **Contratos públicos** (`GatewayTo<Servicio>`, `kind: "public"` en `service_architecture`): `provider_interface.use_case_ids`/`requirements` = los casos de uso y `REQ-C` que da `node .opencode/tools/planning/topo.mjs --mode public` para ese servicio (los que dispara un actor y ningún caso llama); `consumer_interface` = `{ service_name: "Gateway", use_case_ids: [], requirements: [] }`. Un caso de uso puede estar en su contrato público y, además, como destino de un contrato entre servicios.
- Este schema **no modela métodos, puertos, DTOs, tipos ni protocolos**: solo nombra el contrato y sus dos interfaces y reparte la trazabilidad. El detalle de firmas, parámetros y tipos corresponde al agente especificador (`service_contract_specifications`).
- Los diagramas no se guardan aquí: las vistas en SVG las genera `.opencode/tools/views/render-views.mjs` desde estos datos.
- No incluir HTTP en este schema (ni rutas, ni verbos, ni protocolos).

## Fuentes de lectura

| Colección                | Esquema autoritativo                               | Uso                                              |
| ------------------------ | -------------------------------------------------- | ------------------------------------------------ |
| `service_architecture`   | `.opencode/refs/schemas/service_architecture.md`   | Contratos macro dirigidos, participantes         |
| `components_derivation`  | `.opencode/refs/schemas/components_derivation.md`  | Reparto de casos de uso por lado (`phase4_associations`) |
| `use_case_specification` | `.opencode/refs/schemas/use_case_specification.md` | Flujos detallados y semántica de cada paso       |
| `use_case_model`         | `.opencode/refs/schemas/use_case_model.md`         | Actores, casos de uso y relaciones               |
| `consolidations`                   | `.opencode/refs/schemas/consolidations.md`                   | Requisitos `REQ-C` asociados a cada caso de uso     |

> No consultar colecciones que no tengan un esquema autoritativo en `.opencode/refs/schemas/`. Si se incorpora una nueva fuente, crear primero su schema.

## Lectura

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.service_contracts.find({ project_id: "<PROJECT_ID>", module: "architecture" }).toArray()
'
```

Lectura de un contrato puntual:

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.service_contracts.findOne({ project_id: "<PROJECT_ID>", module: "architecture", contract_name: "<CONTRACT_NAME>" })
'
```

## Escritura — upsert por (project_id, module, contract_name)

Un `updateOne` por contrato dirigido; repetir el patrón para cada contrato derivado.

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.service_contracts.updateOne(
    { project_id: "<PROJECT_ID>", module: "architecture", contract_name: "<CONTRACT_NAME>" },
    {
      $setOnInsert: { id: crypto.randomUUID() },
      $set: {
        project_id: "<PROJECT_ID>",
        module: "architecture",
        contract_name: "<CONTRACT_NAME>",
        data_dependency_ids: [ /* ... */ ],
        provider_interface: {
          interface_name: "<INTERFACE_NAME>",
          service_name: "<SERVICE_NAME>",
          role: "provider",
          use_case_ids: [ /* ... */ ],
          requirements: [ /* ... */ ]
        },
        consumer_interface: {
          interface_name: "<INTERFACE_NAME>",
          service_name: "<SERVICE_NAME>",
          role: "consumer",
          use_case_ids: [ /* ... */ ],
          requirements: [ /* ... */ ]
        },
        date: new Date()
      }
    },
    { upsert: true }
  )
'
```

Fuente: `d-service-contract.md`.

- `data_dependency_ids` contiene exactamente las dependencias cruzadas del par consumidor/dueño. Los contratos públicos llevan `[]`. Los requisitos de consultas se trazan desde el paso de consumo, no desde todos los requisitos del caso relacionado; no equivalen a ejecutar el caso consumidor.

Los contratos no son la lista total de operaciones. Casos internos/temporales y puertos externos viven en el catálogo por servicio (`service_specifications.md`), sin contratos ficticios con el Temporizador ni exposición automática por Gateway. Los métodos de ejecución de estos contratos reutilizan operaciones canónicas al especificarse.
