# sources — esquema autoritativo

Colección: `sources`. Un documento por `(project_id, fuente_id)`: la normalización de una fuente raw a texto.

```json
{
  "id": "UUID",
  "project_id": "UUID",
  "fuente_id": "string (identificador único por proyecto)",
  "nombre_original": "string (nombre_archivo_raw)",
  "tipo": "string (pdf | docx | txt | md | audio)",
  "modality": "string (texto | audio)",
  "ruta_original": "string (refs/...)",
  "ruta_normalizada": "string (docs/...)",
  "texto": "string",
  "estado": "string (PENDING | IN_PROGRESS | DONE | FAILED)",
  "motivo_fallo": "string | null"
}
```

- Esquema estricto e inmutable: no agregar, omitir ni renombrar campos.
- `fuente_id` en otras colecciones (ej. `elicitations`) referencia `sources.fuente_id`.
- `fuente_id` se asigna como slug corto del nombre del archivo (ej. `dominio.txt` → `dominio`), único por proyecto, de modo que los ids elicitados (`REQ-<fuente_id>-NNN`) sean legibles.
- `estado: FAILED` indica que la fuente no pudo normalizarse (PDF sin capa de texto, audio no transcribible, etc.); la causa se documenta en `motivo_fallo` (`null` cuando `estado` es `DONE`). Es un estado terminal que no detiene la ingesta: las fuentes sanas avanzan igualmente.

## Lectura — fuentes de un proyecto

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.sources.find({ project_id: "<PROJECT_ID>" }).toArray()
'
```

## Lectura — fuentes normalizadas (listas para elicitación)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.sources.find({ project_id: "<PROJECT_ID>", estado: "DONE" }).toArray()
'
```

## Escritura — helper determinista (recomendado)

`i-normalizador` NO debe emitir el texto de la fuente ni el JSON del documento en su comando.
Produce el `.md` con la herramienta CLI y persiste con el helper del módulo, que lee el archivo y
hace *upsert* idempotente por `(project_id, fuente_id)` (conserva el `id` si la fuente ya existe):

```bash
node .opencode/tools/ingestion/persist-source.mjs \
  --project <PROJECT_ID> --fuente <fuente_id> \
  --nombre <nombre_original> --tipo <pdf|docx|txt|md|audio> --modality <texto|audio> \
  --src "refs/<nombre_original>" --out "docs/<nombre_base>.md" \
  --file "<docs_dir>/<nombre_base>.md" --estado DONE
```

En fallo: `--estado FAILED --motivo "<motivo>"` (sin `--file`). El helper construye el documento con
los campos de este schema y lo inserta con `mongoimport --mode upsert`.

## Escritura — mongoimport (lo ejecuta solo el helper; los agentes no corren `mongoimport`)

```bash
docker exec -i tesis_mongodb mongoimport --db tesis --collection sources \
  --username admin --password admin --authenticationDatabase admin \
  --mode upsert --upsertFields project_id,fuente_id <<'JSON_EOF'
{ ... documento JSON completo ... }
JSON_EOF
```

Usar delimitador `JSON_EOF`, no `EOF`. No usar `--eval` con texto libre.

Fuente: `i-normalizador.md` + `i-orquestador.md`.
