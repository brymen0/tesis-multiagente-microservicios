# service_specifications — catálogo canónico de operaciones por servicio

Colección: `service_specifications`. Un documento por `(project_id, module: "architecture", group_id)`; se genera en Fase 7 antes de especificar contratos. No migra corridas anteriores.

```json
{
  "project_id": "UUID",
  "module": "architecture",
  "group_id": "id de grupo Fase 3",
  "service_name": "nombre exacto del grupo",
  "operations": [
    {
      "operation_id": "EXEC:<id_uc> (estable en el proyecto)",
      "name": "camelCase",
      "parameters": [{"name": "string", "type": "tipo"}],
      "return_type": "tipo o void",
      "use_case_id": "id_uc",
      "requirements": ["REQ-C"]
    }
  ],
  "external_ports": [
    {
      "port_id": "id estable devuelto por boundary-plan",
      "external_system_id": "id devuelto por boundary-plan",
      "external_system_name": "nombre respaldado por requisitos",
      "direction": "inbound | outbound",
      "interaction_ids": ["id global devuelto por boundary-plan"],
      "methods": [
        {
          "operation_id": "EXEC:<id_uc> para entrada; OUT:<id global de interacción> para salida",
          "name": "camelCase",
          "parameters": [{"name": "string", "type": "tipo"}],
          "return_type": "tipo o void",
          "use_case_id": "id_uc responsable",
          "requirements": ["REQ-C"],
          "interaction_ids": ["id global de interacción"]
        }
      ]
    }
  ],
  "dtos": [{"name": "tipo", "kind": "DTO | ENTITY | VALUE_OBJECT", "fields": [{"name": "campo", "type": "tipo"}]}],
  "enums": [{"name": "tipo", "values": ["valor"]}],
  "date": "Date"
}
```

- Exactamente una operación de ejecución por cada caso asignado al grupo, incluidos los internos y temporales. La firma es juicio del agente a partir de sus flujos; nunca del script. No crea endpoints ni protocolos.
- `boundary-plan.mjs` deriva identidad, dirección, grupos y referencias desde especificaciones explícitas. El agente no añade ni quita puertos respecto del plan. No inventar un servidor de correo/proveedor comercial; usar el sistema o capacidad externa descrita en la fuente.
- Inbound: una referencia a la operación de ejecución canónica del caso, con idénticos nombre, parámetros y retorno. Outbound: una operación por interacción explícita, responsable del paso referenciado, sin atribuirle ejecución del caso ni del sistema externo.
- `requirements` de ejecución coincide con req_ids del modelo; en puertos outbound corresponde al req_id de la interacción. Consultas de datos entre microservicios continúan en las especificaciones de contratos y no cuentan como ejecución.
- Identidad de operación única por proyecto. Tipos definidos una vez por servicio en dtos/enums, nombres sin variantes contradictorias; los contratos copian las definiciones necesarias y las firmas canónicas.
- Un servicio sin contratos también tiene catálogo y se dibuja como participante. Sistemas externos y disparadores no son grupos de Fase 3 ni se cuentan como microservicios.
- Escritura idempotente: `db.service_specifications.updateOne({project_id, module: "architecture", group_id}, {$set: documento}, {upsert:true})`. Lectura: `db.service_specifications.find({project_id, module: "architecture"}).toArray()`. A través de la skill de persistencia, sin borrados.
- Fuente de entrada: grupos Fase 3, casos de uso, especificaciones, requisitos y dominio. No regenerar sobre pares/grupos obsoletos: proyecto limpio o detener y reportar.
