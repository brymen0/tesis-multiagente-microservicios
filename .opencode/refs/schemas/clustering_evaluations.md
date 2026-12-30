# clustering_evaluations — esquema autoritativo

Colección: `clustering_evaluations`. Un documento por `(project_id, run)`. Guarda la **traza determinista** de cada **propuesta de reparto** de casos de uso en grupos que sustenta la Fase 3 (4SRS-MSLA): por clustering o por áreas funcionales. Es escrita por el contenedor `tesis_clustering` (script `cluster_use_cases.py`), **nunca** por un LLM.

```json
{
  "id": "string (CLUST-<project_id>-<run>)",
  "project_id": "UUID",
  "module": "architecture",
  "phase": "3",
  "run": "number (correlativo por proyecto)",
  "strategy": "string (clustering | areas)",
  "area_source": "string | null (model: áreas del modelo de casos de uso; file: archivo --areas-file; null: sin áreas)",
  "model": "string (modelo de embeddings, ej. sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2)",
  "model_revision": "string (revisión fija del modelo)",
  "seed": "number",
  "params": {
    "k_min": "number",
    "k_max": "number",
    "text": "string (nd = nombre y descripción del caso, por defecto; full = texto completo anterior, solo sensibilidad; D-048)",
    "weights": { "embedding": "number", "structural": "number", "data": "number" }
  },
  "proposed_k": "number (clustering: k que maximiza la Silhouette dentro de k_range entre los cortes sin grupos mayores que max_size; si ninguno cumple, el de grupo mayor más chico (D-048); areas: número de áreas)",
  "gap_k": "number | null (clustering: k por mayor salto del dendrograma, solo referencia; null en areas)",
  "granularity_k": "number | null (clustering: casos de uso / target_size, solo referencia; null en areas)",
  "k_range": "{ min_size, max_size, lo, hi, max_group_rule } | null (clustering: rango plausible de k, de 5 a 10 casos de uso por servicio; max_group_rule = true si ningún grupo puede superar max_size, D-048)",
  "target_size": "number (casos de uso por servicio de referencia para granularity_k; por defecto 7, Santos et al.)",
  "selected_k": "number (k efectivo tras la Compuerta Humana)",
  "candidates": [
    { "k": "number", "silhouette": "number", "modularity": "number", "max_group": "number (casos del grupo más grande de ese corte; D-048)" }
  ],
  "metrics": {
    "silhouette": "number | null (null si hay un solo grupo)",
    "modularity": "number (Q de Newman del reparto final sobre el grafo include/extend)",
    "cross_relations": "number (relaciones include/extend que cruzan de grupo = candidatas a contrato)",
    "n_groups": "number",
    "sizes": ["number (casos de uso por grupo, de mayor a menor)"],
    "agreement_with_areas": "{ ari: number, nmi: number } | null (solo clustering y solo si hay áreas)"
  },
  "alternatives": [
    { "k": "number", "silhouette": "number" }
  ],
  "groups": [
    {
      "group_id": "string (GRP-001)",
      "service_name": "string | null (estrategia areas: nombre mecánico a partir del área; clustering: null, lo asigna el agente)",
      "area": "string | null (estrategia areas: el área del grupo; clustering: null)",
      "use_case_ids": ["string"],
      "object_ids": ["string"],
      "areas_breakdown": "object | null (de qué áreas vienen los casos del grupo, ej. { Agenda: 5, Facturación: 3 }; null sin áreas)"
    }
  ],
  "moves": "object | null (ajustes manuales { id_uc: group_id } aplicados tras la compuerta)",
  "human_decision_ref": "string | null (id de human_decisions que cerró la compuerta)",
  "notes": ["string (avisos del post-proceso 4SRS)"],
  "date": "Date"
}
```

- Esquema estricto e inmutable.
- `groups` es la propuesta del algoritmo; en la estrategia por clustering el `service_name` lo asigna `d-component-grouping`; el nombre del servicio vigente vive en `components_derivation.phase3_grouping`.
- Esta colección es **traza y evidencia de evaluación** (métricas, `k`, alternativas, modelo y seed). No sustituye a `phase3_grouping`.
- Cada corrida del script crea un `run` nuevo; no se sobrescribe el historial.
- **Dos propuestas comparables.** La fase ejecuta el script con `--strategy areas` y con `--strategy clustering`; ambas se evalúan con las mismas funciones (Silhouette sobre la misma matriz de distancia, Q de Newman, relaciones que cruzan, tamaños). Las dos corridas no se influyen: el clustering no lee el área.
- **Qué corrida vale.** El bloque de Fase 3 (`components_derivation`) registra el `run` del que proviene el reparto (`source_run`) y su estrategia. `modularity.mjs` lee esa corrida; sin ese dato, la más reciente. Si el usuario elige sin ajustar, no se reejecuta el script: se usa la corrida ya calculada (es determinista); solo se reejecuta si cambia `k` o mueve casos, y entonces la corrida nueva es la vigente.
- `gap_k` y `granularity_k` se conservan solo como referencia: el mayor salto del dendrograma propone un `k` muy pequeño (con 57 casos propuso 3) y no hay un `k` natural (la Silhouette es casi plana). El `k` propuesto es el de Silhouette máxima dentro de un rango plausible de granularidad.

## Verificación (lectura)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.clustering_evaluations.find({ project_id: "<PROJECT_ID>" }).sort({ run: -1 }).limit(1).toArray()
'
```

Fuente: script `.opencode/docker/clustering/cluster_use_cases.py` (contenedor `tesis_clustering`).
