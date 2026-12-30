---
name: human-gate
description: Protocolo de la Compuerta Humana para los orquestadores de módulo. Abre, presenta, cierra y reinyecta preguntas y conflictos con question-gate.mjs, con las reglas de redacción. Cárgala antes de abrir cualquier compuerta.
license: MIT
compatibility: opencode
metadata:
  audience: orchestrators
  category: human-in-the-loop
  tool: node-scripts
---

## Lo que hago

Fijo cómo se registra y se presenta una decisión humana. Lo que cambia de una fase a otra (qué compuerta se abre, qué se muestra y qué detiene el avance) lo dice el prompt del orquestador; aquí está lo común.

## Principios

- La colección de decisiones humanas es **append-only**: cada apertura y cada cierre es un evento nuevo. El log de proceso solo registra el proceso.
- Los subagentes **no** escriben decisiones humanas: devuelven `pending_questions` o `conflicts` en su reporte y tú las materializas. Tú también abres revisiones por iniciativa propia cuando tu prompt lo indica.
- **Nunca** insertes decisiones con comandos propios: solo con `question-gate.mjs` o `review-gate.mjs`. Sin la apertura no queda registro de lo que la persona decidió, aunque haya decenas de ítems.

## Procedimiento para preguntas y conflictos (`question-gate.mjs`)

1. **Apertura.** `node .opencode/tools/requirements/question-gate.mjs open --project "<PROJECT_ID>" --phase <N>` con una lista JSON por stdin (heredoc `<<'JSON'`), un objeto por ítem: `{ "kind": "question" | "conflict", "key": "<id>", "fuente_id": "<fuente o null>", "source_agent": "<subagente>", "question": "...", "justification": "...", "proposed_default": ... }`. En arquitectura añade `--module architecture` y `"subject_kind": "use_case"`. El script abre todo en una operación y rechaza duplicados.
2. **Presentación.** Muestra juntas las preguntas del subagente activo, primero las **bloqueantes** y después las **opcionales** con el supuesto por defecto de cada una. Abre la compuerta si hay al menos una de cualquier tipo.

   **Formato (fijo, TRV-17).** Presenta en un **mensaje de texto normal**, nunca con la herramienta de preguntas interactivas (pestañas u opciones seleccionables; además está bloqueada por permiso). Usa **una sola lista numerada** (1, 2, 3…), en este orden: bloqueantes, conflictos y términos, y opcionales. En cada ítem incluye:
   - el texto de la pregunta;
   - de qué fuente sale;
   - las opciones con letras (a, b, c…) y «otra: escríbela»;
   - en las opcionales, el **supuesto por defecto completo**.

   No resumas las opcionales en un solo «¿aceptas los supuestos?»: cada una va con su número y su supuesto. Al final pide que la persona responda **por número y en texto libre**, por ejemplo «1: b; 2: 48 horas; 5: …; el resto de opcionales: acepto el supuesto», y espera su mensaje. Si la respuesta deja un ítem sin contestar, pregúntalo antes de cerrar.

   Reglas de redacción:
   - **Lenguaje llano:** una frase que diga qué se decide y por qué importa, citando la fuente o el rol que lo dijo. No uses ids internos como único contexto.
   - **Opciones:** una por cada postura de las fuentes, con su texto fiel. No propongas opciones de compromiso ni combines posturas: nunca inventes reglas de negocio como opción.
   - **Recomendación:** marca «Recomendado» solo si hay un motivo verificable en las fuentes y dilo. Si no lo hay, no recomiendes.
   - **Respuesta libre** siempre disponible.
   - **Terminología (`T-xxx`):** aparte, bajo «Terminología», como `kind: "conflict"`. Una frase por grupo («¿«A» y «B» se refieren a lo mismo?») con los `REQ-C` de cada término. Opciones: «Son lo mismo: usar «A»», «Son lo mismo: usar «B»» y «Son conceptos distintos: conservar ambos». Su supuesto por defecto es conservar ambos. No exijas condición.
   - **Conflictos (`C-xxx`):** la respuesta debe fijar un valor o regla, o dos reglas con la condición que distingue cuándo aplica cada una. Si la persona responde «ambos» sin condición, pregúntale la condición en esta misma presentación, antes del cierre; no consume la reinyección. Esa repregunta es **abierta**: cita las dos posturas con su fuente y pide la condición con sus palabras, **sin proponer opciones** (ni ejemplos de condición que no estén en las fuentes).
3. **Cierre.** `question-gate.mjs close --project "<PROJECT_ID>" --phase <N> --rest default|no_response` (en arquitectura con `--module architecture`) con las respuestas por stdin: `[ { "key": "...", "fuente_id": "...|null", "answer": <respuesta literal>, "resolution": "RESOLVED" | "NO_RESUELTO" (opcional) } ]`. Incluye solo los ítems con respuesta propia o aplazados. El resto se cierra según `--rest`: `default` solo si la persona dijo expresamente que acepta los supuestos por defecto; `no_response` si no respondió (queda `NO_RESUELTO`). Sin `--rest`, el script falla si falta algún ítem: no lo rellenes tú. Antes de reinyectar, `question-gate.mjs status ... --phase <N>` debe dar `pendientes: 0`. La salida trae `cierres[].id`: úsalo como referencia de la decisión cuando el subagente la pida. Registra en el log de proceso `action: "human gate resolved: <fase o clave>"`.
4. **Reinyección.** Reinvoca al mismo subagente con `iteration: 2` y `params.answers` (cada respuesta con su `key`). Una respuesta a una pregunta opcional reemplaza su supuesto. **Máximo 1 reinyección por ítem.**
5. **Sin resolución.** Si la persona no responde, cierra con `--rest no_response`, documenta el ítem y sigue con el resto, salvo que tu prompt diga que esa compuerta detiene el módulo.

## Revisiones en lote (`review-gate.mjs`)

Las revisiones de artefactos ya persistidos se abren, se cierran por excepción y se verifican con `review-gate.mjs` (`open`, `close --except ... --changes-file ...` o `--no-response`, y `status`). Qué casos se abren y qué se muestra lo dice tu prompt en cada fase.
