# service_architecture — esquema autoritativo

Colección: `service_architecture`. Un documento por `(project_id, module: "architecture")`.

```json
{
  "id": "UUID",
  "project_id": "UUID",
  "module": "architecture",
  "service_architecture": [
    {
      "contract_service": {
        "name": "string (determinista: <Consumidor>To<Proveedor>, ej. OrderServiceToStockService; público: GatewayTo<Servicio>)",
        "kind": "string (inter_service | public)",
        "participants": [
          {
            "id": "string (package_id del participante)",
            "name": "string (name del package, ej. OrderService)",
            "role": "consumer"
          },
          {
            "id": "string (package_id del participante)",
            "name": "string (name del package, ej. StockService)",
            "role": "provider"
          }
        ]
      }
    }
  ],
  "boundary_plan": {
    "ok": true, "errors": [], "warnings": [],
    "services": [{"group_id":"id", "service_name":"nombre", "alias":"S_hex", "use_case_ids":["UC"]}],
    "external_systems": [{"external_system_id":"EXT:id", "name":"nombre", "alias":"E_hex"}],
    "links": [{"port_id":"PORT:id", "alias":"P_hex", "group_id":"id", "external_system_id":"EXT:id", "direction":"inbound | outbound", "interaction_ids":["id global"]}],
    "activations": [{"trigger_id":"id global", "use_case_id":"UC", "group_id":"id", "kind":"temporal", "actor_id":"ACT", "req_id":"REQ-C", "description":"inicio", "name":"nombre del actor", "alias":"T_hex"}],
    "triggers": [{"trigger_id":"id global", "use_case_id":"UC", "group_id":"id", "kind":"human | external | temporal", "actor_id":"ACT", "req_id":"REQ-C", "description":"inicio", "external_system_id":"solo para external"}],
    "interactions": [{"interaction_id":"id global", "use_case_id":"UC", "group_id":"id", "external_system_id":"EXT:id", "port_id":"PORT:id", "direction":"inbound | outbound", "flow":"main/variante", "step":1, "req_id":"REQ-C", "text":"cita del paso"}]
  },
  "date": "Date"
}
```

- Esquema estricto e inmutable: no agregar, omitir ni renombrar campos.
- `service_architecture` contiene un objeto por contrato de servicio dirigido; no aplanar el objeto `contract_service`.
- **Derivación (extensión MSLA → SoaML).** Cada contrato se deriva **mecánicamente** de `components_derivation.phase4_associations`: se toman las relaciones con `scope: "cross"` (grupos distintos) y se agrupan por par **dirigido** `(source_group, target_group)`.
  - `source_group` (el caso de uso que invoca) → **consumidor**.
  - `target_group` (el caso de uso invocado) → **proveedor**.
  - N relaciones cross entre el mismo par dirigido colapsan en **un único contrato** (`<Consumidor>To<Proveedor>`).
  - Si existen relaciones A→B y B→A, son **dos contratos distintos** (uno por dirección).
  - A las relaciones de ejecución `include`/`extend` se unen las entradas cross de `phase4_data_dependencies`: consumidor=`consumer_group`, proveedor=`owner_group`. Ambas fuentes se colapsan por el mismo par dirigido.
- Cada contrato tiene exactamente **dos** participantes: uno con `role: "consumer"` (el `source_group`) y uno con `role: "provider"` (el `target_group`). `id` es el `group_id` y `name` es el `service_name` del group en `components_derivation` phase 3 (`phase3_grouping`).
- **Contratos públicos (`kind: "public"`).** Un contrato `GatewayTo<Servicio>` por cada servicio con casos de uso que dispara un actor humano (los de actores `sistema_externo` o `disparador_interno` no se exponen), los llame o no otro caso (la interfaz del servicio hacia fuera; Santos et al., 2019, Fig. 5b). Su consumidor es el participante externo `{ id: "GATEWAY", name: "Gateway", role: "consumer" }` (no es un grupo de Fase 3) y su proveedor el servicio. Se calculan con `node .opencode/tools/planning/topo.mjs --mode public`; los contratos entre servicios llevan `kind: "inter_service"`.
- Cero contratos `inter_service` es un resultado válido (servicios que no se llaman entre sí): no bloquea el módulo; se declara.
- El contrato **no** almacena casos de uso ni requisitos: la trazabilidad la materializa `d-service-contract` a partir de `phase4_associations` y `phase4_data_dependencies`.
- Los diagramas no se guardan aquí: las vistas en SVG las genera `.opencode/tools/views/render-views.mjs` desde estos datos.
- No incluir métodos, endpoints, verbos HTTP, canales, DTOs, protocolos ni decisiones de implementación.
- La escritura es un `upsert` por `project_id` y `module: "architecture"`, preservando `id` cuando el documento ya existe.

## Fuentes de lectura

| Colección                | Esquema autoritativo                               | Uso                                        |
| ------------------------ | -------------------------------------------------- | ------------------------------------------ |
| `components_derivation`  | `.opencode/refs/schemas/components_derivation.md`  | Groups `phase3_grouping` (participantes) + `phase4_associations` (contratos) |
| `components_derivation`  | `.opencode/refs/schemas/components_derivation.md`  | Relaciones `cross` (contratos dirigidos)   |

> No consultar colecciones que no tengan un esquema autoritativo en `.opencode/refs/schemas/`. Si se incorpora una nueva fuente, crear primero su schema.

## Lectura

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.service_architecture.findOne({ project_id: "<PROJECT_ID>", module: "architecture" })
'
```

## Escritura — upsert por proyecto y módulo

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.service_architecture.updateOne(
    { project_id: "<PROJECT_ID>", module: "architecture" },
    {
      $setOnInsert: { id: crypto.randomUUID() },
      $set: {
        project_id: "<PROJECT_ID>",
        module: "architecture",
        service_architecture: [ /* contratos de servicio dirigidos */ ],
        boundary_plan: { /* salida íntegra de boundary-plan.mjs */ },
        date: new Date()
      }
    },
    { upsert: true }
  )
'
```

Fuente: `d-service-architecture.md`.

## Límite del sistema

`boundary_plan` se copia de `boundary-plan.mjs --project`: todos los grupos (también aislados), sistemas externos, enlaces dirigidos por puerto y activaciones temporales. No son contratos inter_service ni public adicionales. El diagrama incluye grupos dentro del límite y sistemas/disparadores fuera; entradas externas apuntan al servicio y salidas al externo. Las firmas se agregan en el catálogo de Fase 7. El plan se valida contra las entradas, no se infiere de diagramas. Los consumidores de métricas consideran solo grupos de Fase 3 como microservicios.
