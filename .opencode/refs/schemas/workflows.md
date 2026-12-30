# workflows — esquema autoritativo

Colección: `workflows`

```json
{
  "id": "UUID",
  "project_id": "UUID",
  "state": "string (IN_PROGRESS | DONE | BLOCKED)",
  "agent": "string",
  "action": "string",
  "module": "string",
  "date": "Date"
}
```

- Esquema estricto e inmutable.
- El Orquestador Mayor solo escribe `state: IN_PROGRESS | DONE`. El estado `BLOCKED` lo gestiona el suborquestador de módulo (un ítem `NO_RESUELTO` que impide continuar su fase).
- `workflows` es **solo el log de proceso** (máquina de estados de orquestación). Las decisiones humanas —preguntas y conflictos— **no** viven aquí: viven en la colección `human_decisions` (ver `.opencode/refs/schemas/human_decisions.md`), que es la fuente única de verdad de la Compuerta Humana. Un workflow puede referenciar una decisión en su `action`, pero nunca almacena su contenido.
- Filtrar e incluir siempre `project_id` (y `module` cuando aplique).

## Lectura — último workflow del proyecto

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.workflows.find({ project_id: "<PROJECT_ID>" }).sort({ date: -1 }).limit(1).toArray()
'
```

## Lectura — último workflow de un módulo

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.workflows.find({ project_id: "<PROJECT_ID>", module: "requirements" }).sort({ date: -1 }).limit(1).toArray()
'
```

## Escritura — insertOne (inicio del módulo `requirements`)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.workflows.insertOne({
    id: "<UUID_WORKFLOW>",
    project_id: "<UUID_PROYECTO>",
    state: "IN_PROGRESS",
    agent: "r-orquestador",
    action: "init elicitation",
    module: "requirements",
    date: new Date()
  })
'
```

## Escritura — insertOne (inicio del módulo `ingestion`)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.workflows.insertOne({
    id: "<UUID_WORKFLOW>",
    project_id: "<UUID_PROYECTO>",
    state: "IN_PROGRESS",
    agent: "i-orquestador",
    action: "init ingestion",
    module: "ingestion",
    date: new Date()
  })
'
```

## Escritura — insertOne (inicio del módulo `architecture`)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.workflows.insertOne({
    id: "<UUID_WORKFLOW>",
    project_id: "<UUID_PROYECTO>",
    state: "IN_PROGRESS",
    agent: "d-orquestador",
    action: "init architecture",
    module: "architecture",
    date: new Date()
  })
'
```

## Escritura — cierre DONE (patrón granular del módulo)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.workflows.insertOne({
    id: "<UUID_WORKFLOW_ACTUAL>",
    project_id: "<PROJECT_ID>",
    state: "DONE",
    agent: "<AGENTE_ACTUAL>",
    action: "<ACCION_COMPLETADA>",
    module: "requirements",
    date: new Date()
  })
'
```

Fuente: `orquestador.md` + `r-orquestador.md` + `d-orquestador.md`. Nota: se unifica a `date`.
