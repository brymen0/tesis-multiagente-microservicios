# invocation-contract — contrato de invocación entre orquestador y subagente

Convención transversal del pipeline (no es una colección de MongoDB). Define el **payload JSON**
que todo orquestador compone al invocar a un subagente, y la forma del **reporte estructurado**
que todo subagente devuelve a su orquestador.

## 0. Idioma de las claves

Todas las **claves** del payload y del reporte estructurado se nombran en **inglés** (p. ej.
`source_id`, `file_path`, `answers`, `origin_id`, `pending_questions`, `conflicts`, `blocking`).
Los **valores** (texto de dominio, preguntas, supuestos, decisiones, rutas) permanecen en
**español**. Los nombres de campos de los schemas de MongoDB no se rigen por esta regla: se toman
literalmente del schema correspondiente.

## 1. Payload de invocación (orquestador → subagente)

```json
{
  "project_id": "<UUID>",
  "module": "ingestion | requirements | architecture",
  "phase": "<string | null>",
  "iteration": "<number | null>",
  "params": { },
  "input_schemas":  [ ".opencode/refs/schemas/<x>.md" ],
  "output_schemas": [ ".opencode/refs/schemas/<y>.md" ]
}
```

- **`project_id`**: identifica el proyecto; es el único filtro universal.
- **`module`**: módulo activo del pipeline.
- **`phase`**: fase interna del módulo cuando aplica (ej. `"1"` en la cadena 4SRS); `null` si no.
- **`iteration`**: `1` primer pase, `2` reinyección tras la Compuerta Humana; `null` si el subagente no itera.
- **`params`**: valores de dominio que **no** son colección. Claves en inglés (ej. `file_path`,
  `source_id`, `source_ids`, `answers`, `origin_id`, `use_case_id`, `model`, `docs_dir`, `refs_dir`,
  `obsidian_dir`). Su contenido lo define el wiring de cada módulo.
- **`input_schemas`**: refs a los `.md` de esquema que el subagente **lee**. Puede estar vacío (`[]`) si la entrada es un archivo del FS.
- **`output_schemas`**: refs a los `.md` de esquema que el subagente **escribe**. Cada ref declara su
  colección y estructura; el subagente resuelve el nombre de la colección y la operación de persistencia
  a partir del schema, nunca de una ruta fija en su prompt.

**Reglas:**

1. El subagente **no recibe** nombres de colección ni rutas de schema en su prompt; solo el payload.
2. Paso 0 obligatorio del subagente: leer cada ref de `input_schemas`/`output_schemas` y de ahí
   obtener la colección, su estructura y el filtro (`project_id` + lo que indique `params`).
3. El orquestador es el **único** que conoce el wiring (qué refs y qué params recibe cada hijo).
4. Los subagentes **no** escriben la Compuerta Humana; devuelven las preguntas/conflictos en el
   reporte estructurado (§2) y el orquestador los persiste, consulta al usuario y reinvoca.
5. **Prohibido replicar el schema.** Ningún agente reproduce en su prompt la estructura de una
   colección (campos, tipos, enums ni comandos). El schema vive **solo** en su `.md` de
   `refs/schemas/`, y el agente lo materializa leyendo el ref del payload en tiempo de ejecución.
   Si un schema cambia, el prompt del agente no debe quedar desactualizado. Las únicas excepciones
   son este contrato (`invocation-contract.md`) y los propios archivos de `refs/schemas/`.
6. **Sin nombres de colección en prosa ni en el cuerpo del subagente.** Los subagentes se refieren
   a las colecciones por su rol (p. ej. "la colección de traza declarada en `output_schemas`"), no
   por su nombre literal. En el wiring del orquestador se referencian **refs de schema**, no nombres
   de colección sueltos.
7. **Claves en inglés, valores en español** (ver §0). Toda clave nueva de `params` o del reporte se
   nombra en inglés.

## 2. Reporte estructurado (subagente → orquestador)

El último mensaje del subagente a su orquestador es un JSON con esta forma fija:

```json
{
  "status": "OK | PARCIAL | FALLO",
  "artifacts": [ "<ids persistidos>" ],
  "pending_questions": [
    { "origin_id": "<string>", "question": "<string>", "blocking": true, "proposed_default": {} }
  ],
  "conflicts": [
    { "id": "<string>", "description": "<string>", "involved_requirements": [ "<string>" ] }
  ],
  "notes": "<resumen para el orquestador>"
}
```

- `pending_questions` lo usan los subagentes que abren compuerta por pregunta (elicitador,
  modelador de casos de uso); `conflicts`, los que reportan contradicciones (analista).
- Un subagente sin compuerta humana devuelve ambos arreglos vacíos (`[]`).
- Cuando un **suborquestador de módulo** se detiene para presentar una compuerta al usuario, `notes` contiene el mensaje íntegro listo para reenviar (texto Markdown, comenzando por `## Compuerta para el usuario`), incluidas las tablas y los avisos de las herramientas. El Orquestador Mayor lo reenvía literalmente, sin resumirlo. No cambia la forma del JSON ni se agregan campos; el último mensaje sigue siendo el reporte estructurado.
- El orquestador mapea cada `origin_id`/`id` a su `human_decisions`, cierra con `RESOLVED` y reinvoca
  con `iteration: 2` y las respuestas en `params.answers`.
