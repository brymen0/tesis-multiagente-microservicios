# use_case_model — esquema autoritativo

Colección: `use_case_model`. Un documento por `project_id`.

```json
{
  "id": "UUID",
  "project_id": "UUID",
  "actors": [
    {
      "id_actor": "string (ej. ACT-001)",
      "nombre": "string",
      "descripcion": "string",
      "tipo": "string (humano | sistema_externo | disparador_interno)",
      "parent_actor_id": "string | null"
    }
  ],
  "areas": [
    {
      "nombre": "string (nombre de negocio del área funcional, ej. Agenda; único en el documento)",
      "descripcion": "string (una línea: qué cubre el área)"
    }
  ],
  "use_cases": [
    {
      "id_uc": "string (ej. UC-001)",
      "nombre": "string (SIEMPRE en infinitivo)",
      "descripcion": "string",
      "req_ids": ["string"],
      "parent_uc_id": "string | null" /*Necesario unicamente si hereda*/,
      "area": "string (nombre de UNA de las áreas de `areas`)"
    }
  ],
  "relationships": [
    {
      "id_rel": "string (ej. REL-001)",
      "type": "string (INCLUDE | EXTEND | ASSOCIATION)",
      "source_id": "string",
      "target_id": "string (id_uc destino)",
      "condition": "string | null (obligatorio solo si EXTEND)"
    }
  ],
  "date": "Date"
}
```

- Esquema estricto e inmutable.
- `actors[].tipo` (obligatorio en modelos nuevos): `humano` = persona que usa el sistema; `sistema_externo` = otro sistema con el que se integra; `disparador_interno` = el paso del tiempo o un proceso interno que inicia un caso sin que nadie lo pida. **Decide la interfaz pública:** solo los casos que dispara al menos un actor `humano` se exponen hacia fuera; un actor sin `tipo` (modelos anteriores) cuenta como humano.
- Los diagramas no se guardan aquí: las vistas en SVG las genera `.opencode/tools/views/render-views.mjs` desde estos datos.
- **Áreas funcionales**. `areas` es la lista de áreas de negocio del sistema y cada caso de uso pertenece a **exactamente una** (`area` coincide con el `nombre` de una entrada de `areas`). Es una clasificación de requisitos, no una decisión de arquitectura: un área es un **candidato** a servicio y la Fase 3 puede partirla o fundirla. Sin número fijo de casos por área: cada área agrupa un objetivo de negocio cohesivo. Se infiere siempre de los `REQ-C`; ninguna lista del cliente es requisito. La valida `.opencode/tools/requirements/validate-areas.mjs`.
- Nota: el ejemplo `upsert` del agente incluía además `module` y `system_boundary`; el esquema canónico mínimo es el de arriba. Si se usan, `module: "requirements"` y `system_boundary: "<NOMBRE_SISTEMA>"` van dentro del `$set`.

## Lectura

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.use_case_model.findOne({ project_id: "<PROJECT_ID>" })
'
```

## Escritura — upsert por project_id

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.use_case_model.updateOne(
    { project_id: "<PROJECT_ID>" },
    {
      $setOnInsert: { id: crypto.randomUUID() },
      $set: {
        project_id: "<PROJECT_ID>",
        module: "requirements",
        system_boundary: "<NOMBRE_SISTEMA>",
        actors: [ /* ... */ ],
        areas: [ /* ... */ ],
        use_cases: [ /* ... */ ],
        relationships: [ /* ... */ ],
        date: new Date()
      }
    },
    { upsert: true }
  )
'
```

Fuente: `r-use-case-modelador.md`. Las reglas UML siguen en ese agente.
