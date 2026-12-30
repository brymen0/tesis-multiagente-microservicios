"""Genera la plantilla de evaluación de OE2 (un solo archivo con las instrucciones dentro).

Se sube a Google Drive como Google Sheets y se comparte con un enlace «/copy»: cada profesional trabaja en su copia.
Hojas: Instrucciones · 1. Funcionalidades · 2. Servicios · Consulta - Diseño · _meta (oculta).

- Funcionalidades: la matriz de trazabilidad. Los 19 RF del gold, cada uno con una fila por caso de uso del diseño que
  lo resuelve (caso, qué hace, servicio, operación; EVIDENCIA, lectura del autor). El profesional marca, con dos clics
  por funcionalidad, si el sistema debe hacer eso (valida la lista) y su estado: cubierta / parcial / no cubierta.
  Las reglas de negocio del gold quedan fuera de OE2 (el objetivo habla de funcionalidades).
- Servicios: extra cualitativo; el profesional dice si está de acuerdo con la división en servicios.
- Consulta - Diseño: todos los casos con su servicio y operación, solo para buscar evidencia.
- Con --matriz se escribe aparte la matriz de trazabilidad completa (funcionalidad → caso → servicio → operación → REQ-C),
  para el anexo de la tesis; no se entrega a los evaluadores.

Uso: python generar_plantilla.py --project <project_id> --out Plantilla-validacion-OE2.xlsx [--matriz M.xlsx] [--borrador]
"""
import argparse
import datetime
import math
import os
import unicodedata
from urllib.parse import unquote

import pymongo
from openpyxl import Workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

# Requisitos funcionales del gold (§1): id, nombre, qué debe hacer.
FUNCIONALIDADES = [
    ("RF-01", "Registrar equipos", "Registrar equipos con código, nombre, marca, modelo, serie, laboratorio, ubicación, estado y foto."),
    ("RF-02", "Etiquetas QR", "Generar e imprimir etiquetas QR por equipo y leerlas desde el celular."),
    ("RF-03", "Kits", "Agrupar equipos en kits (por ejemplo, un kit de práctica con varios componentes)."),
    ("RF-04", "Importar inventario", "Importar el inventario existente desde Excel o desde el sistema de activos fijos."),
    ("RF-05", "Registrar entrega", "Registrar la entrega de un equipo a un usuario, con fecha y hora de devolución prevista."),
    ("RF-06", "Registrar devolución", "Registrar la devolución y el estado en que vuelve el equipo."),
    ("RF-07", "Consultar prestados", "Consultar en tiempo real qué equipos están prestados, a quién y hasta cuándo."),
    ("RF-08", "Autorizar restringidos", "Requerir la autorización de un docente o del jefe de laboratorio para equipos restringidos."),
    ("RF-09", "Bloquear por atraso o daño", "Bloquear nuevos préstamos a usuarios con atrasos o daños pendientes."),
    ("RF-10", "Iniciar sesión", "Iniciar sesión con la cuenta institucional."),
    ("RF-11", "Reservar con anticipación", "Reservar equipos con anticipación en un calendario de disponibilidad."),
    ("RF-12", "Reservar para un grupo", "Reservar equipos o puestos para un grupo de práctica de una asignatura."),
    ("RF-13", "Registrar mantenimientos", "Registrar mantenimientos preventivos y correctivos, con fecha, responsable y costo."),
    ("RF-14", "Programar mantenimientos", "Programar mantenimientos por fecha o por horas de uso y avisar cuando se acerquen."),
    ("RF-15", "Reportar daño desde el celular", "Reportar un daño o incidencia desde el celular, con foto."),
    ("RF-16", "Correos al usuario", "Enviar correos de confirmación, recordatorio de devolución y aviso de atraso."),
    ("RF-17", "Avisar al laboratorista", "Avisar al laboratorista cuando haya una reserva o solicitud nueva."),
    ("RF-18", "Historial por equipo", "Consultar el historial completo de uso de cada equipo."),
    ("RF-19", "Exportar reportes", "Exportar reportes a Excel y PDF."),
]

# Lectura de trazabilidad del autor: solo los casos que mencionan la funcionalidad de forma explícita.
# Corrida definitiva del 2026-11-24 (963b1c1e…, BIT-239/BIT-242). Criterio: casos cuya especificación realiza la
# funcionalidad o una parte de ella (incluye los que la amplían, p. ej. liberar la reserva no retirada en RF-11);
# no se agregan casos solo por estar relacionados.
EVIDENCIA = {
    "RF-01": ["UC-023", "UC-024"],
    "RF-02": ["UC-003", "UC-004"],
    "RF-03": ["UC-004", "UC-007"],
    "RF-04": ["UC-024", "UC-023"],
    "RF-05": ["UC-004", "UC-005"],
    "RF-06": ["UC-007", "UC-025"],
    "RF-07": ["UC-008", "UC-019"],
    "RF-08": ["UC-006"],
    "RF-09": ["UC-004", "UC-007", "UC-026"],
    "RF-10": ["UC-001", "UC-022"],
    "RF-11": ["UC-010", "UC-029", "UC-011"],
    "RF-12": ["UC-010", "UC-005"],
    "RF-13": ["UC-028"],
    "RF-14": ["UC-027", "UC-014", "UC-007", "UC-017"],
    "RF-15": ["UC-025"],
    "RF-16": ["UC-009"],
    "RF-17": ["UC-010"],
    "RF-18": ["UC-015", "UC-019", "UC-023"],
    "RF-19": ["UC-015", "UC-016", "UC-017", "UC-018"],
}

ESTADOS = ["Cubierta", "Parcial", "No cubierta"]

# ------------------------------------------------------------------ estilo sobrio

F = Font(name="Arial", size=10)
FB = Font(name="Arial", size=10, bold=True)
FT = Font(name="Arial", size=13, bold=True)
FI = Font(name="Arial", size=9, italic=True, color="7F7F7F")
HEAD = PatternFill("solid", fgColor="E7E6E6")
ANSWER = PatternFill("solid", fgColor="FFF8E1")     # dónde se responde
TODO = PatternFill("solid", fgColor="FFFF00")       # lo completa el autor antes de compartir
FALTA = PatternFill("solid", fgColor="F8CBAD")      # «qué falta» vacío con estado parcial o no cubierta
LINE = Side(style="thin", color="D0D0D0")
BOX = Border(left=LINE, right=LINE, top=LINE, bottom=LINE)
WRAP = Alignment(wrap_text=True, vertical="top")


def put(ws, ref, value=None, font=F, fill=None, box=False):
    c = ws[ref]
    c.value = value
    c.font, c.alignment = font, WRAP
    if fill:
        c.fill = fill
    if box:
        c.border = BOX
    return c


def widths(ws, cols):
    for i, w in enumerate(cols, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w


def fit(ws, row, min_lines=1):
    lines = min_lines
    for c in ws[row]:
        if isinstance(c.value, str):
            w = ws.column_dimensions[c.column_letter].width or 10
            lines = max(lines, sum(max(1, math.ceil(len(p) / (w * 1.05))) for p in c.value.split("\n")))
    ws.row_dimensions[row].height = min(13.5 * lines + 4, 409)


def header(ws, row, names):
    for i, n in enumerate(names, start=1):
        c = put(ws, f"{get_column_letter(i)}{row}", n, FB, HEAD, True)
        c.alignment = Alignment(wrap_text=True, vertical="center")
    ws.row_dimensions[row].height = 30


def dropdown(ws, values, rng):
    dv = DataValidation(type="list", formula1='"' + ",".join(values) + '"', allow_blank=True, showErrorMessage=True,
                        errorTitle="Valor no válido", error="Elija una opción de la lista.")
    ws.add_data_validation(dv)
    dv.add(rng)


def print_wide(ws):
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True


# ------------------------------------------------------------------ hojas

def instrucciones(wb, borrador):
    ws = wb.active
    ws.title = "Instrucciones"
    ws.sheet_view.showGridLines = False
    widths(ws, [24, 90])
    rows = []  # (texto col A, texto col B, estilo, relleno B, borde, desplegable de B)

    def line(a="", b=None, font=F, fill_b=None, box=False, opciones=None):
        rows.append((a, b, font, fill_b, box, opciones))

    line("Evaluación del diseño de un sistema de gestión de laboratorios", font=FT)
    if borrador:
        line("Borrador: las hojas 1, 2 y Consulta usan datos de una corrida de prueba.", font=FI)
    line()
    line("Qué se evalúa", font=FB)
    line("Este trabajo forma parte de una tesis. Se construyó un sistema multiagente: varios agentes basados en modelos "
         "de lenguaje, cada uno con una tarea específica, que trabajan en secuencia y con revisión humana en los puntos "
         "clave. A partir de las fuentes de un cliente (entrevistas, incluso en audio, correos, chats y documentos), el "
         "sistema hace dos fases de la ingeniería de software:")
    line("Requisitos", "Extrae y consolida los requisitos y arma el modelo de casos de uso: qué hace el sistema y quién "
                       "lo usa.")
    line("Arquitectura", "Agrupa los casos de uso en microservicios y define las operaciones de cada servicio y los "
                         "contratos entre ellos.")
    line("El sistema no produce código. Su resultado es un diseño (casos de uso, servicios y operaciones), y es eso lo "
         "que se le pide evaluar: lo que el diseño describe, no si un programa funcionaría. Le pedimos su criterio "
         "profesional; no hay respuestas correctas ni incorrectas, y sus respuestas se usan solo con fines académicos.")
    line()
    line("El caso de estudio y el documento de referencia", font=FB)
    line("El caso de estudio es un sistema de gestión de laboratorios de la universidad. Como referencia se usa un "
         "prediseño del documento de requisitos, entregado por el director de la Dirección de TIC (todavía no "
         "aprobado). De ese documento salen las funcionalidades de la hoja 1. Solo le pedimos "
         "confirmar con un clic si cada una es algo que el sistema debe hacer; no hace falta revisar el documento.")
    line()
    line("El sistema de laboratorios en breve", font=FB)
    line("La universidad necesita un sistema único para inventariar los equipos de sus laboratorios, gestionar su "
         "préstamo y conservar el historial de uso de cada equipo. Incluye inventario, préstamos, reservas, "
         "mantenimiento y reportes. No incluye insumos ni reactivos, la contabilidad de activos fijos (solo se "
         "integra) ni los horarios de clase. Lo usan estudiantes, docentes, laboratoristas, jefes de laboratorio, "
         "autoridades de la facultad y el personal de TI. Se integra con el inicio de sesión y el correo "
         "institucionales, y con los sistemas académico, de talento humano y de activos fijos.")
    line()
    line("Pasos (unos 30 a 40 minutos; trabaje solo, sin comentar sus respuestas con los otros evaluadores)", font=FB)
    line("1. Haga su copia", "Si abrió este archivo desde el enlace que le enviamos, pulse «Hacer una copia» y póngale "
                         "su nombre. Escriba sus datos al final de esta hoja.")
    line("2. Hoja «1. Funcionalidades»", "Cada bloque es algo que el sistema debe hacer; al lado están los casos de uso "
                                     "del diseño que lo resuelven, una fila por caso, con su servicio y su operación. "
                                     "Elija en las dos listas: si el sistema debe hacer eso y el estado. Escriba qué "
                                     "falta solo si no está cubierta.")
    line("Operaciones de apoyo", "En la hoja 1, lo que llama cada operación según su diagrama de secuencia: "
                             "consultas a otros servicios, sistemas externos y casos incluidos o extensiones "
                             "(«mismo servicio»). «[condicional]» indica que solo ocurre en ciertos casos.")
    line("3. Hoja «2. Servicios»", "Indique si está de acuerdo con cómo se agruparon los casos de uso en servicios.")
    line("4. Entregue", "Pulse «Compartir», escriba el correo de contacto (abajo) con permiso de «Editor» y envíe.")
    line("Consulta", "La hoja «Consulta - Diseño» lista todos los casos de uso con su servicio y operación. Úsela solo "
                     "si cree que algo está resuelto en un caso que no aparece en el bloque.")
    line()
    line("Estados", font=FB)
    line("Cubierta", "Uno o varios casos de uso, con su operación, hacen lo que se pide.")
    line("Parcial", "El diseño lo hace, pero le falta una condición, un actor o un dato.")
    line("No cubierta", "El diseño no lo hace, o solo lo menciona de pasada sin un caso que lo realice.")
    line("Nota", "Se evalúa lo que el diseño muestra: si no se ve en el diseño, no cuenta como cubierto.")
    line("Ejemplo", "Se pide «registrar pedidos solo de clientes activos». Si el caso «Registrar pedido» existe y valida "
                    "que el cliente esté activo: Cubierta. Si existe pero no lo valida: Parcial. Si no existe: No "
                    "cubierta.")
    line()
    line("Material de consulta", font=FB)
    line("Documento de referencia", "COMPLETAR: enlace al prediseño del documento de requisitos (DTIC)", fill_b=TODO)
    line("Diseño generado", "COMPLETAR: enlace a la carpeta del diseño generado (diagramas y especificaciones)", fill_b=TODO)
    line("Contacto", "COMPLETAR: nombre y correo del autor", fill_b=TODO)
    line("Fecha de entrega", "COMPLETAR: fecha límite", fill_b=TODO)
    line()
    line("Sus datos", font=FB)
    line("Nombre", "", fill_b=ANSWER, box=True)
    line("Cargo", "", fill_b=ANSWER, box=True)
    line("Años de experiencia", "", fill_b=ANSWER, box=True, opciones=["Menos de 3", "3 a 5", "6 a 10", "Más de 10"])
    line("Rol principal", "", fill_b=ANSWER, box=True,
         opciones=["Desarrollo", "Arquitectura", "Análisis de requisitos", "Gestión de proyectos", "Otro"])

    for r, (a, b, font, fill_b, box, opciones) in enumerate(rows, start=1):
        if b is None:
            put(ws, f"A{r}", a, font)
            ws.merge_cells(f"A{r}:B{r}")
            ws.row_dimensions[r].height = 15 if len(a) < 100 else 13.5 * math.ceil(len(a) / 118) + 4
        else:
            put(ws, f"A{r}", a, FB if a and font is F else font, box=box)
            put(ws, f"B{r}", b, font if a == "" else F, fill_b, box)
            ws.row_dimensions[r].height = max(15, 13.5 * math.ceil(max(len(b), 1) / 95) + 4)
            if opciones:
                dropdown(ws, opciones, f"B{r}")
    print_wide(ws)


def funcionalidades(wb, ucs, op_of, apoyo):
    """Matriz de evaluación: una fila por (funcionalidad, caso); funcionalidad y respuestas combinadas por bloque."""
    ws = wb.create_sheet("1. Funcionalidades")
    widths(ws, [7, 18, 30, 24, 42, 13, 28, 40, 13, 13, 30])
    header(ws, 1, ["ID", "Funcionalidad", "Qué debe hacer", "Caso de uso", "Qué hace el caso", "Servicio",
                   "Operación", "Operaciones de apoyo (lo que llama la operación)", "¿El sistema debe hacer esto?",
                   "Estado", "Qué falta (si no está cubierta)"])
    ws.freeze_panes = "D2"
    r = 2
    for fid, nom, desc in FUNCIONALIDADES:
        casos = EVIDENCIA[fid]
        ini, fin = r, r + len(casos) - 1
        for x in casos:
            svc, op = op_of[x]
            calls = "\n".join(apoyo.get(x, [])) or "—"
            for col, v in zip("DEFGH", [f"{x} {ucs[x]['nombre']}", ucs[x]["descripcion"], svc, op, calls]):
                put(ws, f"{col}{r}", v, box=True)
            fit(ws, r, 2)
            r += 1
        for col, v in zip("ABC", [fid, nom, desc]):
            put(ws, f"{col}{ini}", v, box=True)
        for col in "IJK":
            put(ws, f"{col}{ini}", None, fill=ANSWER, box=True)
        for col in "ABCIJK":
            for k in range(ini, fin + 1):  # borde en todas las celdas del bloque antes de combinar
                ws[f"{col}{k}"].border = BOX
            if fin > ini:
                ws.merge_cells(f"{col}{ini}:{col}{fin}")
    last = r - 1
    dropdown(ws, ["Sí", "No"], f"I2:I{last}")
    dropdown(ws, ESTADOS, f"J2:J{last}")
    ws.conditional_formatting.add(
        f"K2:K{last}", FormulaRule(formula=['AND(OR($J2="Parcial",$J2="No cubierta"),LEN(TRIM($K2))=0)'], fill=FALTA))
    r = last + 2
    put(ws, f"A{r}", "¿Falta alguna funcionalidad importante que el sistema debería tener? (opcional)", FB)
    ws.merge_cells(f"A{r}:K{r}")
    put(ws, f"A{r + 1}", None, fill=ANSWER, box=True)
    ws.merge_cells(f"A{r + 1}:K{r + 1}")
    ws.row_dimensions[r + 1].height = 60
    print_wide(ws)


def servicios(wb, ucs, services):
    ws = wb.create_sheet("2. Servicios")
    widths(ws, [16, 40, 70, 14, 44])
    header(ws, 1, ["Servicio", "Para qué sirve", "Casos de uso que agrupa", "¿Está de acuerdo con esta división?",
                   "Comentario (si no está de acuerdo)"])
    ws.freeze_panes = "B2"
    for r, (name, purpose, uc_ids) in enumerate(services, start=2):
        casos = "\n".join(f"{x} {ucs[x]['nombre']}" for x in uc_ids)
        for col, v in zip("ABC", [name, purpose, casos]):
            put(ws, f"{col}{r}", v, box=True)
        put(ws, f"D{r}", None, fill=ANSWER, box=True)
        put(ws, f"E{r}", None, fill=ANSWER, box=True)
        fit(ws, r, 2)
    last = len(services) + 1
    dropdown(ws, ["Sí", "No"], f"D2:D{last}")
    r = last + 2
    put(ws, f"A{r}", "Comentario general sobre la división en servicios (opcional)", FB)
    ws.merge_cells(f"A{r}:E{r}")
    put(ws, f"A{r + 1}", None, fill=ANSWER, box=True)
    ws.merge_cells(f"A{r + 1}:E{r + 1}")
    ws.row_dimensions[r + 1].height = 60
    print_wide(ws)


def consulta(wb, ucs, op_of, apoyo):
    ws = wb.create_sheet("Consulta - Diseño")
    widths(ws, [9, 34, 60, 16, 30, 40])
    header(ws, 1, ["Caso", "Nombre", "Descripción", "Servicio", "Operación", "Operaciones de apoyo"])
    ws.freeze_panes = "C2"
    for r, x in enumerate(sorted(op_of), start=2):
        svc, op = op_of[x]
        calls = "\n".join(apoyo.get(x, [])) or "—"
        for col, v in zip("ABCDEF", [x, ucs[x]["nombre"], ucs[x]["descripcion"], svc, op, calls]):
            put(ws, f"{col}{r}", v, box=True)
        fit(ws, r)
    print_wide(ws)


def meta(wb, project, borrador):
    ws = wb.create_sheet("_meta")
    for r, (k, v) in enumerate([
        ("proyecto", project),
        ("generado", datetime.date.today().isoformat()),
        ("lista", f"gold laboratorios: {len(FUNCIONALIDADES)} RF"),
        ("evidencia", "borrador (corrida de prueba)" if borrador else "corrida definitiva"),
    ], start=1):
        ws[f"A{r}"], ws[f"B{r}"] = k, v
    ws.sheet_state = "hidden"


def matriz(path, ucs, op_of, reqs_of, apoyo):
    """Matriz de trazabilidad completa para el anexo: una fila por funcionalidad y caso."""
    wb = Workbook()
    ws = wb.active
    ws.title = "Matriz"
    widths(ws, [7, 30, 9, 34, 16, 30, 44, 40])
    header(ws, 1, ["ID", "Funcionalidad", "Caso", "Nombre del caso", "Servicio", "Operación", "Operaciones de apoyo",
                   "REQ-C"])
    r = 2
    for fid, nom, _ in FUNCIONALIDADES:
        for x in EVIDENCIA[fid]:
            svc, op = op_of[x]
            calls = "\n".join(apoyo.get(x, [])) or "—"
            for col, v in zip("ABCDEFGH", [fid, nom, x, ucs[x]["nombre"], svc, op, calls,
                                           ", ".join(reqs_of.get(x, []))]):
                put(ws, f"{col}{r}", v, box=True)
            r += 1
    ws.freeze_panes = "A2"
    wb.save(path)


def norm(s):
    return unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()


def _decode(pid):
    """S_/E_ + hex del id del participante (p. ej. S_4752502d303034 -> GRP-004)."""
    try:
        return unquote(unquote(bytes.fromhex(pid[2:]).decode()))
    except ValueError:
        return pid


def load_apoyo(db, project, group_names, op_of, ext_names):
    """Por caso: lo que llama su operación en el diagrama de secuencia (otros servicios, sistemas externos y casos
    incluidos o extensiones del mismo servicio), en orden y sin repetir. [condicional] = dentro de opt/alt/break."""
    doc = db.sequence_diagrams.find_one({"project_id": project}) or {}
    out = {}
    for seq in doc.get("sequences", []):
        uc = seq["use_case_id"]
        own_op = op_of.get(uc, ("", ""))[1]
        own_svc = None
        calls = []

        def walk(steps, cond):
            nonlocal own_svc
            for st in steps:
                if st.get("type") == "message" and st.get("kind") != "reply":
                    name = st.get("label", "").split("(")[0].strip()
                    if name == own_op:
                        own_svc = st.get("to")
                        continue
                    to = st.get("to", "")
                    if to == own_svc:
                        dest = "mismo servicio"
                    elif to.startswith("S_"):
                        dest = group_names.get(_decode(to), _decode(to))
                    elif to.startswith("E_"):
                        raw = bytes.fromhex(to[2:]).decode()
                        dest = ext_names.get(raw) or ext_names.get(unquote(raw)) or _decode(to).removeprefix("EXT:")
                    else:
                        continue
                    item = f"{dest} · {name}" + (" [condicional]" if cond else "")
                    if item not in calls:
                        calls.append(item)
                for operand in st.get("operands", []):
                    walk(operand.get("steps", []), cond or st.get("operator") in ("opt", "alt", "break"))
                if st.get("type") != "message" and st.get("steps"):
                    walk(st["steps"], cond)

        walk(seq.get("steps", []), False)
        out[uc] = calls
    return out


def load(db, project):
    model = db.use_case_model.find_one({"project_id": project})
    ucs = {u["id_uc"]: u for u in model["use_cases"]}
    areas = {norm(a["nombre"]): (a["nombre"], a["descripcion"]) for a in model["areas"]}
    op_of, reqs_of, services, group_names, ext_names = {}, {}, [], {}, {}
    for spec in db.service_specifications.find({"project_id": project}).sort("group_id"):
        base = spec["service_name"].removesuffix("Service")
        name, purpose = areas.get(norm(base), (base, ""))
        group_names[spec["group_id"]] = name
        for port in spec.get("external_ports", []):
            ext_names[port["external_system_id"]] = port["external_system_name"]
            ext_names[unquote(port["external_system_id"])] = port["external_system_name"]
        for o in spec["operations"]:
            op_of[o["use_case_id"]] = (name, o["name"])
            reqs_of[o["use_case_id"]] = sorted(o.get("requirements", []))
        services.append((name, purpose, sorted({o["use_case_id"] for o in spec["operations"]})))
    missing = sorted({x for ids in EVIDENCIA.values() for x in ids if x not in ucs or x not in op_of})
    if missing:
        raise SystemExit(f"EVIDENCIA con casos que no existen o no tienen operación en el proyecto: {missing}")
    return ucs, op_of, reqs_of, services, load_apoyo(db, project, group_names, op_of, ext_names)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--matriz", help="ruta opcional de la matriz de trazabilidad completa (anexo)")
    ap.add_argument("--borrador", action="store_true")
    ap.add_argument("--mongo", default=os.environ.get("MONGO_URI", "mongodb://admin:admin@localhost:27017/?authSource=admin"))
    a = ap.parse_args()
    ucs, op_of, reqs_of, services, apoyo = load(pymongo.MongoClient(a.mongo, serverSelectionTimeoutMS=5000).tesis, a.project)
    wb = Workbook()
    instrucciones(wb, a.borrador)
    funcionalidades(wb, ucs, op_of, apoyo)
    servicios(wb, ucs, services)
    consulta(wb, ucs, op_of, apoyo)
    meta(wb, a.project, a.borrador)
    wb.save(a.out)
    print("ok", a.out)
    if a.matriz:
        matriz(a.matriz, ucs, op_of, reqs_of, apoyo)
        print("ok", a.matriz)


if __name__ == "__main__":
    main()
