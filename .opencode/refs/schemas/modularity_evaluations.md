# modularity_evaluations — esquema autoritativo

Colección: `modularity_evaluations`. **Un documento por `project_id`.** Guarda la traza
determinista de la evaluación de modularidad (cohesión + acoplamiento) del sistema derivado.
La escribe el script determinista `.opencode/tools/metrics/modularity.mjs` (skill
`modularity-executer`), invocado por `d-orquestador` (métricas de diseño; `sdbi` queda
siempre `null`, pues no hay código); **nunca** la escribe un LLM ni una transcripción manual.

```json
{
  "id": "UUID",
  "project_id": "UUID",
  "measurements": {
    "modularity": "number | null",
    "modularity_full": "number | null",
    "silhouette": "number | null",
    "lcom": "number | null",
    "wsic": "number | null",
    "cbm": "number | null",
    "cycles": "number | null",
    "sdbi": "number | null"
  },
  "services": [
    {
      "service_name": "string",
      "wsic": "number | null",
      "lcom": "number | null",
      "cbm": "number | null",
      "sdbi": "number | null"
    }
  ],
  "dependency_cycles": {
    "services": "number", "dependencies": "number", "cycles": "number",
    "groups": [["string (servicios de cada ciclo)"]], "services_in_cycles": "number"
  },
  "decompositions": {
    "areas | clustering": {
      "run": "number (corrida de clustering_evaluations)",
      "n_groups": "number",
      "uml":  { "q": "number", "edges": "number", "cross": "number" },
      "flow": { "q": "number", "edges": "number", "cross": "number" },
      "full": { "q": "number", "edges": "number", "cross": "number" },
      "sizes": ["number (casos por grupo, de mayor a menor)"], "ned": "number | null (fracción de casos en grupos dentro de ned_range)", "ned_range": ["number", "number"],
      "service_dependencies": { "services": "number", "dependencies": "number", "cycles": "number", "groups": [["string"]], "services_in_cycles": "number" },
      "random": {
        "n": "number (particiones aleatorias, 5000 por defecto)", "seed": "number (7 por defecto)", "sizes": ["number"],
        "uml | flow | full": { "observed": "number", "mean": "number", "sd": "number", "p95": "number", "max": "number", "p": "number", "z": "number | null" }
      }
    }
  },
  "notes": ["string"],
  "date": "Date"
}
```

- Esquema estricto e inmutable. Todas las claves en **inglés**.
- **Solo valores medidos.** El documento no guarda umbrales ni veredictos («cumple» / «no cumple»): la interpretación contra la literatura se hace fuera del pipeline (`METRICAS-MODULARIDAD.md` y la tesis; F-05). Los documentos de corridas anteriores pueden traer `thresholds` y `summary`; el script los quita al recalcular.
- **`measurements`** = el **medido general** por métrica:
  - `modularity` y `silhouette` son de **sistema** (valor único; se **leen** de
    `clustering_evaluations.metrics`). `modularity` solo ve `include`/`extend`.
  - `modularity_full` es la Q de Newman **recalculada** sobre el grafo completo de la Fase 4
    (`include` + `extend` + `flow`; cada relación pesa 1, así que dos `flow` por entidades distintas entre el
    mismo par pesan 2). Es la que mide el acoplamiento real entre servicios.
  - `lcom`, `wsic`, `cbm` son **por servicio**: el medido general es el **peor caso (máximo)**
    entre los servicios.
  - `sdbi` es una **razón de sistema** (conexiones a BD compartida / total).
- **`services`** = desglose por servicio (explica de dónde sale el medido general). Se **fusiona por
  `service_name`**: si el nombre del servicio de diseño y el de la app de código coinciden, es una
  sola entrada; si difieren, aparecen como entradas separadas (mismo proyecto).
- **`cycles`** = número de ciclos de dependencia entre servicios (componentes fuertemente conexas de 2 o más
  servicios en el grafo consumidor → proveedor de los contratos `inter_service`; los públicos del gateway no
  cuentan). `dependency_cycles` da el detalle (qué servicios forman cada ciclo).
- **`decompositions`** = Q de la última corrida de cada estrategia (áreas y clustering) sobre los tres grafos
  (`uml`, `flow`, `full`) con las mismas aristas, con `edges` (peso total) y `cross` (peso que cruza grupos).
  Es la comparación de OE3.
  `service_dependencies` = dependencias y ciclos entre servicios **de cada partición**, calculados desde el grafo completo sin contratos (include/extend: del caso que ejecuta al ejecutado; flow: del consumidor al caso relacionado). Así se comparan también las descomposiciones no elegidas. Es una aproximación: en los contratos, el proveedor de una consulta es el dueño del dato (D-028). En la corrida final, para la partición elegida coincide con `dependency_cycles`, que se calcula desde los contratos.
  `random` es la referencia con particiones aleatorias: se barajan los casos de uso conservando los tamaños de
  grupo y se calcula la misma Q (la misma partición aleatoria para los tres grafos). `p` = fracción de
  particiones aleatorias con Q ≥ la observada (con corrección +1; el mínimo con 5 000 es 0,0002); `z` = (observada − media) / sd.
  Con semilla fija es reproducible. Reportar `p` y `z`: el `max` del azar es inestable entre semillas.
- El documento es **acumulativo**: el módulo de arquitectura escribe las métricas de diseño y el
  de implementación escribe `sdbi`; el script **fusiona** por `project_id` (no pisa lo ya escrito).

## Lectura

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.modularity_evaluations.findOne({ project_id: "<PROJECT_ID>" })
'
```

## Escritura — upsert por project_id (con fusión)

El script lee el documento existente, lo fusiona (measurements por métrica, services por
`service_name`) y hace:

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.modularity_evaluations.updateOne(
    { project_id: "<PROJECT_ID>" },
    { $setOnInsert: { id: crypto.randomUUID() }, $set: { project_id: "<PROJECT_ID>", measurements: { /* ... */ }, services: [ /* ... */ ], notes: [ /* ... */ ], date: new Date() }, $unset: { thresholds: "", summary: "" } },
    { upsert: true }
  )
'
```

Fuente: `.opencode/tools/metrics/modularity.mjs` (skill `modularity-executer`). Umbrales de
literatura en `METRICAS-MODULARIDAD.md`.
