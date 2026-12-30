#!/usr/bin/env python3
"""Espera humana por actividad del revisor en la ejecucion evaluada (R1-23).

Solo lectura: empareja apertura y cierre de cada intervencion en oe4-datos.json y une los intervalos simultaneos, como
en oe4-recalculado.json. Comprueba que las actividades suman la espera total informada. No mide trabajo efectivo.
Uso: python3 espera_por_actividad.py > espera-por-actividad.json
"""
import json
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
NAMES = {("1", "question"): ["Preguntas de la elicitacion"], ("2", "conflict"): ["Conflictos entre fuentes"],
         ("5", "question"): ["Confirmacion de areas, con cambios al modelo"],
         ("5", "review"): ["Casos de uso, primera revision", "Casos de uso, segunda revision"],
         ("6", "review"): ["Especificaciones, primera revision", "Especificaciones, segunda revision"],
         ("3", "question"): ["Eleccion de la propuesta de servicios", "Responsables de los datos"]}


def union(spans):
    total, end = 0.0, None
    for a, b in sorted(spans):
        if end is None or a > end:
            total, end = total + (b - a).total_seconds(), b
        elif b > end:
            total, end = total + (b - end).total_seconds(), b
    return total


pending, turns, rows = {}, defaultdict(list), []
for x in sorted(json.load(open(HERE / "oe4-datos.json"))["human_decisions"], key=lambda r: r["date"]):
    key = (x["phase"], x["kind"], json.dumps(x["subject_ref"], sort_keys=True))
    when = datetime.fromisoformat(x["date"])
    if x["resolution"] == "PENDING":
        pending[key] = when
    elif key in pending:
        turns[key[:2]].append((pending.pop(key), when, x["decision"]))
for key, items in turns.items():
    rounds, end = [], None
    for a, b, d in sorted(items, key=lambda t: t[:2]):  # una ronda agrupa intervalos que se solapan
        if end is None or a > end:
            rounds.append([])
        rounds[-1].append((a, b, d))
        end = b if len(rounds[-1]) == 1 else max(end, b)
    assert len(rounds) == len(NAMES[key]), key
    for name, r in zip(NAMES[key], rounds):
        rows.append({"actividad": name, "intervenciones": len(r), "espera_s": round(union([t[:2] for t in r]), 3),
                     "via": dict(Counter(d.get("via") for *_, d in r))})
total = sum(r["espera_s"] for r in rows)
reported = json.load(open(HERE / "oe4-recalculado.json"))["generacion"]["espera_humana_ms"] / 1000
assert abs(total - reported) < 0.01 and sum(r["intervenciones"] for r in rows) == 85
print(json.dumps({"actividades": rows, "total_s": round(total, 3), "total_informado_s": reported}, ensure_ascii=False, indent=2))
