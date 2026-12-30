# elicitations — esquema autoritativo

Colección: `elicitations`. Un documento por `(project_id, fuente_id, iteracion)`.

```json
{
  "project_id": "UUID",
  "fuente_id": "string",
  "iteracion": "number",
  "metadata": { "fuente": "string (nombre_archivo_original.md)" },
  "requisitos": [
    {
      "id": "string (REQ-<fuente_id>-001; <fuente_id> es el slug corto de la fuente, ver sources.md)",
      "texto": "string",
      "tipo": "string (explicito | implicito_dominio)",
      "estado": "string (nuevo | clarificado | no_resuelto)",
      "origen": "string (elicitacion_inicial)",
      "origen_pregunta": "string | null",
      "fragmento_origen": "string",
      "supuestos": []
    }
  ],
  "preguntas": [
    {
      "id": "string (Q-001)",
      "pregunta": "string",
      "bloqueante": "boolean",
      "estado": "string (abierta | resuelta | no_resuelto)",
      "requisitos_relacionados": ["string"]
    }
  ]
}
```

- Esquema estricto e inmutable.
- Nunca `update`: la reinyección es un documento nuevo con `iteracion + 1`.
- Si `estado: no_resuelto`, `supuestos` no puede quedar vacío.
- La respuesta del usuario a una pregunta no se guarda aquí: vive en `human_decisions` (ver `.opencode/refs/schemas/human_decisions.md`), enlazada por `subject_ref = { kind: "requirement", key: "<Q-id>", fuente_id: "<fuente_id>" }`. En la reinyección, la pregunta respondida se marca `estado: resuelta`.

## Lectura — última iteración de una fuente

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.elicitations.find({ project_id: "<PROJECT_ID>", fuente_id: "<FUENTE_ID>" }).sort({ iteracion: -1 }).limit(1).toArray()
'
```

## Lectura — última versión de cada fuente (para r-analista)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.elicitations.aggregate([
    { $match: { project_id: "<PROJECT_ID>" } },
    { $sort: { fuente_id: 1, iteracion: -1 } },
    { $group: { _id: "$fuente_id", ultimo: { $first: "$$ROOT" } } }
  ])
'
```

## Escritura — mongosh con heredoc

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet <<'JS'
const doc = { /* documento completo con los campos del esquema */ };
db.elicitations.insertOne(doc);
JS
```

Usar el delimitador `'JS'` entre comillas (el shell no interpreta el contenido) y construir el documento completo en una constante. No usar `mongoimport` (no está permitido) ni `--eval` con texto libre. Detalle del método: carga la skill `mongodb-executer` con la **herramienta `skill`** (sección «Documentos grandes»); **no leas su `SKILL.md` con `read`**, tu permiso de lectura no cubre `.opencode/skills/`.

Fuente: `r-elicitador.md` + `r-analista.md` + `r-orquestador.md` Fase 0.
