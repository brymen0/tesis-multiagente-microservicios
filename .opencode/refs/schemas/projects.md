# projects — esquema autoritativo

Colección: `projects`

```json
{
  "id": "UUID",
  "nombre": "string",
  "date": "Date",
  "estado": "string (IN_PROGRESS | CANCELED | DONE)"
}
```

- Esquema estricto e inmutable: no agregar, omitir ni renombrar campos.
- `project_id` en otras colecciones referencia `projects.id`.

## Lectura — proyectos activos

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.projects.find({ estado: { $nin: ["CANCELED", "DONE"] } }).toArray()
'
```

## Escritura — insertOne

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.projects.insertOne({
    id: "<UUID_GENERADO>",
    nombre: "<NOMBRE_PROYECTO>",
    date: new Date(),
    estado: "IN_PROGRESS"
  })
'
```

Fuente: `orquestador.md`. Nota: se unifica a `date` (el archivo original mezclaba `fecha`/`date`).
