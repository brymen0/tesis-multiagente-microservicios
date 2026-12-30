#!/usr/bin/env python3
"""Aceptación de los 47 requisitos según el panel y según otras reglas de decisión. Solo lectura.

Uso: python3 aceptacion_panel.py
"""
import json
from pathlib import Path

panel = json.loads((Path(__file__).resolve().parent / "panel-47-requisitos.json").read_text())["individual"]
jueces = list(panel)
reqs = list(panel[jueces[0]])
rasgos = list(panel[jueces[0]][reqs[0]])
n = len(reqs)


def votos(r, c):
    return sum(panel[j][r][c]["score"] for j in jueces)


print("Requisitos que incumplen cada característica por mayoría:")
for c in rasgos:
    print(f"  {c}: {sum(votos(r, c) < 2 for r in reqs)}")

reglas = {
    "Mayoría en las nueve características (principal)": lambda r: all(votos(r, c) >= 2 for c in rasgos),
    "Unanimidad en las nueve características": lambda r: all(votos(r, c) == 3 for c in rasgos),
    "Mayoría en al menos ocho características": lambda r: sum(votos(r, c) >= 2 for c in rasgos) >= 8,
    "Al menos un juez favorable por característica": lambda r: all(votos(r, c) >= 1 for c in rasgos),
}
print("\nRequisitos aceptados según la regla:")
for nombre, regla in reglas.items():
    k = sum(map(regla, reqs))
    print(f"  {nombre}: {k} de {n} ({100 * k / n:.1f} %)")

print("\nRequisitos que cumplen las nueve características según cada juez:")
for j in jueces:
    print(f"  {j.split('/')[-1]}: {sum(all(panel[j][r][c]['score'] for c in rasgos) for r in reqs)}")

print("\nNo aceptados por mayoría:", ", ".join(r for r in reqs if not reglas["Mayoría en las nueve características (principal)"](r)))
