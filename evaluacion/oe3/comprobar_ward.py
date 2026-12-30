#!/usr/bin/env python3
"""Comprueba si la distancia combinada de la ejecucion evaluada es euclidea, como supone Ward (R1-17).

Solo lectura: usa las funciones de cluster_use_cases.py y no escribe en MongoDB. Una matriz D es euclidea si y solo
si -1/2 J D^2 J (doble centrado) no tiene autovalores negativos. Tambien verifica que se reproduce el agrupamiento
guardado en oe3-datos.json. Imprime JSON. Desde implementacion/, con el contenedor de Mongo levantado:

  docker run --rm --network tesis-docker_default -v "$PWD/evaluacion/oe3:/datos:ro" \
    --entrypoint python tesis_clustering:latest /datos/comprobar_ward.py > evaluacion/oe3/comprobacion-ward.json
"""
import json
import sys

sys.path.insert(0, "/app")
import numpy as np
import scipy
from scipy.cluster.hierarchy import fcluster, linkage
from sklearn.metrics import adjusted_rand_score, silhouette_score
import cluster_use_cases as c

TOL = 1e-9


def eigenvalues(squared: np.ndarray) -> np.ndarray:
    n = len(squared)
    j = np.eye(n) - 1.0 / n
    return np.linalg.eigvalsh(-0.5 * j @ squared @ j)


def summary(squared: np.ndarray) -> dict:
    e = eigenvalues(squared)
    # El vector constante siempre da un autovalor 0: se descarta el mas cercano a cero.
    rest = np.delete(e, np.argmin(abs(e)))
    return {"negativos": int((e < -TOL).sum()), "menor_sin_el_cero_trivial": round(float(rest.min()), 5),
            "mayor": round(float(e.max()), 5), "euclidea": bool((e >= -TOL).all())}


run = next(r for r in json.load(open("/datos/oe3-datos.json"))["clustering"] if r["strategy"] == "clustering")
w = run["params"]["weights"]
data = c.Store(c.DEFAULT_MONGO_URI, c.DEFAULT_DB).load(run["project_id"])
ids, texts, _ = c.build_uc_texts(data, run["params"]["text"])
model = c.SentenceTransformer(run["model"], revision=run["model_revision"])
emb = np.asarray(model.encode([c.TEXT_PREFIX + t for t in texts], normalize_embeddings=True,
                              show_progress_bar=False), dtype=float)
signals = (emb, c.build_structural_graph(data, ids), c.build_data_objects(data, ids), ids)
terms = c.distance_terms(*signals)
dist = c.combined_distance(*signals, (w["embedding"], w["structural"], w["data"]))

iu = np.triu_indices(len(ids), 1)
labels = fcluster(linkage(dist[iu], method="ward"), t=run["selected_k"], criterion="maxclust")
stored = {u: i for i, g in enumerate(run["groups"]) for u in g["use_case_ids"]}
print(json.dumps({
    "project_id": run["project_id"], "casos": len(ids), "pares": len(iu[0]), "scipy": scipy.__version__,
    "distancia_combinada": summary(dist ** 2),
    "terminos_normalizados_como_distancias_al_cuadrado": dict(zip(("texto", "relaciones", "datos"), map(summary, terms))),
    "pares_a_distancia_maxima": {"relaciones": int((terms[1][iu] > 1 - TOL).sum()), "datos": int((terms[2][iu] > 1 - TOL).sum())},
    "reproduccion": {"k": run["selected_k"], "ari_con_la_ejecucion": round(float(adjusted_rand_score([stored[i] for i in ids], labels)), 4),
                     "silueta": round(float(silhouette_score(dist, labels, metric="precomputed")), 4),
                     "silueta_guardada": run["metrics"]["silhouette"]},
}, ensure_ascii=False, indent=2))
