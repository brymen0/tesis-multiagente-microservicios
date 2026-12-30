# Reunión DTIC – Sistema de laboratorios
**Fecha:** 29-10-2026
**Asistentes:** Dir. DTIC, líder de desarrollo, infra, analista (yo)
**Estado:** notas rápidas, falta pasar en limpio

## Contexto
- Memo FFING pide préstamo de equipos. Director: "que sirva para todas las facultades desde el arranque, no solo Ingeniería".
- Inventario inicial: Excel por laboratorio. Subir masivo (importador). Ver con activos fijos.

## Decisiones / acuerdos
- Integrar con **activos fijos desde la primera fase** (el director insiste, código de activo debe venir de allá).
- App web, que se vea bien en celular. No nativa (nadie para mantenerla).
- Etiquetas QR por equipo, impresión desde el sistema, lectura con la cámara del celular.
- Auditoría: bitácora de todo movimiento, sin borrado.
- LOPDP: datos de estudiantes (cédula, correo, carrera). Revisar con jurídico qué se guarda y cuánto tiempo.
- Disponibilidad: en horario de atención de los labs (7h–19h aprox), respaldos diarios. No 24/7.
- Despliegue en nuestra infra (VMs del DTIC). Tecnologías que podamos mantener: nada exótico.
- API documentada para que otros sistemas (académico, TH) consuman. Futuro.

## Integraciones (borrador)
- Directorio institucional (cuentas @ucuenca).
- Correo institucional → notificaciones.
- Académico → validar matrícula, carrera, asignaturas.
- TH → validar docentes y laboratoristas.
- Activos fijos → ver arriba.

## Pendientes
- [ ] Confirmar nombres exactos de los sistemas.
- [ ] Pedir a Pablo el esquema de activos fijos.
- [ ] Revisar vacaciones del equipo en diciembre (afecta plazos).
- [ ] Hablar con jurídico por LOPDP.
- [ ] Estimar equipo y plazo. No hay fechas aún.