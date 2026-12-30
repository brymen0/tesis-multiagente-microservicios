---
name: mongodb-executer
description: Ejecuta consultas, inserciones y actualizaciones en MongoDB ejecutando mongosh dentro del contenedor Docker tesis_mongodb (eliminaciones no permitidas)
license: MIT
compatibility: opencode
metadata:
  audience: developers
  category: data-base
  tool: docker-mongosh
---

## Lo que hago

- Me conecto a la base de datos MongoDB ejecutando `mongosh` directamente dentro del contenedor Docker `tesis_mongodb`.
- Ejecuto únicamente operaciones de lectura, inserción y actualización: `find`, `insertOne`, `insertMany`, `updateOne`, `updateMany` y `aggregate`.
- Garantizo que los resultados de las consultas se devuelvan en formato JSON limpio para su fácil lectura o procesamiento.
- **Restricción de seguridad activa:** Tengo estrictamente prohibido realizar cualquier operación de borrado o destrucción de datos.

## Cuándo usarme

Úsame siempre que necesites consultar, insertar o actualizar documentos dentro de una colección de MongoDB ejecutando comandos de terminal a través del contenedor Docker del proyecto.

---

## Instrucciones y reglas de ejecución

### 1. REGLA INVIOLABLE: Prohibición de eliminación

- **NUNCA** ejecutes comandos de eliminación de documentos ni estructuras de la base de datos, tales como: `deleteOne`, `deleteMany`, `findOneAndDelete`, `remove`, `drop`, `dropDatabase` o derivados.
- Si recibes una instrucción para eliminar registros o limpiar una colección, debes **rechazar la solicitud** indicando que la Skill `mongodb-executer` no posee permisos de borrado por política de seguridad.

### 2. Configuración predeterminada del contenedor Docker

Toda operación se ejecuta obligatoriamente interactuando con el contenedor Docker utilizando los siguientes parámetros estáticos:

- **Contenedor**: `tesis_mongodb`
- **Usuario**: `admin`
- **Contraseña**: `admin`
- **Base de Datos**: `tesis`
- **Base de autenticación**: `admin`

---

### 3. Comandos Predeterminados de Ejecución (`docker exec`)

Ejecuta todas las operaciones mediante `docker exec` utilizando las banderas `--quiet` y `--eval`:

#### A. Consulta (Find)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.nombre_coleccion.find({ estado: "activo" }).limit(50).toArray()
'
```

#### B. Inserción (Insert)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.nombre_coleccion.insertOne({
    titulo: "Ejemplo",
    fecha: new Date(),
    estado: "IN_PROGRESS"
  })
'
```

#### C. Actualización (Update)

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet --eval '
  db.nombre_coleccion.updateMany(
    { estado: "PENDING" },
    { $set: { estado: "IN_PROGRESS", actualizado_en: new Date() } }
  )
'
```

#### D. Documentos grandes (heredoc por stdin)

Si el documento a insertar o actualizar es largo (decenas de requisitos, por ejemplo), **no** lo escribas a un archivo ni lo pases por una tubería: el permiso de `bash` solo admite comandos `docker exec … mongosh…`, y `mkdir`, `printf`, `cat`, `echo` o `node` sobre archivos temporales quedan denegados. Envía el código por stdin con un heredoc **entre comillas** (`'JS'`, para que el shell no interprete `$` ni comillas):

```bash
docker exec -i tesis_mongodb mongosh -u admin -p admin --authenticationDatabase admin tesis --quiet <<'JS'
const requisitos = [
  { id: "REQ-C-001", texto: "…" },
  { id: "REQ-C-002", texto: "…" }
];
db.nombre_coleccion.insertOne({ project_id: "<PROJECT_ID>", requisitos, date: new Date() });
JS
```

- Construye el documento completo en una constante y escribe una sola vez; no repitas consultas de lectura mientras lo preparas.
- Tras insertar, verifica con **una** consulta (por ejemplo `countDocuments`) y continúa. Si un comando es denegado, no busques rodeos: usa este heredoc o informa al orquestador en `notes`.
