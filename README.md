# Sistema multiagente para obtener requisitos y diseñar una arquitectura de microservicios

Material de la tesis: instrucciones de los agentes, *scripts*, fuentes, resultados y datos de evaluación del caso de
gestión de laboratorios de la DTIC de la Universidad de Cuenca.

## Contenido

| Carpeta | Qué contiene |
|---|---|
| `.opencode/agents` | Instrucciones (*prompts*) de los agentes |
| `.opencode/skills` | Procedimientos reutilizables |
| `.opencode/tools`, `.opencode/docker` | *Scripts*, agrupamiento y servicios de apoyo |
| `.opencode/refs/schemas` | Esquemas de los artefactos |
| `.opencode/config/judges.json` | Modelos y configuración de los jueces |
| `gestion-laboratorios-final/refs` | Las siete fuentes de entrada |
| `gestion-laboratorios-final/docs` | Las mismas fuentes convertidas a Markdown, incluida la transcripción |
| `gestion-laboratorios-final/diagramas` | Diagramas de casos de uso y de arquitectura generados |
| `evaluacion/diseno` | Requisitos, conflictos, casos de uso, servicios y contratos obtenidos |
| `evaluacion/fuentes` | Dificultades introducidas en las fuentes y guion de la entrevista grabada |
| `evaluacion/validacion-oe1` | Calidad de los requisitos: valoraciones de los jueces, muestra, respuestas y análisis |
| `evaluacion/validacion-oe2` | Completitud funcional: instrumento, respuestas y análisis |
| `evaluacion/oe3` | Modularidad |
| `evaluacion/oe4` | Costo, tiempo e intervención humana |

## Versión evaluada

- Ejecución del 24 de noviembre de 2026, proyecto `963b1c1e-ae8d-437b-beb9-60c96f136f02`.
- OpenCode 1.18.35. Modelo generador: DeepSeek V4.1 Flash. Jueces: GPT-6 Luna, Kimi K3 y Qwen3.8-Flash.
- `.opencode` corresponde a la versión utilizada en esa ejecución. Los análisis de `evaluacion` se elaboraron después.

Los cuadernos (`.ipynb`) contienen los resultados y las figuras. Al ejecutarlos se generan también las tablas en Excel.

## Ejecución

Requisitos: Docker, Node.js, `pdftotext`, LibreOffice, `ffmpeg` y OpenCode con acceso a los modelos.

1. Instalar las dependencias: `npm ci --prefix .opencode`.
2. Iniciar los servicios: `docker compose -f .opencode/docker/docker-compose.yml up -d`.
3. Colocar las fuentes en `<proyecto>/refs`.
4. Abrir OpenCode en esta carpeta, seleccionar el agente `orquestador` e indicarle el nombre del proyecto. Su modelo está fijado en `.opencode/agents/orquestador.md` y los demás agentes lo heredan.
5. Responder las consultas. El proceso se detiene al terminar los requisitos y continúa con la arquitectura cuando se le indica.

Los modelos no son deterministas, por lo que una nueva ejecución puede producir resultados distintos.

## Datos personales

Los profesionales de la DTIC se identifican con códigos (E1 a E8) y los evaluadores de requisitos, con iniciales. Se
retiraron nombres y correos. Las credenciales de MongoDB en la configuración son valores locales de desarrollo.
Algunos registros conservan rutas del equipo donde se ejecutó el proceso.
