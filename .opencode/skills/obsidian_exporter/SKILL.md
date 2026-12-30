---
name: obsidian-exporter
description: Exporta los artefactos de trazabilidad de un proyecto desde MongoDB a un vault de Obsidian (una nota .md por artefacto con wikilinks), regenerando el Graph View. Solo lectura sobre MongoDB.
license: MIT
compatibility: opencode
metadata:
  audience: developers
  category: traceability
  tool: node-mongosh
---

## Lo que hago

- Leo los artefactos de trazabilidad de un proyecto desde MongoDB (contenedor Docker `tesis_mongodb`).
- Genero un **vault de Obsidian** con **una nota `.md` por artefacto**, usando su ID como nombre de archivo.
- Enlazo los artefactos con `[[wikilinks]]` según la cadena real de trazabilidad, de modo que el **Graph View** de Obsidian muestre la red visual.
- Genero además la nota de proyecto, la matriz de trazabilidad, la MOC de decisiones humanas (`human_decisions`) y la configuración de color-groups del grafo.
- Escribo frontmatter (properties) en cada nota: `id`, `tipo`, `project_id`, `tags`.
- **Restricción de seguridad:** solo lectura sobre MongoDB. Nunca escribe, actualiza ni elimina documentos.

## Cuándo usarme

Úsame al cerrar un módulo o un proyecto, para reflejar el estado actual de los artefactos en el vault visual del proyecto. La fuente de verdad sigue siendo MongoDB; el vault es una vista derivada y regenerable.

---

## Instrucciones y reglas de ejecución

### 1. Comando

Por proyecto (layout `<proyecto>/obsidian/`, salida exacta):

```bash
node .opencode/tools/obsidian/export.mjs --project <PROJECT_ID> --out "<PROYECTO>/obsidian"
```

Sin `--out`, la salida se anida por nombre en `obsidian/<nombre-proyecto>/`:

```bash
node .opencode/tools/obsidian/export.mjs --project <PROJECT_ID>
```

Exportar todos los proyectos:

```bash
node .opencode/tools/obsidian/export.mjs --all
```

### 2. Resultado

Con `--out "<PROYECTO>/obsidian"`, el vault queda directamente en ese directorio:

```
<proyecto>/obsidian/
  <proyecto> — Proyecto.md
  Matriz de Trazabilidad.md
  Requerimientos/   (REQ-*, REQ-C-*)
  Decisiones/       (DEC-*: preguntas y conflictos de la Compuerta Humana)
  Dominio/          (clases)
  CasosDeUso/       (ACT-*, UC-*, SPEC-*)
  Arquitectura/     (componentes 4SRS, paquetes, contratos, interfaces, diagramas de secuencia y de participantes)
  Calidad/          (evaluaciones y consenso)
  .obsidian/        (configuración del grafo)
```

### 3. Apertura del vault

El ejecutor de Obsidian está en `.opencode/tools/obsidian/Obsidian-1.13.7.AppImage`:

```bash
chmod +x .opencode/tools/obsidian/Obsidian-1.13.7.AppImage
.opencode/tools/obsidian/Obsidian-1.13.7.AppImage --no-sandbox "obsidian://open?path=<RUTA_ABSOLUTA_DEL_VAULT>"
```

Alternativa: abrir la app y elegir el directorio `<proyecto>/obsidian/` como vault.

### 4. Reglas

- **Solo lectura sobre MongoDB.** La skill no posee permisos de escritura en la base de datos.
- **Idempotente.** Reexportar el mismo proyecto reemplaza las notas generadas; no duplica.
- **No es fuente de verdad.** Nunca editar manualmente las notas generadas como si fueran el artefacto; el artefacto vive en MongoDB.
- No ejecutar si el contenedor `tesis_mongodb` no está activo (levántalo con `docker compose -f .opencode/docker/docker-compose.yml up -d mongodb`).
