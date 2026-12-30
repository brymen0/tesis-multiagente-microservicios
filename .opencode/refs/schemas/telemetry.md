# telemetry — esquema autoritativo

Colección: `telemetry`. **Append-only: un documento por recolección** (`collect.mjs --persist`). No la escribe ningún agente: la genera `.opencode/tools/telemetry/collect.mjs` a partir de `opencode export` y de `workflows`/`human_decisions`.

```json
{
  "id": "UUID",
  "project_id": "UUID",
  "module": "string | null (módulo recolectado; null = todos)",
  "collected_at": "Date",
  "window": { "since": "number (epoch ms) | null", "until": "number (epoch ms) | null" },
  "git": { "commit": "string", "dirty": "boolean", "tags": ["string"] },
  "agents": [
    {
      "agent": "string",
      "prompt_sha256": "string | null (hash del archivo .opencode/agents/<agent>.md)",
      "models": ["string (proveedor/modelo)"],
      "sessions": "number",
      "messages": "number (mensajes del asistente)",
      "tokens": { "input": 0, "output": 0, "reasoning": 0, "cache_read": 0, "cache_write": 0, "total": 0 },
      "cost": "number",
      "busy_ms": "number (suma de completed - created de los mensajes del asistente)",
      "workflow_done": "number | null (tareas DONE del log de proceso)",
      "retries_estimate": "number | null (max(0, sessions - workflow_done); estimación)"
    }
  ],
  "totals": { "sessions": 0, "messages": 0, "tokens": {}, "cost": 0, "busy_ms": 0 },
  "human": { "decisions": 0, "closed": 0, "by_resolution": {}, "wall_ms": "number (tiempo de reloj de espera humana, sin doble conteo)" },
  "notes": ["string (advertencias: sin tag, árbol sucio, sesiones no exportables)"]
}
```

- No guarda el contenido de las conversaciones, solo contadores y hashes.
- Las sesiones de opencode no llevan `project_id`: se asignan por carpeta del repositorio y ventana de tiempo. No borrar las sesiones de opencode durante la corrida.
- Para la corrida oficial: fijar el modelo en la configuración de opencode, congelar el pipeline con un `git tag` y ejecutar `collect.mjs --persist` al cerrar cada módulo.
