"""Sorteo de la muestra de V1 (OE1): requisitos que calificarán las personas.

Diseño (PLAN-VALIDACIONES-HUMANAS.md §1, BIT-249):
- Población: requisitos vigentes de la corrida definitiva (funcionales y no descartados): N = 47.
- Muestra: n = 23 (Cochran, 95 %, p = 0,5, ±15 %, corrección por población finita).
- Aleatorio estratificado por área funcional con asignación proporcional (redondeo por mayor residuo).
  Área de un requisito = la de su caso de uso; si está en varios, la del primero por id.
- Semilla fija: cada ejecución devuelve exactamente la misma muestra.

Uso:
  uv run --with pymongo python evaluacion/validacion-oe1/muestrear_v1.py            # lee Mongo y guarda la población
  uv run python evaluacion/validacion-oe1/muestrear_v1.py --poblacion poblacion-v1.json   # sin Mongo
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random

PROJECT = "963b1c1e-ae8d-437b-beb9-60c96f136f02"
SEMILLA = 29148  # fijada antes del sorteo; no se cambia para «mejorar» la muestra
N_MUESTRA = 23
AQUI = os.path.dirname(os.path.abspath(__file__))


def cargar_de_mongo(uri: str, project: str) -> list[dict]:
    import pymongo

    db = pymongo.MongoClient(uri, serverSelectionTimeoutMS=5000).tesis
    cons = db.consolidations.find_one({"project_id": project})
    vigentes = [
        r for r in cons["requisitos"]
        if r["clasificacion"] == "funcional" and r["estado_consolidacion"] != "descartado"
    ]
    modelo = db.use_case_model.find({"project_id": project}).sort("_id", -1).limit(1)[0]
    casos = sorted(modelo["use_cases"], key=lambda u: u["id_uc"])
    poblacion = []
    for r in vigentes:
        uc = next((u for u in casos if r["id"] in (u.get("req_ids") or [])), None)
        poblacion.append({
            "id": r["id"],
            "texto": r["texto"],
            "area": uc["area"] if uc else "(sin caso de uso)",
            "caso_de_uso": uc["id_uc"] if uc else None,
        })
    return sorted(poblacion, key=lambda p: p["id"])


def asignacion_proporcional(tamanos: dict[str, int], n: int) -> dict[str, int]:
    """Cuota proporcional por estrato con redondeo por mayor residuo (Hamilton)."""
    total = sum(tamanos.values())
    cuota = {a: n * k / total for a, k in tamanos.items()}
    asig = {a: math.floor(q) for a, q in cuota.items()}
    resto = n - sum(asig.values())
    # Empates de residuo: se desempata por nombre de área para que sea determinista.
    for a in sorted(cuota, key=lambda a: (-(cuota[a] - asig[a]), a))[:resto]:
        asig[a] += 1
    return asig


def sortear(poblacion: list[dict], n: int, semilla: int) -> tuple[dict, list[dict]]:
    estratos: dict[str, list[dict]] = {}
    for p in poblacion:
        estratos.setdefault(p["area"], []).append(p)
    asig = asignacion_proporcional({a: len(v) for a, v in estratos.items()}, n)
    rng = random.Random(semilla)
    muestra = []
    for area in sorted(estratos):  # orden fijo de estratos y de ids: el resultado no depende del orden de lectura
        candidatos = sorted(estratos[area], key=lambda p: p["id"])
        muestra += rng.sample(candidatos, asig[area])
    return asig, sorted(muestra, key=lambda p: p["id"])


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--project", default=PROJECT)
    ap.add_argument("--mongo", default=os.environ.get("MONGO_URI", "mongodb://admin:admin@localhost:27017/?authSource=admin"))
    ap.add_argument("--poblacion", help="JSON de población ya exportado (no consulta Mongo)")
    ap.add_argument("--semilla", type=int, default=SEMILLA)
    ap.add_argument("--n", type=int, default=N_MUESTRA)
    a = ap.parse_args()

    if a.poblacion:
        with open(a.poblacion, encoding="utf-8") as f:
            poblacion = json.load(f)["requisitos"]
    else:
        poblacion = cargar_de_mongo(a.mongo, a.project)
        with open(os.path.join(AQUI, "poblacion-v1.json"), "w", encoding="utf-8") as f:
            json.dump({"project_id": a.project, "requisitos": poblacion}, f, ensure_ascii=False, indent=2)

    asig, muestra = sortear(poblacion, a.n, a.semilla)
    tamanos = {}
    for p in poblacion:
        tamanos[p["area"]] = tamanos.get(p["area"], 0) + 1

    print(f"Proyecto {a.project} · población N = {len(poblacion)} · muestra n = {a.n} · semilla {a.semilla}\n")
    print(f"{'Área':<20}{'Población':>10}{'Muestra':>9}")
    for area in sorted(tamanos, key=lambda x: (-tamanos[x], x)):
        print(f"{area:<20}{tamanos[area]:>10}{asig[area]:>9}")
    print(f"{'Total':<20}{len(poblacion):>10}{sum(asig.values()):>9}\n")
    for i, p in enumerate(muestra, 1):
        print(f"{i:>2}. {p['id']} [{p['area']}] {p['texto']}")

    with open(os.path.join(AQUI, "muestra-v1.json"), "w", encoding="utf-8") as f:
        json.dump({
            "project_id": a.project, "semilla": a.semilla, "N": len(poblacion), "n": a.n,
            "asignacion": asig, "requisitos": muestra,
        }, f, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
