# domain_model — esquema autoritativo

Colección: `domain_model`. Un documento por `project_id`. Es el **vocabulario de entidades** del proyecto: la lista cerrada de las clases conceptuales (cosas con identidad propia) que mencionan los requisitos vigentes. Es **obligatorio**: `r-use-case-especification` toma de aquí el nombre de la entidad de cada dependencia de datos y `validate-dependencies.mjs` / `validate-flow.mjs` rechazan cualquier entidad que no esté en la lista (y fallan si el modelo no existe).

```json
{
  "id": "UUID",
  "project_id": "UUID",
  "module": "string (requirements)",
  "clases": [
    {
      "nombre": "string (término canónico: el que usan los REQ-C tras la compuerta de terminología)",
      "definicion": "string (breve, cómo la usan los requisitos `REQ-C`)",
      "requisitos_origen": ["string (REQ-C-XXX)"],
      "atributos": ["string (atributos simples que sugieren los textos de los `REQ-C`)"]
    }
  ],
  "date": "Date"
}
```

- Esquema estricto e inmutable.
- `requisitos_origen` usa ids de requisitos vigentes de la consolidación (`REQ-C-XXX`): es la trazabilidad REQ-C → entidad (OE2).
- **Retirado en ** `categoria` y `justificacion` (sin consumidor; la definición basta), `asociaciones` (60 en la corrida de referencia y ningún agente ni script las leía) e `inconsistencias_terminologicas` (la terminología la resuelve `r-analista` con la compuerta humana, antes de escribir los `REQ-C`; ver `consolidations.md`).

## Lectura origen — consolidations (requisitos vigentes)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.consolidations.aggregate([ { $match: { project_id: "<PROJECT_ID>" } }, { $unwind: "$requisitos" }, { $match: { "requisitos.clasificacion": "funcional", "requisitos.estado_consolidacion": { $ne: "descartado" } } }, { $replaceRoot: { newRoot: "$requisitos" } } ]).toArray()
'
```

## Escritura — mongosh con heredoc (definicion es texto libre)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet <<'JS'
const doc = { id: crypto.randomUUID(), project_id: "<PROJECT_ID>", module: "requirements", clases: [ { nombre: "Paciente", definicion: "Persona que recibe atención clínica", requisitos_origen: ["REQ-C-003"], atributos: ["nombre", "historia_clinica"] } ], date: new Date() };
db.domain_model.insertOne(doc);
print("clases=" + doc.clases.length);
JS
```

Usar el delimitador `'JS'` entre comillas (el shell no interpreta el contenido) y construir el documento completo en una constante. No usar `mongoimport` (no está permitido) ni `--eval` con texto libre. Detalle del método: carga la skill `mongodb-executer` con la **herramienta `skill`** (sección «Documentos grandes»); **no leas su `SKILL.md` con `read`**, tu permiso de lectura no cubre `.opencode/skills/`.

Fuente: `r-dominio.md`.
