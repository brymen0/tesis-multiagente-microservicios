#!/usr/bin/env python3
"""Sensibilidad del agrupamiento de la ejecucion evaluada a los pesos y al numero de grupos (R1-18).

Solo lectura: usa las funciones y la regla de corte de cluster_use_cases.py y no escribe en MongoDB. Cambia los pesos
en pasos de 0,1 con las tres dimensiones presentes (36 repartos, incluido el utilizado), examina los seis repartos que
resultan de trasladar 0,1 de una dimension a otra y, con los pesos utilizados, varia el numero de grupos y el minimo
de casos por servicio que fija el intervalo de cortes (el maximo sigue en diez). Q se calcula sobre oe3-evidencia-grafo.json. Imprime JSON. Desde implementacion/, con el contenedor de Mongo levantado:

  docker run --rm --network tesis-docker_default -v "$PWD/evaluacion/oe3:/datos:ro" \
    --entrypoint python tesis_clustering:latest /datos/sensibilidad_pesos.py > evaluacion/oe3/sensibilidad-pesos.json
"""
import json
import sys
from collections import Counter

sys.path.insert(0, "/app")
import numpy as np
from scipy.cluster.hierarchy import fcluster, linkage
from sklearn.metrics import adjusted_rand_score, silhouette_score
import cluster_use_cases as c

BASE = (7, 2, 1)  # decimas, para no acumular error de coma flotante

runs = {r["strategy"]: r for r in json.load(open("/datos/oe3-datos.json"))["clustering"]}
graph = json.load(open("/datos/oe3-evidencia-grafo.json"))
run = runs["clustering"]
data = c.Store(c.DEFAULT_MONGO_URI, c.DEFAULT_DB).load(run["project_id"])
ids, texts, _ = c.build_uc_texts(data, run["params"]["text"])
model = c.SentenceTransformer(run["model"], revision=run["model_revision"])
emb = np.asarray(model.encode([c.TEXT_PREFIX + t for t in texts], normalize_embeddings=True,
                              show_progress_bar=False), dtype=float)
signals = (emb, c.build_structural_graph(data, ids), c.build_data_objects(data, ids), ids)
n = len(ids)
iu = np.triu_indices(n, 1)


def labels_of(strategy: str) -> list[int]:
    group = {u: i for i, g in enumerate(runs[strategy]["groups"]) for u in g["use_case_ids"]}
    return [group[u] for u in ids]


def modularity(labels, edges) -> float:
    lab, m, degree, inner = dict(zip(ids, labels)), len(edges), Counter(), 0
    for a, b in edges:
        degree[lab[a]] += 1
        degree[lab[b]] += 1
        inner += lab[a] == lab[b]
    return inner / m - sum((d / (2 * m)) ** 2 for d in degree.values())


UML, FULL = graph["uml"], graph["uml"] + graph["flow"]
evaluated, areas = labels_of("clustering"), labels_of("areas")
q_areas = modularity(areas, FULL)


def solve(w: tuple[int, int, int], k: int | None = None, min_size: float | None = None) -> dict:
    max_size = run["k_range"]["max_size"]
    lo, hi = c.plausible_k_range(n, min_size or run["k_range"]["min_size"], max_size, 2)
    dist = c.combined_distance(*signals, tuple(x / 10 for x in w))
    z = linkage(dist[iu], method="ward")
    cuts = []
    for kk in ([k] if k else range(lo, hi + 1)):
        labels = list(fcluster(z, t=kk, criterion="maxclust"))
        cuts.append({"k": kk, "labels": labels, "silhouette": round(float(silhouette_score(dist, labels, metric="precomputed")), 4)})
    chosen = k or c.best_k_in_range(cuts, lo, hi, lo, max_size)
    cut = next(x for x in cuts if x["k"] == chosen)
    labels = cut["labels"]
    q = modularity(labels, FULL)
    mixed = [len({a for a, l in zip(areas, labels) if l == g}) for g in set(labels)]
    return {"pesos": [x / 10 for x in w], "k": len(set(labels)), "tamanos": sorted(Counter(labels).values(), reverse=True),
            "rango_k": None if k else [lo, hi], "silueta": cut["silhouette"],
            "ari_con_el_evaluado": round(float(adjusted_rand_score(evaluated, labels)), 4),
            "q_modelo": round(modularity(labels, UML), 4), "q_completa": round(q, 4),
            "supera_a_areas_en_q_completa": bool(q > q_areas), "max_areas_en_un_grupo": max(mixed)}


grid = [solve((a, b, 10 - a - b)) for a in range(1, 9) for b in range(1, 10 - a)]
others = [r for r in grid if r["pesos"] != [x / 10 for x in BASE]]
near = []
for i in range(3):
    for j in range(3):
        if i != j:
            w = list(BASE)
            w[i] += 1
            w[j] -= 1
            near.append(solve(tuple(w)))
by_data = {}
for r in others:
    row = by_data.setdefault(str(r["pesos"][2]), {"alternativas": 0, "superan_a_areas_en_q_completa": 0})
    row["alternativas"] += 1
    row["superan_a_areas_en_q_completa"] += r["supera_a_areas_en_q_completa"]
print(json.dumps({
    "project_id": run["project_id"], "casos": n,
    "areas": {"q_modelo": round(modularity(areas, UML), 4), "q_completa": round(q_areas, 4)},
    "utilizado": solve(BASE), "vecinos": near,
    "resumen_tres_dimensiones": {
        "alternativas": len(others), "superan_a_areas_en_q_completa": sum(r["supera_a_areas_en_q_completa"] for r in others),
        "con_grupo_de_tres_o_mas_areas": sum(r["max_areas_en_un_grupo"] >= 3 for r in others),
        "con_el_maximo_de_grupos_del_rango": sum(r["k"] == r["rango_k"][1] for r in others),
        "por_peso_de_los_datos": by_data,
        "mayor_q_completa": max(others, key=lambda r: r["q_completa"])},
    "numero_de_grupos": [solve(BASE, k) for k in range(3, 11)],
    "minimo_de_casos_por_servicio": [{"minimo": m, **solve(BASE, min_size=m)} for m in range(2, 7)],
    "alternativas": others,
}, ensure_ascii=False, indent=2))
