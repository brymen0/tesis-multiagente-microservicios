---
name: modularity-executer
description: Calcula de forma determinista las métricas de modularidad (cohesión y acoplamiento) del sistema derivado —Newman Q, Silhouette, LCOM*, WSIC, CBM (diseño) y SDBI (código)— leyendo MongoDB y el monorepo con el script modularity.mjs, y persiste un documento por proyecto en modularity_evaluations
license: MIT
compatibility: opencode
metadata:
  audience: developers
  category: quality
  tool: node-mongosh
---

## Lo que hago

- Ejecuto el script `.opencode/tools/metrics/modularity.mjs`, que calcula de forma **determinista**
  (nunca juicio de un LLM) las métricas de **cohesión** y **acoplamiento** del sistema derivado.
- **Diseño:** leo de MongoDB `clustering_evaluations` (Newman `Q` solo UML y Silhouette — se **leen**),
  `components_derivation` Fase 4 (`modularity_full`: Q sobre `include` + `extend` + `flow`, y `decompositions`:
  Q de áreas y de clustering con referencia de 5 000 particiones aleatorias, semilla 7),
  `service_architecture` (`cbm` y `cycles`, ciclos de dependencia entre servicios) y
  `service_contract_specifications` (`wsic`, `lcom`).
- Armo un documento por proyecto con: **`measurements`** (el medido
  general por métrica; el de las métricas por servicio es el **peor caso = máximo**), **`services`**
  (desglose por servicio). Solo valores: sin umbrales ni veredictos; la interpretación se hace fuera del pipeline.
- Con `--persist` escribo/actualizo `modularity_evaluations` **fusionando por `project_id`** (un solo
  documento por proyecto; las fases de diseño y código acumulan sin pisarse). Sin `--persist` es solo lectura.
- Emito por **stdout un JSON**; no genero archivos `.md`.

## Cuándo usarme

- **Diseño** — en `d-orquestador`, tras la especificación de contratos (Fase 9-bis), cuando existen
  `clustering_evaluations`, `service_architecture` y `service_contract_specifications`.

---

## Instrucciones y reglas de ejecución

### 1. Comandos

```bash
# Métricas de diseño (artefactos de MongoDB)
node .opencode/tools/metrics/modularity.mjs --project "<PROJECT_ID>" --level design --persist   # además persiste en modularity_evaluations
```

### 2. Parámetros

- `--project <ID>`: obligatorio.
- `--level design`: nivel usado en este proyecto (por defecto). `code`/`all` quedan sin uso: el alcance de la tesis termina en el diseño y no hay monorepo.
- `--persist`: fusiona y escribe en `modularity_evaluations`.

### 3. Salida

- **stdout:** `{ project_id, persisted, doc: { measurements, services[], notes[], decompositions, dependency_cycles } }`.
- **MongoDB (solo con `--persist`):** el documento único del `project_id`, fusionado.

### 4. Reglas

- El cálculo es **determinista** (aritmética pura; sin LLM). No lo sustituyas por juicio del modelo.
- **Solo lectura** de las fuentes (`clustering_evaluations`, `service_architecture`,
  `service_contract_specifications`); con `--persist` solo escribe
  `modularity_evaluations`.
- No ejecutes `deleteOne`, `deleteMany`, `drop` ni `dropDatabase`.
- Filtra siempre por `project_id`.
- Si falta un artefacto fuente, la métrica queda en `null` (no es error); revisa `notes[]`.
- `modularity` y `silhouette` se **leen** de `clustering_evaluations`; no se recalculan aquí.
