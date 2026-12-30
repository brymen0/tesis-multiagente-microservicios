#!/usr/bin/env python3
"""Q con las dependencias omitidas (R1-22) y dependencias entre servicios (R1-31) en ambas propuestas. Solo lectura.

Las dos omisiones son las de BIT-240, punto 3. Una dependencia entre servicios es un par ordenado (consumidor,
proveedor) con al menos una dependencia de datos entre sus casos.
Uso: python3 omisiones_y_dependencias.py > omisiones-y-dependencias.json
"""
import json
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
data = json.load(open(HERE / "oe3-datos.json"))
graph = json.load(open(HERE / "oe3-evidencia-grafo.json"))
UML, FLOW = graph["uml"], graph["flow"]
OMITTED = [["UC-004", "UC-025"], ["UC-029", "UC-004"]]
assert not any(e in FLOW for e in OMITTED)


def q(label, edges):
    m, degree, inside = len(edges), Counter(), 0
    for a, b in edges:
        degree[label[a]] += 1
        degree[label[b]] += 1
        inside += label[a] == label[b]
    return inside / m - sum((d / (2 * m)) ** 2 for d in degree.values())


def dependencies(label, flow):
    return len({(label[a], label[b]) for a, b in flow if label[a] != label[b]})


out = {"omitidas": OMITTED}
for row in data["clustering"]:
    label = {u: g["group_id"] for g in row["groups"] for u in g["use_case_ids"]}
    n = len(set(label.values()))
    out[row["strategy"]] = {
        "servicios": n, "pares_posibles": n * (n - 1),
        "q_completa": round(q(label, UML + FLOW), 4),
        "q_completa_con_omitidas": round(q(label, UML + FLOW + OMITTED), 4),
        "dependencias_de_datos_entre_servicios": dependencies(label, FLOW),
        "dependencias_con_omitidas": dependencies(label, FLOW + OMITTED)}
a, c = out["areas"], out["clustering"]
assert (round(a["q_completa"], 3), round(c["q_completa"], 3)) == (0.093, 0.048)  # valores publicados
print(json.dumps(out, ensure_ascii=False, indent=2))
