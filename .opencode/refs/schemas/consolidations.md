# consolidations — esquema autoritativo

Colección: `consolidations`. Un documento por `project_id`.

```json
{
  "project_id": "UUID",
  "metadata": {
    "fuentes_incluidas": ["string (fuente_id)"],
    "total_requisitos_entrada": "number",
    "total_requisitos_consolidados": "number"
  },
  "requisitos": [
    {
      "id": "string (REQ-C-XXX, identificador oficial del pipeline)",
      "texto": "string",
      "tipo": "string (explicito)",
      "clasificacion": "string (funcional | no_funcional)",
      "estado_consolidacion": "string (unico | fusionado | descartado)",
      "requisitos_origen": ["string"],
      "justificacion_fusion": "string | null",
      "preguntas_origen": []
    }
  ],
  "conflictos": [
    {
      "id": "string (C-001 = contradicción; T-001 = grupo de variantes de terminología)",
      "descripcion": "string",
      "requisitos_involucrados": ["string (REQ-C-XXX)"],
      "estado": "string (abierto: estado al detectarlo; no se actualiza)"
    }
  ]
}
```

- Esquema estricto e inmutable.
- Nunca `update` para resolver conflictos: la decisión del usuario va en `human_decisions`, con `kind: "conflict"` y `subject_ref.key` = id del conflicto (`C-xxx` o `T-xxx`). Por eso `conflictos[].estado` siempre vale `abierto`: registra el conflicto tal como se detectó. **El estado actual es el de la última decisión en `human_decisions`** (`RESOLVED` = resuelto); quien lo muestre (exportación a Obsidian, informes) debe leerlo de ahí.
- **Excepción de la reinyección (`iteration: 2`):** al aplicar las decisiones, el analista actualiza en el documento (`updateOne`) solo (0) la `clasificacion` o el `estado_consolidacion` de un requisito que el usuario corrigió desde la lista de clasificados como no funcionales o descartados por alcance, (a) `estado_consolidacion: descartado` de lo excluido, (b) los requisitos nuevos que cree la decisión y (c) el `texto` de los `REQ-C` afectados por una decisión de **terminología** (reemplazar la variante por el término canónico, sin otros cambios). El texto original de lo descartado no se toca. Nada más se modifica.
- **Terminología.** Un conflicto `T-xxx` agrupa las variantes de un mismo concepto (actor, rol, entidad o dato) y propone un término canónico; **lo decide el usuario**. Los `REQ-C` quedan con ese término (el `fragmento_origen` de la elicitación no se toca). `r-dominio` toma de ellos los nombres de las entidades.
- `descartado`: el requisito perdió un conflicto, fue excluido por decisión humana o su propia fuente lo declara futuro o fuera de alcance (lo marca el analista y anota el id y motivo en `notes` de su reporte al orquestador; `notes` no es un campo de esta colección ni de sus requisitos). **Conserva el `texto` original sin modificarlo** (nunca lo reescribas en negativo ni le antepongas «FUERA DE ALCANCE») ; el motivo queda en `human_decisions`. Los descartados no pasan al modelo de casos de uso ni a la evaluación de calidad.
- `clasificacion`: obligatoria en todo requisito. `no_funcional` = describe una cualidad o restricción del sistema, no una capacidad que un actor use (disponibilidad, horario de operación, respaldos, rendimiento, plataforma web/móvil, despliegue, infraestructura). No pasa al modelo de casos de uso ni a la evaluación de calidad (queda fuera de la arquitectura). Si dos orígenes fusionados difieren, decide el analista.
- Una consulta a otro sistema que valida una condición de negocio u obtiene datos usados por una operación es `funcional`; llamarla «integración» no cambia esa clasificación. El protocolo, formato, compatibilidad, disponibilidad o rendimiento de la integración son cualidades/restricciones `no_funcional`. No excluyas el comportamiento verificable solo por mencionar interoperabilidad.
- **Requisitos vigentes (definición única del pipeline).** Son los elementos de `requisitos` con `clasificacion: funcional` y `estado_consolidacion` distinto de `descartado`. Son el requisito real: el modelo de dominio, el modelo de casos de uso, la especificación y la evaluación de calidad trabajan sobre ellos (la plantilla EARS se retiró). Lectura:

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.consolidations.aggregate([ { $match: { project_id: "<PROJECT_ID>" } }, { $unwind: "$requisitos" }, { $match: { "requisitos.clasificacion": "funcional", "requisitos.estado_consolidacion": { $ne: "descartado" } } }, { $replaceRoot: { newRoot: "$requisitos" } } ]).toArray()
'
```

- Todo `fusionado` exige `justificacion_fusion` no nula y `requisitos_origen` poblado.

## Lectura

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.consolidations.find({ project_id: "<PROJECT_ID>" }).toArray()
'
```

## Lectura compacta de las elicitaciones (para consolidar)

Con muchas fuentes la salida completa se trunca y no hay permiso para leer el archivo donde opencode la guarda. Lee **una fuente por comando y solo `id`, `tipo`, `estado` y `texto`** (y las preguntas con su estado):

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet <<'JS'
const d = db.elicitations.find({ project_id: "<PROJECT_ID>", fuente_id: "<FUENTE>" }).sort({ iteracion: -1 }).limit(1).toArray()[0];
d.requisitos.forEach(r => print(`${r.id} [${r.tipo}/${r.estado}] ${r.texto}`));
d.preguntas.forEach(q => print(`${q.id} [${q.estado}] ${q.pregunta}`));
JS
```

## Escritura — por lotes con mongosh y heredoc

**Nunca persistas el documento completo en un solo comando**: con decenas de requisitos la llamada se corta o sale como texto y no se ejecuta (4 intentos fallidos). Hazlo por pasos, verificando cada uno:

1. `insertOne` del documento base, con `requisitos: []` y `conflictos: []`:

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet <<'JS'
const r = db.consolidations.insertOne({ project_id: "<PROJECT_ID>", metadata: { /* campos del esquema; fechas con new Date() */ }, requisitos: [], conflictos: [] });
print("inserted=" + r.insertedId);
JS
```

2. Un `updateOne` con `$push` y `$each` **por cada lote de ~6 a 8 requisitos** (y uno más para los conflictos):

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet <<'JS'
const lote = [ /* ~6 requisitos con todos los campos del esquema */ ];
const r = db.consolidations.updateOne({ project_id: "<PROJECT_ID>" }, { $push: { requisitos: { $each: lote } } });
print("matched=" + r.matchedCount + " modified=" + r.modifiedCount);
JS
```

3. Verifica con un último comando: número de requisitos y de conflictos, ids duplicados, requisitos sin `clasificacion` y que **todos** los `requisitos_origen` unidos cubran exactamente los ids elicitados (`faltan=[]`, `sobran=[]`). Si falta alguno, agrégalo con otro `$push`.

Usar el delimitador `'JS'` entre comillas (el shell no interpreta el contenido). No usar `mongoimport` (no está permitido) ni `--eval` con texto libre. Detalle del método: carga la skill `mongodb-executer` con la **herramienta `skill`** (sección «Documentos grandes»); **no leas su `SKILL.md` con `read`**, tu permiso de lectura no cubre `.opencode/skills/`.

(Excepción a «consolidaciones inmutables»: los `$push` del paso 2 ocurren dentro de la misma persistencia inicial, antes de cerrar la tarea; después de cerrada no se actualiza.)

Fuente: `r-analista.md`.
