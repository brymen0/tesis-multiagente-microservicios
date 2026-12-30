---
name: module-tasks
description: Contabilidad del plan de tareas y del log de proceso de un orquestador de módulo. Inicia o reanuda el plan, cierra cada tarea, pasa a la siguiente, aplica los reintentos y muestra la línea de progreso. Cárgala al empezar la sesión del módulo.
license: MIT
compatibility: opencode
metadata:
  audience: orchestrators
  category: workflow-state
  tool: docker-mongosh
---

## Lo que hago

Fijo la mecánica común del estado de un módulo. Tu prompt define lo propio: qué tareas crear, qué verificar antes de empezar y qué fallos detienen el módulo. Lee y escribe con la skill `mongodb-executer`, resolviendo las colecciones del plan de tareas y del log de proceso desde los refs de tu payload. Filtra siempre por `project_id` y por el `module` activo.

## Al empezar

1. Consulta el último workflow del módulo en el log de proceso.
2. Consulta las tareas del módulo en el plan de tareas.
3. **Si no hay plan (primera vez):** haz las verificaciones de entrada que pida tu prompt; crea el plan con la lista de tareas que define tu prompt (con la operación de escritura que ejemplifica el schema del plan) y deja activa la primera; registra el workflow inicial (`agent` = tú, `action: "init <module>"`, `module`).
4. **Si ya hay plan (reanudación):** aplica primero la reconciliación que pida tu prompt, si la hay; después continúa desde la primera tarea activa o pendiente, según los estados que declare el schema.

## Al terminar cada tarea

1. Cierra la tarea en el plan con el estado de cierre que declare su schema.
2. Cierra el workflow en el log de proceso con `agent` = quién actuó (el subagente o tú) y la `action` concreta.
3. Si quedan tareas, activa la siguiente, registra un workflow en progreso e invócala. Si no quedan, pasa al cierre del módulo.
4. Antes de cada invocación y en cada cierre, ejecuta `node .opencode/tools/status.mjs --line --step "<qué vas a hacer ahora>"`. Es una lectura de estado: no calcules el progreso a mano.

No esperes a que termine todo el módulo: cada tarea se cierra en cuanto termina.

## Reintentos

Ante un fallo de un subagente (error de herramienta, tiempo agotado o reporte de que no completó su artefacto), reintenta hasta **2 veces más**. Si sigue fallando, marca la tarea con el estado de fallo manual que declare el schema. Tu prompt dice si ese fallo detiene el módulo o permite seguir con las demás tareas.

## Reglas

- Usa solo los valores de estado que declare cada schema.
- Las tareas con fallo manual cuentan como cerradas para el cierre del módulo (decisión documentada).
