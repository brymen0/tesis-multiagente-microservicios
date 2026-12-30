---
name: consensus-executer
description: Calcula de forma determinista el acuerdo multi-juez de calidad de requerimientos (Gwet's AC1 sobre escala binaria 0/1, con %acuerdo bruto, PABAK y alpha de Krippendorff como contraste) leyendo MongoDB con el script consensus.mjs y persiste quality_consensus
license: MIT
compatibility: opencode
metadata:
  audience: developers
  category: quality
  tool: node-mongosh
---

## Lo que hago

- Ejecuto el script `.opencode/tools/requirements/consensus.mjs`, que calcula el **acuerdo multi-juez** de la Fase 7 del módulo de Requerimientos de forma **determinista** (nunca juicio de un LLM).
- Leo de MongoDB `quality_evaluations` (una evaluación por modelo juez) y deduplico por `model` conservando el documento más reciente; con `--persist` escribo/actualizo la colección `quality_consensus` (upsert idempotente, un documento por proyecto).
- Calculo como **métrica principal el AC1 de Gwet** sobre la escala binaria `0/1`: AC1 por característica individual (unidades = requerimientos), AC1 de conjunto (unidades = las 5 características de conjunto), AC1 del proyecto (media de los AC1 individuales no nulos) y AC1 pooled (todas las celdas juntas). Reporto también el **% de acuerdo bruto** y **PABAK** (`2·Pa − 1`).
- Calculo el **veredicto de validez** (OE1): cada característica se cumple por mayoría estricta de jueces y un requerimiento es válido si cumple las 9 individuales; reporto `pct_validos`, el detalle de los no válidos y lo que concluiría cada juez solo (`validez.por_juez`).
- Conservo el **alpha de Krippendorff como contraste** (por característica, de conjunto y del proyecto). **No es la métrica principal**: con categorías muy desbalanceadas (prevalencia extrema) colapsa hacia 0 o negativo aunque los jueces coincidan. El AC1 es robusto a esa situación (Gwet 2008).
- Soy **robusto a `null`**: descarto los scores `null`/no finitos (juez ausente), omito unidades con menos de 2 jueces válidos y reporto un coeficiente `null` cuando es indeterminado (`1 - P_e = 0` o sin unidades). Nunca emito `NaN`/`Infinity`.
- Emito por **stdout un JSON** con el resumen; **no** genero ningún archivo `.md` (la vista humana la regenera `obsidian-exporter` desde MongoDB).

## Cuándo usarme

- Úsame en la **Fase 7-bis (Cálculo de Consenso)** del módulo de Requerimientos, una vez que las evaluaciones de `r-validador` (los 3 jueces) están persistidas en `quality_evaluations`.
- También puedo calcular en seco sobre un fixture local con `--input`, sin tocar la base de datos.

---

## Instrucciones y reglas de ejecución

### 1. Comandos

```bash
# Calcular y persistir en quality_consensus (paso normal del orquestador)
node .opencode/tools/requirements/consensus.mjs --project "<PROJECT_ID>" --persist

# Calcular sin escribir (solo lectura, JSON por stdout)
node .opencode/tools/requirements/consensus.mjs --project "<PROJECT_ID>"

# Calcular sobre un fixture local (sin MongoDB)
node .opencode/tools/requirements/consensus.mjs --project "<PROJECT_ID>" --input fixture.json
```

### 2. Parámetros

- `--project`, `--persist`, `--input` y `--level` (`nominal` | `interval` | `ordinal`, por defecto `nominal`). `--level` afecta **solo** al alpha de Krippendorff de contraste; el AC1 es siempre nominal sobre la escala binaria.

### 3. Salida

- **stdout:** JSON con `jueces`, `menos_de_3_jueces`, `duplicados_descartados`, `metrica_acuerdo` (`"Gwet's AC1"`), `nivel_medicion`, `escala`, `num_requerimientos`, `ac1_gwet_proyecto`, `ac1_gwet_pooled`, `acuerdo_bruto_proyecto`, `pabak_proyecto`, `ac1_gwet_por_caracteristica` (con `ac1`, `acuerdo_bruto`, `pabak`, `n_unidades`), `ac1_gwet_conjunto`, `acuerdo_bruto_conjunto`, `num_caracteristicas_conjunto`, y como **contraste** `alpha_krippendorff_proyecto`, `alpha_krippendorff_por_caracteristica`, `alpha_krippendorff_conjunto`, `alpha_indeterminados`.
- **MongoDB (solo con `--persist`):** un documento en `quality_consensus` para el `project_id` (upsert; nunca duplica).

### 4. Reglas

- El cálculo es **determinista** (aritmética pura; sin LLM). No lo sustituyas por juicio del modelo.
- **Métrica principal = AC1 de Gwet.** Interpreta con los umbrales de Gwet: `>= 0.80` bueno, `>= 0.90` excelente. Reporta el alpha de Krippendorff solo como contraste, advirtiendo su limitación por prevalencia.
- Requiere al menos **2 jueces** distintos; si hay menos de 3, el JSON lo reporta (`menos_de_3_jueces: true`) y el consenso debe documentarse como calculado con menos jueces.
- Un coeficiente `null` **no es un error**: significa que es indeterminado. Documéntalo tal cual.
- **Solo lectura** sin `--persist`; con `--persist` solo escribe `quality_consensus` mediante upsert por `project_id`.
- No ejecutes `deleteOne`, `deleteMany`, `drop` ni `dropDatabase`.
- Filtra siempre por `project_id`.
