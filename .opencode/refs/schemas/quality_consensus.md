# quality_consensus — esquema autoritativo

Colección: `quality_consensus`. Un documento por `project_id`. Lo materializa el script determinista `.opencode/tools/requirements/consensus.mjs` (skill `consensus-executer`), invocado por `r-orquestador`; nunca lo escribe un subagente LLM ni una transcripción manual.

```json
{
  "id": "UUID",
  "project_id": "UUID",
  "module": "string (requirements)",
  "metrica_acuerdo": "string (Gwet's AC1)",
  "nivel_medicion": "string (nominal | interval | ordinal)",
  "escala": "string (0-1 (binaria))",
  "modelos_evaluadores": ["string"],
  "ac1_gwet_por_caracteristica": [
    { "nombre": "string", "ac1": "number | null", "acuerdo_bruto": "number | null", "pabak": "number | null" }
  ],
  "ac1_gwet_proyecto": "number | null",
  "ac1_gwet_pooled": "number | null",
  "acuerdo_bruto_proyecto": "number | null",
  "pabak_proyecto": "number | null",
  "ac1_gwet_conjunto": "number | null",
  "acuerdo_bruto_conjunto": "number | null",
  "alpha_metrica_contraste": "string (Krippendorff's Alpha)",
  "alpha_krippendorff_por_caracteristica": [
    { "nombre": "string", "alpha": "number | null" }
  ],
  "alpha_krippendorff_conjunto": "number | null",
  "alpha_krippendorff_proyecto": "number | null",
  "num_requerimientos": "number",
  "num_caracteristicas_conjunto": "number",
  "validez": {
    "regla": "string (texto de la regla de veredicto)",
    "total": "number", "validos": "number", "no_validos": "number", "indeterminados": "number",
    "pct_validos": "number | null (OE3: validos / total)",
    "sensibilidad": [ { "regla": "string (unanimidad | mayoria | mayoria_todas_menos_una | un_juez)", "descripcion": "string", "principal": "boolean", "validos": 0, "total": 0, "pct_validos": "number | null" } ],
    "con_algun_cero": "number (requerimientos con al menos un 0 de algún juez)",
    "unanimes": "number (requerimientos sin ninguna característica dividida)",
    "por_caracteristica": [ { "nombre": "string", "cumple": 0, "no_cumple": 0, "indeterminada": 0, "pct_cumple": "number | null", "pct_unos": "number | null (% de 1 sobre todas las celdas jueces x requerimientos)", "con_algun_cero": 0 } ],
    "por_juez": [ { "model": "string", "evaluados": 0, "validos": 0, "pct_validos": "number | null (lo que concluiria ese juez solo)" } ],
    "no_validos_detalle": [ { "req_id": "string", "veredicto": "no_valido | indeterminado", "incumple": ["string"], "indeterminadas": ["string"], "aceptadas_por_juez": { "<model>": "string (ej. 8/9)" }, "votos": { "<caracteristica>": "string (unos/jueces, ej. 1/3)" } } ],
    "desacuerdos": [ { "req_id": "string", "veredicto": "string", "divididas": [ { "nombre": "string", "votos": "string" } ], "aceptadas_por_juez": { "<model>": "string" } } ]
  },
  "validez_conjunto": [ { "nombre": "string", "votos": "string", "veredicto": "cumple | no_cumple | indeterminada" } ],
  "validez_casos_de_uso": { "total": 0, "todos_validos": 0, "pct_todos_validos": "number | null", "sin_trazabilidad": ["id_uc"], "no_validos_detalle": [ { "id_uc": "string", "nombre": "string", "reqs_no_validos": [ { "req_id": "string", "veredicto": "no_valido | indeterminado | no_evaluado" } ] } ] } /* null si no existe use_case_model */,
  "date": "Date"
}
```

- Esquema estricto e inmutable.
- **Métrica principal: AC1 de Gwet.** Se elige sobre el alpha de Krippendorff porque la calificación es **binaria 0/1** con una categoría muy dominante ("cumple" en ~90–99% de los casos). En esa situación de **prevalencia extrema** el acuerdo esperado por azar se aproxima al observado y el alpha de Krippendorff (igual que el κ de Fleiss/Cohen) colapsa hacia 0 —incluso a valores negativos—, aunque los jueces coincidan casi por completo (Feinstein & Cicchetti, 1990; Byrt et al., 1993; Gwet, 2008). El AC1 de Gwet corrige por azar sin dejarse arrastrar por la prevalencia y se mantiene estable cuando los jueces coinciden.
- `ac1` es `null` solo cuando el coeficiente es indeterminado (`1 - P_e = 0`) o no hay unidades con `>= 2` jueces válidos. Los scores `null` de un juez se descartan (juez ausente).
- `ac1_gwet_proyecto` = media de los AC1 individuales **no nulos** (o `null` si todos son `null`). `ac1_gwet_pooled` = AC1 calculado sobre **todas** las celdas (requerimiento × característica) juntas.
- `acuerdo_bruto_*` = porcentaje de acuerdo directo entre jueces (sin corrección por azar); `pabak` = `2 · acuerdo_bruto − 1` (coeficiente ajustado por prevalencia de Byrt et al., 1993). Ambos son descriptivos/complementarios.
- `ac1_gwet_conjunto` toma las 5 características de conjunto como unidades (una fila de scores por característica).
- **Contraste (secundario):** los campos `alpha_krippendorff_*` conservan el alpha de Krippendorff para trazabilidad metodológica. **No** deben usarse como métrica principal de fiabilidad: su valor bajo es un artefacto de la prevalencia. `alpha` es `null` cuando `De = 0` (unanimidad total).
- **Veredicto de validez (OE3).** El acuerdo (AC1) dice cuánto coinciden los jueces; `validez` dice qué concluyen. Una característica individual se **cumple** si la mayoría estricta de los jueces con score válido pone 1 (con 3 jueces, 2 o 3; con 2, los dos: el empate no cumple); con menos de 2 jueces válidos es **indeterminada**. Un requerimiento es `valido` si cumple las 9, `no_valido` si incumple alguna e `indeterminado` si no incumple ninguna pero alguna es indeterminada. `pct_validos` es el indicador de OE3. `por_juez` muestra lo que concluiría cada juez solo (un juez que siempre pone 1 da 100 %). `validez_conjunto` aplica la misma mayoría a las 5 características de conjunto. **Todo está definido sobre la escala binaria** (votos de 1 entre jueces y características aceptadas de 9); no hay umbrales de puntaje. `sensibilidad` repite el conteo con reglas más estrictas y más laxas (unanimidad ≤ mayoría ≤ mayoría en 8 de 9 ≤ basta un juez) para mostrar cuánto depende el resultado de la regla elegida. `desacuerdos` lista los requerimientos en que los jueces se dividen en alguna característica (los casos dudosos).
- **Validez por caso de uso (derivada).** `validez_casos_de_uso` no usa llamadas extra a los jueces: un caso de uso es válido si **todos** sus `req_ids` fueron evaluados y su veredicto es `valido`; un `req_id` `indeterminado` o `no_evaluado` (descartado, no funcional o inexistente) impide contarlo. Un caso de uso sin `req_ids` va en `sin_trazabilidad` y no entra en el denominador. Es `null` si el proyecto no tiene `use_case_model` (p. ej. con `--input`).
- Escritura canónica: el script determinista hace `updateOne({ project_id }, { $set, $setOnInsert: { id } }, { upsert: true })` (idempotente, un documento por proyecto).

Fuente: `r-orquestador.md` Fase 7-bis, materializado por el script determinista `.opencode/tools/requirements/consensus.mjs` (skill `consensus-executer`). Rúbrica binaria en `r-validador.md`. Fundamento del AC1: Gwet (2008), *Computing inter-rater reliability and its variance in the presence of high agreement*.
