---
name: clustering-executer
description: Ejecuta el clustering determinista de casos de uso (Fase 3, 4SRS-MSLA) corriendo el contenedor Docker tesis_clustering con el script cluster_use_cases.py (solo lectura de fuentes, escribe clustering_evaluations)
license: MIT
compatibility: opencode
metadata:
  audience: developers
  category: machine-learning
  tool: docker-clustering
---

## Lo que hago

- Ejecuto el pipeline determinista de clustering de casos de uso dentro del contenedor Docker `tesis_clustering`.
- Leo de MongoDB los casos de uso, requisitos consolidados (REQ-C), modelo de dominio y objetos consolidados (Fase 2); calculo embeddings (MiniLM multilingüe), distancia combinada, clustering Ward y corte automático de `k`.
- Ofrezco **dos estrategias** de reparto: `clustering` (por parecido) y `areas` (por el área funcional del modelo de casos de uso), con las mismas métricas para compararlas.
- Persisto la traza de la corrida en `clustering_evaluations` y devuelvo por stdout un JSON con `strategy`, `proposed_k`, `gap_k`, `selected_k`, `candidates`, `metrics` (incluye relaciones que cruzan, tamaños y acuerdo con las áreas), `alternatives` y `groups` (`group_id`, `area`, `use_case_ids`, `object_ids`, `areas_breakdown`).
- **Nunca** nombro microservicios ni escribo `phase3_grouping`: eso es responsabilidad del agente `d-component-grouping`.

## Cuándo usarme

Úsame en la **Fase 3 (Agrupamiento y Nombrado)** de la cadena 4SRS-MSLA, cuando existan `components_derivation` fase 2 (`phase2_global_consolidation`) y las especificaciones de casos de uso, y necesites una propuesta determinista de agrupamiento con su `k` y métricas.

---

## Instrucciones y reglas de ejecución

### 1. Construir la imagen (una sola vez)

```bash
docker compose -f .opencode/docker/docker-compose.yml build clustering
```

El modelo `intfloat/multilingual-e5-small` (revisión `614241f6…`, prefijo `query: `, ventana de 512 tokens; D-047) se descarga **en build time** con revisión fija; el runtime es offline y determinista. Cada término de la distancia se normaliza a [0, 1] antes de ponderar y Ward trabaja sobre la raíz (escala métrica); las notas de la corrida informan los pesos efectivos y los textos truncados.

### 2. Ejecutar la corrida (desde la raíz del proyecto de tesis)

```bash
docker compose -f .opencode/docker/docker-compose.yml run --rm clustering \
  --project-id "<PROJECT_ID>" --strategy <clustering|areas>
```

### 3. Parámetros opcionales

- `--dry-run`: calcula y muestra el JSON, pero **no** persiste en `clustering_evaluations`.
- `--weights 0.7,0.2,0.1`: pesos de embedding, estructural y datos (ablación).
- `--k-max N`: límite superior del rango de `k` explorado.
- `--strategy clustering|areas`: estrategia de reparto (por defecto `clustering`). `areas` exige un área en cada caso de uso.
- `--text nd|full`: texto de embeddings. `nd` (por defecto, D-048) = nombre y descripción del caso; `full` = texto completo anterior, solo para sensibilidad.
- `--min-size N` / `--max-size N`: casos de uso mínimos y máximos por servicio que acotan el rango plausible de `k` (por defecto 5 y 10); además, ningún grupo del corte propuesto puede superar `--max-size` (D-048; si ningún corte cumple, se propone el de grupo mayor más chico y queda una nota). `proposed_k` es el `k` de Silhouette máxima dentro de ese rango.
- `--target-size N`: casos de uso por servicio de referencia (por defecto 7, Santos et al.); solo informativo (`granularity_k`).
- `--k N`: fuerza `selected_k` (reinyección tras la Compuerta Humana; solo `clustering`).
- `--moves '{"UC-012":"GRP-004"}'`: mueve casos de uso a otro grupo del reparto (ajuste manual tras la compuerta).
- `--areas-file ruta.json`: `{id_uc: area}` que sustituye a las áreas del modelo (pruebas o reparto manual de referencia).
- `--human-decision-ref <ID>`: id del cierre en `human_decisions`.

Ejemplo de reinyección con `k` fijado por el humano:

```bash
docker compose -f .opencode/docker/docker-compose.yml run --rm clustering \
  --project-id "<PROJECT_ID>" --strategy clustering --k 6 --human-decision-ref "<UUID_CIERRE>"
```

### 4. Salida

- **stdout:** JSON con `strategy`, `groups`, `proposed_k`, `gap_k`, `selected_k`, `candidates`, `metrics`, `alternatives`, `moves`, `notes` y `run`.
- **MongoDB:** documento nuevo en `clustering_evaluations` (un `run` por corrida; historial intacto).

### 5. Reglas

- El cálculo es **determinista** (modelo y seed fijos); no lo sustituyas por juicio de un LLM.
- No ejecutes `deleteOne`, `deleteMany`, `drop` ni `dropDatabase`.
- Filtra siempre por `project_id`.
