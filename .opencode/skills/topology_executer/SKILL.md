---
name: topology-executer
description: Calcula de forma determinista la interfaz pública de cada microservicio (casos de uso disparados por un actor, los llame o no otro caso, agrupados como contrato GatewayTo<Servicio>), leyendo MongoDB con el script topo.mjs. Solo lectura.
license: MIT
compatibility: opencode
metadata:
  audience: developers
  category: planning
  tool: node-mongosh
---

## Lo que hago

- Ejecuto el script `.opencode/tools/planning/topo.mjs`, que construye el **grafo de llamadas entre casos de uso** y deriva de forma **determinista** (no juicio LLM) la **interfaz pública** de cada microservicio.
- Leo de MongoDB (`use_case_model`, `use_case_specification`, `components_derivation` fases 3/4).
- **Solo lectura:** nunca escribo, actualizo ni elimino documentos. El JSON de salida lo consumen `d-service-architecture` y `d-service-contract`.

## Cuándo usarme

- **`public`** — en `d-service-architecture` (para añadir los contratos `kind: "public"`), en `d-service-contract` y en `d-orquestador` (para verificar que los contratos públicos persistidos coinciden).

---

## Instrucciones y reglas de ejecución

### 1. Comando

```bash
node .opencode/tools/planning/topo.mjs --mode public --project "<PROJECT_ID>"
```

### 2. Reglas de llamada (A llama a B)

| Relación | Dirección |
| :-- | :-- |
| `include` | `source` (incluyente) llama a `target` (incluido) |
| `extend` | el **base** (`target` en el modelo) llama al **extensor** (`source` en el modelo): en ejecución el base ejecuta al extensor |
| `cross` (Fase 4) | `source_uc` (consumidor, quien llama) llama a `target_uc` (proveedor) |
| `flow` (Fase 4) | **se ignora**: es dependencia de datos, no una llamada |

Un caso de uso entra en la interfaz pública de su servicio si **lo dispara un actor humano** (`ASSOCIATION`; los actores `sistema_externo` y `disparador_interno` no cuentan), aunque además lo llame otro caso. Si el que lo llama está en otro grupo, también figura en el contrato entre servicios.

### 3. Salida (`stdout`, JSON)

`{ mode: "public", project_id, consumer: { id, name }, services: [{ group_id, service_name, contract_name, use_case_ids, req_ids }], coverage: { actor_triggered, public_use_cases, services_with_public_interface }, warnings }`.

### 4. Reglas

- **Solo lectura sobre MongoDB.** Filtra siempre por `--project <PROJECT_ID>`.
- El contenedor `tesis_mongodb` debe estar activo.
- Un caso de uso con actor que otro llama queda fuera de la interfaz pública y se reporta en `warnings`.
- Un caso público sin microservicio en `phase3_grouping` se reporta en `warnings`.
