"""Genera la planilla de V1 (OE1) a partir de muestra-v1.json (salida de muestrear_v1.py).

Hojas: «Indicaciones» (qué se evalúa y cómo) · «Evaluación» (una fila por requisito, 4 columnas «Cumple»/«No cumple» y observación)
El evaluador elige texto, no 1/0, por ser más intuitivo; al analizar se convierte: Cumple = 1, No cumple = 0.
· «_meta» (oculta: semilla de orden, proyecto, fecha).
Cada evaluador recibe su propio archivo con los mismos 23 requisitos en un orden barajado distinto (semilla del orden
= semilla base + número de evaluador), para que el cansancio no recaiga siempre sobre los mismos requisitos.
Las 4 características y sus criterios son los mismos que aplicaron los jueces LLM (`r-validador`), en lenguaje llano.

Uso:
  uv run --with openpyxl python evaluacion/validacion-oe1/generar_plantilla_v1.py [--evaluadores 3]
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import random

from openpyxl import Workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.datavalidation import DataValidation

AQUI = os.path.dirname(os.path.abspath(__file__))
SEMILLA_ORDEN = 1000

CRITERIOS = [
    (
        "No ambiguo",
        "¿Se entiende de una sola manera?",
        "Dos personas que lo lean entenderían lo mismo y construirían lo mismo.",
        "Admite dos o más lecturas razonables que llevarían a construir cosas distintas. Señales: «etc.», «y/o», "
        "pronombres sin referente claro («lo», «este»), términos con dos significados.",
        "No cumple → «El sistema debe notificar a los responsables.» (¿quiénes son?, ¿por qué medio?)",
    ),
    (
        "Completo",
        "¿Tiene toda la información necesaria?",
        "Toda cantidad tiene su unidad, toda condición su valor y toda acción su responsable.",
        "Falta una unidad, un valor, el actor o el momento en que ocurre, y quien lo implemente tendría que "
        "preguntarlo o inventarlo.",
        "No cumple → «Avisar con anticipación antes del vencimiento.» (¿cuánta anticipación?)",
    ),
    (
        "Verificable",
        "¿Se puede comprobar con una prueba?",
        "Se puede escribir una prueba objetiva con lo que dice el texto: «dado X, cuando Y, se comprueba Z».",
        "Solo admite juicios subjetivos (adjetivos sin umbral: «rápido», «fácil», «adecuado») o no se puede comprobar.",
        "No cumple → «La consulta debe ser rápida.» · Cumple → «La consulta debe responder en menos de 2 segundos.»",
    ),
    (
        "Apropiado",
        "¿Tiene el nivel de detalle correcto?",
        "Dice QUÉ debe hacer el sistema (comportamiento observable), sin decir CÓMO construirlo.",
        "Es demasiado general (no dice quién, qué ni cuándo) o demasiado específico (nombra una tecnología, base de "
        "datos, pantalla, botón o algoritmo concreto).",
        "No cumple → «Guardar los préstamos en PostgreSQL.» · No cumple → «El sistema debe ser eficiente.»",
    ),
]

INTRO = [
    "Evaluación de la calidad de requisitos (validación V1)",
    "",
    "Para qué: un sistema basado en inteligencia artificial generó los requisitos de un sistema de gestión de "
    "laboratorios universitarios (préstamos, reservas, inventario, mantenimiento y reportes). Su calidad ya fue "
    "calificada automáticamente; su evaluación permite comprobar si esa calificación coincide con el juicio de una "
    "persona. No hay respuestas «esperadas»: interesa su criterio.",
    "",
    "Qué hacer:",
    "1. Lea las 4 características de la tabla de abajo (2 minutos).",
    "2. En la hoja «Evaluación», lea cada requisito y elija en cada característica «Cumple» o «No cumple».",
    "3. Si marca algún «No cumple», escriba en «Observación» una frase con el motivo (qué falta o qué es ambiguo).",
    "4. Califique cada característica por separado: un defecto en una no obliga a marcar «No cumple» en las demás.",
    "5. Juzgue solo con el texto del requisito. Si duda, decida por la opción que le parezca más razonable.",
    "",
    "Trabaje solo, sin consultar a otras personas. Son 23 requisitos; tiempo estimado: 30 minutos. Al terminar, "
    "guarde el archivo y envíelo al autor.",
]

AZUL = PatternFill("solid", fgColor="1F4E78")
GRIS = PatternFill("solid", fgColor="F2F2F2")
ROJO = PatternFill("solid", fgColor="F8CBAD")
VERDE = PatternFill("solid", fgColor="E2EFDA")
BLANCO_B = Font(bold=True, color="FFFFFF")
FINO = Side(style="thin", color="BFBFBF")
BORDE = Border(left=FINO, right=FINO, top=FINO, bottom=FINO)
AJUSTE = Alignment(wrap_text=True, vertical="top")


def hoja_indicaciones(ws) -> None:
    ws.title = "Indicaciones"
    for c, w in zip("ABCDE", (16, 30, 42, 52, 46)):
        ws.column_dimensions[c].width = w
    fila = 1
    for linea in INTRO:
        ws.cell(fila, 1, linea)
        ws.merge_cells(start_row=fila, start_column=1, end_row=fila, end_column=5)
        ws.cell(fila, 1).alignment = Alignment(wrap_text=True, vertical="top")
        if fila == 1:
            ws.cell(fila, 1).font = Font(bold=True, size=14)
        elif len(linea) > 150:
            ws.row_dimensions[fila].height = 16 * (len(linea) // 150 + 1)  # celdas unidas no ajustan solas su alto
        fila += 1
    fila += 1
    for j, t in enumerate(("Característica", "Pregunta", "Cumple si…", "No cumple si…", "Ejemplo"), 1):
        c = ws.cell(fila, j, t)
        c.fill, c.font, c.border = AZUL, BLANCO_B, BORDE
    for nombre, pregunta, si, no, ej in CRITERIOS:
        fila += 1
        for j, t in enumerate((nombre, pregunta, si, no, ej), 1):
            c = ws.cell(fila, j, t)
            c.alignment, c.border = AJUSTE, BORDE
        ws.cell(fila, 1).font = Font(bold=True)
        ws.row_dimensions[fila].height = 62
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True


def hoja_evaluacion(wb, requisitos: list[dict]) -> None:
    ws = wb.create_sheet("Evaluación")
    cab = ["N.º", "ID", "Requisito"] + [c[0] for c in CRITERIOS] + ["Observación (obligatoria si hay algún «No cumple»)"]
    anchos = [5, 11, 80] + [14] * len(CRITERIOS) + [45]
    for j, (t, w) in enumerate(zip(cab, anchos), 1):
        c = ws.cell(1, j, t)
        c.fill, c.font, c.border = AZUL, BLANCO_B, BORDE
        c.alignment = Alignment(wrap_text=True, horizontal="center", vertical="center")
        ws.column_dimensions[c.column_letter].width = w
    ws.row_dimensions[1].height = 32
    for i, r in enumerate(requisitos, 1):
        fila = i + 1
        vals = [i, r["id"], r["texto"]] + [None] * len(CRITERIOS) + [None]
        for j, v in enumerate(vals, 1):
            c = ws.cell(fila, j, v)
            c.border, c.alignment = BORDE, AJUSTE
            if 4 <= j < 4 + len(CRITERIOS):
                c.fill = GRIS
                c.alignment = Alignment(horizontal="center", vertical="center")
        ws.row_dimensions[fila].height = max(30, 15 * (len(r["texto"]) // 95 + 1))
    ultima = len(requisitos) + 1
    col_fin = chr(ord("D") + len(CRITERIOS) - 1)
    rango = f"D2:{col_fin}{ultima}"
    dv = DataValidation(type="list", formula1='"Cumple,No cumple"', allow_blank=True,
                        error="Elija «Cumple» o «No cumple» de la lista.", errorTitle="Valor no válido")
    ws.add_data_validation(dv)
    dv.add(rango)
    ws.conditional_formatting.add(rango, FormulaRule(formula=['D2="No cumple"'], fill=ROJO))
    ws.conditional_formatting.add(rango, FormulaRule(formula=['D2="Cumple"'], fill=VERDE))
    ws.freeze_panes = "D2"
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_title_rows = "1:1"


def construir(muestra: dict, evaluador: int, out: str) -> None:
    orden = list(muestra["requisitos"])
    semilla = SEMILLA_ORDEN + evaluador
    random.Random(semilla).shuffle(orden)
    wb = Workbook()
    hoja_indicaciones(wb.active)
    hoja_evaluacion(wb, orden)
    meta = wb.create_sheet("_meta")
    meta.append(["evaluador", "semilla_orden", "semilla_muestra", "project_id", "generado"])
    meta.append([evaluador, semilla, muestra["semilla"], muestra["project_id"],
                 datetime.datetime.now().isoformat(timespec="seconds")])
    meta.sheet_state = "hidden"
    wb.active = 1
    wb.save(out)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--muestra", default=os.path.join(AQUI, "muestra-v1.json"))
    ap.add_argument("--evaluadores", type=int, default=3)
    ap.add_argument("--salida", default=AQUI)
    a = ap.parse_args()
    with open(a.muestra, encoding="utf-8") as f:
        muestra = json.load(f)
    for e in range(1, a.evaluadores + 1):
        out = os.path.join(a.salida, f"V1-evaluacion-requisitos-E{e}.xlsx")
        construir(muestra, e, out)
        print(f"{out}: {len(muestra['requisitos'])} requisitos, orden con semilla {SEMILLA_ORDEN + e}")


if __name__ == "__main__":
    main()
