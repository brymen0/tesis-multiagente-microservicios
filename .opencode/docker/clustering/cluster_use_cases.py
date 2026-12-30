#!/usr/bin/env python3
"""Clustering de casos de uso para identificar microservicios (Fase 3, 4SRS-MSLA).

Pipeline determinista (sin LLM):
  1. Lee casos de uso, requisitos consolidados (REQ-C), modelo de dominio y objetos consolidados (Fase 2) de MongoDB.
  2. Construye un texto por caso de uso y calcula embeddings (multilingual-e5-small, prefijo "query: ", L2;
     ventana de 512 tokens, D-047). El texto es el nombre y la descripcion del caso (D-048): textos de largo
     parejo que no repiten lo que miden los terminos de estructura y datos. `--text full` usa el texto
     completo anterior (flujos, postcondiciones, actores, REQ-C y entidades), solo para sensibilidad.
  3. Matriz de distancia combinada = embedding + afinidad estructural + solapamiento de datos. Cada termino se
     lleva a [0, 1] (min-max sobre los pares) antes de ponderarlo, para que los pesos nominales sean los efectivos,
     y se toma la raiz del resultado (Ward y la Silhouette trabajan en escala metrica: 1 - coseno es media
     distancia euclidea al cuadrado).
  4. Clustering aglomerativo Ward; k = Silhouette maxima dentro del rango plausible de granularidad, solo entre
     los cortes en que ningun grupo supera `--max-size` (D-048); si ninguno cumple, el de grupo mayor mas chico.
  5. Post-proceso de invariantes 4SRS (object_ids por origin, cobertura, control por grupo).
  6. Persiste la corrida en `clustering_evaluations` y emite el resultado por stdout (JSON).

Dos estrategias para proponer el reparto de casos de uso en grupos (D-007):
  --strategy clustering  (por defecto) agrupa por parecido; k = el que maximiza la Silhouette dentro de un
                         rango plausible de granularidad (de 5 a 10 casos de uso por servicio).
  --strategy areas       agrupa por el area funcional que el modelador asigno a cada caso de uso.
En ambos casos se calculan las mismas metricas sobre el reparto final (Silhouette, Q de Newman,
relaciones que cruzan de grupo, tamanos), de modo que las dos propuestas son comparables.

La asignacion caso de uso -> grupo es la salida; el nombrado (`service_name`) lo hace
el agente `d-component-grouping`.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import unicodedata
from collections import Counter
from datetime import datetime, timezone
from typing import Any

import numpy as np
from scipy.cluster.hierarchy import linkage
from sklearn.metrics import adjusted_rand_score, normalized_mutual_info_score, silhouette_score
from sentence_transformers import SentenceTransformer

try:
    from pymongo import MongoClient
except ImportError:  # pragma: no cover
    MongoClient = None  # type: ignore


# D-047: E5 multilingue (ventana de 512 tokens; distingue los pares con include/extend, AUC 0,92 frente a 0,58 de
# MiniLM) con el prefijo "query: " que pide el modelo para tareas simetricas como el clustering.
DEFAULT_MODEL_ID = os.environ.get(
    "CLUSTERING_MODEL_ID",
    "intfloat/multilingual-e5-small",
)
DEFAULT_MODEL_REVISION = os.environ.get(
    "CLUSTERING_MODEL_REVISION",
    "614241f622f53c4eeff9890bdc4f31cfecc418b3",
)
TEXT_PREFIX = os.environ.get("CLUSTERING_TEXT_PREFIX", "query: ")
DEFAULT_MONGO_URI = os.environ.get(
    "CLUSTERING_MONGO_URI",
    "mongodb://admin:admin@mongodb:27017/?authSource=admin",
)
DEFAULT_DB = os.environ.get("CLUSTERING_MONGO_DB", "tesis")


# --------------------------------------------------------------------------- #
# Utilidades
# --------------------------------------------------------------------------- #

def get_field(doc: dict[str, Any], *keys: str, default: Any = None) -> Any:
    """Devuelve el primer campo presente; tolera variantes es/en del esquema."""
    for key in keys:
        if key in doc and doc[key] is not None:
            return doc[key]
    return default


def as_list(value: Any) -> list[Any]:
    if value is None:
        return []
    if isinstance(value, list):
        return value
    return [value]


def flatten_descriptions(flow_container: Any) -> list[str]:
    """Extrae descripciones de flujos (main/optional/alternative/exception)."""
    texts: list[str] = []
    if not isinstance(flow_container, list):
        return texts
    for flow in flow_container:
        if not isinstance(flow, dict):
            continue
        if flow.get("description"):
            texts.append(str(flow["description"]))
        if flow.get("name"):
            texts.append(str(flow["name"]))
        if flow.get("condition"):
            texts.append(str(flow["condition"]))
        for loop_key in ("steps", "branches"):
            for node in as_list(flow.get(loop_key)):
                if isinstance(node, dict):
                    if node.get("description"):
                        texts.append(str(node["description"]))
                    if node.get("condition"):
                        texts.append(str(node["condition"]))
        # alternative_flows con branches[].steps[]
        for branch in as_list(flow.get("branches")):
            if isinstance(branch, dict):
                if branch.get("condition"):
                    texts.append(str(branch["condition"]))
                for step in as_list(branch.get("steps")):
                    if isinstance(step, dict) and step.get("description"):
                        texts.append(str(step["description"]))
    return texts


def bfs_distances(adj: dict[str, dict[str, float]], source: str) -> dict[str, int]:
    """Distancias en saltos (BFS, grafo no ponderado) desde `source`."""
    dist = {source: 0}
    queue = [source]
    while queue:
        node = queue.pop(0)
        for neighbor in adj.get(node, {}):
            if neighbor not in dist:
                dist[neighbor] = dist[node] + 1
                queue.append(neighbor)
    return dist


def modularity(labels: list[int], adjacency: dict[int, dict[int, float]]) -> float:
    """Modularidad de Newman para un grafo ponderado no dirigido.

    Q = (1/2m) * sum_{i,j} [A_ij - k_i*k_j/(2m)] * delta(c_i, c_j), con la suma sobre TODOS los
    pares (i, j) de la misma comunidad, incluidos los no adyacentes (su termino nulo es negativo).
    """
    n = len(labels)
    if n == 0:
        return 0.0
    degree = [sum(adjacency.get(i, {}).values()) for i in range(n)]
    two_m = sum(degree)
    if two_m == 0:
        return 0.0
    q = 0.0
    for i in range(n):
        for j in range(n):
            if labels[i] == labels[j]:
                q += adjacency.get(i, {}).get(j, 0.0) - (degree[i] * degree[j]) / two_m
    return q / two_m


def largest_gap_k(heights: np.ndarray, n: int, k_min: int, k_max: int) -> int | None:
    """k por mayor salto de altura del dendrograma dentro del rango permitido."""
    best_k, best_gap = None, -1.0
    for i in range(1, len(heights)):
        k = n - i
        if k < k_min or k > k_max:
            continue
        gap = float(heights[i] - heights[i - 1])
        if gap > best_gap + 1e-12:
            best_gap, best_k = gap, k
    return best_k


# --------------------------------------------------------------------------- #
# Repartos (estrategias) y metricas comparables
# --------------------------------------------------------------------------- #

def granularity_k(n: int, target_size: float, k_min: int, k_max: int) -> int:
    """k segun el criterio de granularidad: n casos de uso / casos por servicio (Santos et al.: ~7)."""
    return max(k_min, min(int(round(n / target_size)), k_max))


def plausible_k_range(n: int, min_size: float, max_size: float, k_min: int) -> tuple[int, int]:
    """Rango de k de granularidad plausible: entre max_size y min_size casos de uso por servicio."""
    lo = max(k_min, int(math.ceil(n / max_size)))
    hi = max(lo, int(n // min_size))
    return lo, hi


def max_group_size(labels: list[int]) -> int:
    """Tamano del grupo mas grande de un reparto."""
    return max(Counter(labels).values()) if len(labels) else 0


def best_k_in_range(candidates: list[dict[str, Any]], lo: int, hi: int, fallback: int,
                    max_size: float | None = None) -> int:
    """k que maximiza la Silhouette dentro de [lo, hi]; ante empate, el menor k. Sin candidatos, `fallback`.

    Con `max_size` (D-048), solo compiten los cortes en que ningun grupo supera ese tamano; si ninguno cumple, se
    elige el de grupo mayor mas chico (desempate: Silhouette mayor y luego k menor). Los candidatos deben traer
    `labels`.
    """
    inside = [c for c in candidates if lo <= c["k"] <= hi]
    if not inside:
        return fallback
    if max_size is not None:
        ok = [c for c in inside if max_group_size(c["labels"]) <= max_size]
        if not ok:
            return min(inside, key=lambda c: (max_group_size(c["labels"]), -c["silhouette"], c["k"]))["k"]
        inside = ok
    return max(inside, key=lambda c: (c["silhouette"], -c["k"]))["k"]


_CONNECTORS = {"y", "e", "o", "u", "de", "del", "la", "las", "el", "los", "para", "en", "con", "por", "a"}


def service_name_from_area(area: str, taken: set[str]) -> str:
    """Nombre de servicio mecanico a partir del area: PascalCase, sin tildes ni conectores, terminado en Service."""
    text = "".join(ch for ch in unicodedata.normalize("NFD", area) if unicodedata.category(ch) != "Mn")
    words = [w for w in re.split(r"[^A-Za-z0-9]+", text) if w]
    words = [w for w in words if w.lower() not in _CONNECTORS] or words
    base = "".join(w[:1].upper() + w[1:] for w in words) or "Grupo"
    name, i = f"{base}Service", 2
    while name in taken:
        name, i = f"{base}{i}Service", i + 1
    taken.add(name)
    return name


def areas_by_uc(ucm: dict[str, Any]) -> dict[str, str]:
    """id_uc -> area, tomada del modelo de casos de uso (solo los casos con area)."""
    out: dict[str, str] = {}
    for uc in ucm.get("use_cases", []):
        if isinstance(uc, dict) and uc.get("id_uc") and str(uc.get("area") or "").strip():
            out[uc["id_uc"]] = str(uc["area"]).strip()
    return out


def labels_from_areas(ids: list[str], areas: dict[str, str]) -> tuple[list[int], list[str]]:
    """Etiqueta numerica por caso de uso segun su area; areas ordenadas por nombre (numeracion estable)."""
    display: dict[str, str] = {}
    for uc in ids:
        display.setdefault(areas[uc].casefold(), areas[uc])
    names = [display[key] for key in sorted(display)]
    index = {name.casefold(): i for i, name in enumerate(names)}
    return [index[areas[uc].casefold()] for uc in ids], names


def group_id_map(labels: list[int]) -> dict[int, str]:
    """etiqueta -> group_id (GRP-001...) por orden de etiqueta, igual que el post-proceso 4SRS."""
    return {lbl: f"GRP-{i:03d}" for i, lbl in enumerate(sorted(set(labels)), start=1)}


def apply_moves(ids: list[str], labels: list[int], moves: dict[str, str]) -> list[int]:
    """Mueve casos de uso a otro grupo existente. `moves`: {id_uc: group_id} segun la numeracion del reparto."""
    label_by_gid = {gid: lbl for lbl, gid in group_id_map(labels).items()}
    index = {uc: i for i, uc in enumerate(ids)}
    out = list(labels)
    for uc, gid in moves.items():
        if uc not in index:
            raise ValueError(f"movimiento: caso de uso desconocido '{uc}'")
        if gid not in label_by_gid:
            raise ValueError(f"movimiento: grupo inexistente '{gid}' (existen: {', '.join(sorted(label_by_gid))})")
        out[index[uc]] = label_by_gid[gid]
    return out


def cross_relations(labels: list[int], adjacency: dict[int, dict[int, float]]) -> int:
    """Relaciones include/extend (aristas no dirigidas) cuyos extremos caen en grupos distintos."""
    return sum(
        1
        for i, neigh in adjacency.items()
        for j in neigh
        if i < j and labels[i] != labels[j]
    )


def partition_metrics(
    dist: np.ndarray, labels: list[int], adjacency: dict[int, dict[int, float]]
) -> dict[str, Any]:
    """Metricas comparables de cualquier reparto: mismas funciones para todas las estrategias."""
    n, k = len(labels), len(set(labels))
    silhouette = None
    if 2 <= k <= n - 1:
        silhouette = round(float(silhouette_score(dist, labels, metric="precomputed")), 4)
    return {
        "silhouette": silhouette,
        "modularity": round(modularity(labels, adjacency), 4),
        "cross_relations": cross_relations(labels, adjacency),
        "n_groups": k,
        "sizes": sorted(Counter(labels).values(), reverse=True),
    }


def agreement_with_areas(ids: list[str], labels: list[int], areas: dict[str, str]) -> dict[str, float] | None:
    """Acuerdo entre un reparto y el reparto por areas (indice de Rand ajustado e informacion mutua normalizada)."""
    if not areas or any(uc not in areas for uc in ids):
        return None
    area_labels, _ = labels_from_areas(ids, areas)
    return {
        "ari": round(float(adjusted_rand_score(area_labels, labels)), 4),
        "nmi": round(float(normalized_mutual_info_score(area_labels, labels)), 4),
    }


# --------------------------------------------------------------------------- #
# Lectura de MongoDB
# --------------------------------------------------------------------------- #

class Store:
    def __init__(self, uri: str, db_name: str):
        if MongoClient is None:
            raise RuntimeError("pymongo no esta instalado.")
        self.client = MongoClient(uri, serverSelectionTimeoutMS=10000)
        self.db = self.client[db_name]
        self.client.admin.command("ping")

    def load(self, project_id: str) -> dict[str, Any]:
        db = self.db
        specs = list(db.use_case_specification.find({"project_id": project_id}))
        ucm = db.use_case_model.find_one({"project_id": project_id}) or {}
        consol = db.consolidations.find_one({"project_id": project_id}) or {}
        reqs = [r for r in as_list(consol.get("requisitos")) if isinstance(r, dict)]
        domain = db.domain_model.find_one({"project_id": project_id}) or {}
        phase2 = db.components_derivation.find_one(
            {"project_id": project_id, "module": "architecture", "phase": 2}
        )
        if phase2 is None:
            phase2 = db.components_derivation.find_one(
                {"project_id": project_id, "phase2_global_consolidation": {"$exists": True}}
            ) or {}
        return {"specs": specs, "ucm": ucm, "reqs": reqs, "domain": domain, "phase2": phase2}


# --------------------------------------------------------------------------- #
# Construccion de senales
# --------------------------------------------------------------------------- #

TEXT_MODES = ("nd", "full")


def build_uc_texts(dataset: dict[str, Any], mode: str = "nd") -> tuple[list[str], list[str], dict[str, str]]:
    """Devuelve (ids_uc, textos, id_uc -> origen_primario).

    `mode="nd"` (D-048): nombre y descripcion del caso. Evita que los casos con muchos REQ-C y pasos produzcan
    textos largos que se parecen a todos (en la corrida de prueba, 64 a 945 palabras y un grupo de 20 de 25 casos).
    `mode="full"`: texto completo anterior (nombre, descripcion, flujos, postcondiciones, actores, REQ-C y
    entidades), para el analisis de sensibilidad.
    """
    if mode not in TEXT_MODES:
        raise ValueError(f"mode de texto desconocido: {mode}")
    ucm = dataset["ucm"]
    specs = dataset["specs"]
    reqs_by_id = {r.get("id"): r.get("texto", "") for r in dataset["reqs"]}

    actors_by_id = {
        a.get("id_actor"): a.get("nombre", "")
        for a in ucm.get("actors", [])
        if isinstance(a, dict)
    }
    uc_names = {
        uc.get("id_uc"): uc.get("nombre", "")
        for uc in ucm.get("use_cases", [])
        if isinstance(uc, dict)
    }
    uc_descriptions = {
        uc.get("id_uc"): uc.get("descripcion", "")
        for uc in ucm.get("use_cases", [])
        if isinstance(uc, dict)
    }

    # Entidades de dominio por requisito (REQ-C).
    entities_by_req: dict[str, list[str]] = {}
    for clase in dataset["domain"].get("clases", []):
        if not isinstance(clase, dict):
            continue
        name = clase.get("nombre", "")
        for req in as_list(clase.get("requisitos_origen")):
            entities_by_req.setdefault(req, []).append(name)

    specs_by_uc = {s.get("id_uc"): s for s in specs if s.get("id_uc")}
    all_uc_ids = sorted(set(uc_names) | set(specs_by_uc))

    ids: list[str] = []
    texts: list[str] = []
    origin: dict[str, str] = {}
    for id_uc in all_uc_ids:
        spec = specs_by_uc.get(id_uc, {})
        parts: list[str] = []
        parts.append(str(spec.get("name") or uc_names.get(id_uc, "")))
        parts.append(str(uc_descriptions.get(id_uc, "")))
        if mode == "nd":
            text = " ".join(p for p in parts if p and p.strip())
            ids.append(id_uc)
            texts.append(text.strip() or str(id_uc))
            origin[id_uc] = id_uc
            continue
        parts.extend(flatten_descriptions(spec.get("main_flow")))
        parts.extend(flatten_descriptions(spec.get("optional_flows")))
        parts.extend(flatten_descriptions(spec.get("alternative_flows")))
        parts.extend(flatten_descriptions(spec.get("exception_flows")))
        post = spec.get("postconditions") or {}
        if isinstance(post, dict):
            parts.extend(str(x) for x in as_list(post.get("success")))
        for id_actor in as_list(spec.get("actors")):
            if actors_by_id.get(id_actor):
                parts.append(actors_by_id[id_actor])
        req_ids = as_list(spec.get("req_ids")) or as_list(
            next((uc.get("req_ids", []) for uc in ucm.get("use_cases", [])
                  if isinstance(uc, dict) and uc.get("id_uc") == id_uc), [])
        )
        for rid in req_ids:
            if reqs_by_id.get(rid):
                parts.append(reqs_by_id[rid])
            parts.extend(entities_by_req.get(rid, []))
        text = " ".join(p for p in parts if p and p.strip())
        ids.append(id_uc)
        texts.append(text.strip() or str(id_uc))
        origin[id_uc] = id_uc
    return ids, texts, origin


def build_structural_graph(dataset: dict[str, Any], ids: list[str]) -> dict[str, dict[str, float]]:
    """Grafo no dirigido de relaciones include/extend entre casos de uso."""
    index = {uc: i for i, uc in enumerate(ids)}
    adj: dict[int, dict[int, float]] = {i: {} for i in range(len(ids))}

    def add_edge(a: str, b: str) -> None:
        if a in index and b in index and a != b:
            i, j = index[a], index[b]
            adj[i][j] = 1.0
            adj[j][i] = 1.0

    for rel in dataset["ucm"].get("relationships", []):
        if not isinstance(rel, dict):
            continue
        if str(rel.get("type", "")).upper() in ("INCLUDE", "EXTEND"):
            add_edge(rel.get("source_id", ""), rel.get("target_id", ""))

    for spec in dataset["specs"]:
        id_uc = spec.get("id_uc")
        for rel in as_list(spec.get("relationships")):
            if isinstance(rel, dict):
                add_edge(id_uc, rel.get("related_uc_id", ""))
    return adj


def build_data_objects(dataset: dict[str, Any], ids: list[str]) -> dict[str, set[str]]:
    """object_id de tipo Dato -> conjunto de casos de uso que lo originan."""
    data_by_uc: dict[str, set[str]] = {uc: set() for uc in ids}
    for obj in dataset["phase2"].get("phase2_global_consolidation", []):
        if not isinstance(obj, dict):
            continue
        tipo = str(get_field(obj, "tipo", "type", default="")).lower()
        if tipo != "dato":
            continue
        object_id = get_field(obj, "object_id", "id")
        for uc in as_list(get_field(obj, "origen", "origin", default=[])):
            if uc in data_by_uc:
                data_by_uc[uc].add(str(object_id))
    return data_by_uc


def minmax_offdiag(m: np.ndarray) -> np.ndarray:
    """Lleva una matriz simetrica a [0, 1] con el minimo y el maximo de los pares (diagonal en 0)."""
    n = m.shape[0]
    if n < 2:
        return np.zeros_like(m)
    vals = m[np.triu_indices(n, 1)]
    lo, hi = float(vals.min()), float(vals.max())
    out = (m - lo) / (hi - lo) if hi > lo else np.zeros_like(m)
    np.fill_diagonal(out, 0.0)
    return out


def distance_terms(
    embeddings: np.ndarray,
    adj: dict[int, dict[int, float]],
    data_by_uc: dict[str, set[str]],
    ids: list[str],
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Los tres terminos de distancia, cada uno normalizado a [0, 1]: texto, estructura y datos."""
    n = len(ids)
    cos_sim = embeddings @ embeddings.T

    # Afinidad estructural normalizada por distancia de salto.
    struct_aff = np.zeros((n, n))
    for i in range(n):
        dist = bfs_distances(adj, i)
        for j in range(n):
            if i != j:
                struct_aff[i, j] = 1.0 / (1.0 + dist[j]) if j in dist else 0.0

    # Similitud por objetos de datos compartidos (Jaccard).
    data_sim = np.zeros((n, n))
    for i in range(n):
        for j in range(n):
            if i == j:
                continue
            a, b = data_by_uc.get(ids[i], set()), data_by_uc.get(ids[j], set())
            union = a | b
            data_sim[i, j] = len(a & b) / len(union) if union else 0.0

    terms = []
    for m in (1.0 - cos_sim, 1.0 - struct_aff, 1.0 - data_sim):
        m = (m + m.T) / 2.0
        np.fill_diagonal(m, 0.0)
        terms.append(minmax_offdiag(np.clip(m, 0.0, None)))
    return terms[0], terms[1], terms[2]


def effective_weights(terms: tuple[np.ndarray, np.ndarray, np.ndarray], weights: tuple[float, float, float]) -> list[float]:
    """Peso efectivo de cada termino: su parte de la variacion total (desviacion tipica del termino ponderado)."""
    n = terms[0].shape[0]
    if n < 3:
        return [round(w, 2) for w in weights]
    iu = np.triu_indices(n, 1)
    sd = [float(np.std(w * t[iu])) for w, t in zip(weights, terms)]
    total = sum(sd)
    return [round(x / total, 2) if total else 0.0 for x in sd]


def combined_distance(
    embeddings: np.ndarray,
    adj: dict[int, dict[int, float]],
    data_by_uc: dict[str, set[str]],
    ids: list[str],
    weights: tuple[float, float, float],
) -> np.ndarray:
    """Distancia metrica: raiz de la suma ponderada de los tres terminos normalizados."""
    w_emb, w_struct, w_data = weights
    t_emb, t_struct, t_data = distance_terms(embeddings, adj, data_by_uc, ids)
    dist = w_emb * t_emb + w_struct * t_struct + w_data * t_data
    np.fill_diagonal(dist, 0.0)
    dist = (dist + dist.T) / 2.0
    return np.sqrt(np.clip(dist, 0.0, None))


# --------------------------------------------------------------------------- #
# Clustering y post-proceso
# --------------------------------------------------------------------------- #

def cluster(ids: list[str], dist: np.ndarray, k_min: int, k_max: int) -> dict[str, Any]:
    n = len(ids)

    # Con menos de 3 casos de uso no hay fusion significativa ni Silhouette valida.
    if n < 3:
        return {"groups": {uc: i for i, uc in enumerate(ids)}, "proposed_k": max(n, 1),
                "candidates": [], "z": None}

    k_max = max(k_min, min(k_max, n - 1))

    condensed = dist[np.triu_indices(n, 1)]
    z = linkage(condensed, method="ward")
    heights = z[:, 2]

    candidates = []
    for k in range(k_min, k_max + 1):
        from scipy.cluster.hierarchy import fcluster
        labels = fcluster(z, t=k, criterion="maxclust") - 1
        labels = list(labels)
        if len(set(labels)) < 2:
            continue
        sil = float(silhouette_score(dist, labels, metric="precomputed"))
        candidates.append({"k": k, "labels": labels, "silhouette": round(sil, 4)})

    proposed = largest_gap_k(heights, n, k_min, k_max)
    if proposed is None:
        proposed = max(candidates, key=lambda c: c["silhouette"])["k"] if candidates else k_min

    return {"z": z, "candidates": candidates, "proposed_k": proposed}


def postprocess_4srs(
    ids: list[str],
    labels: list[int],
    dataset: dict[str, Any],
    notes: list[str],
    group_areas: dict[int, str] | None = None,
    areas: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Aplica invariantes 4SRS y deriva object_ids/use_case_ids por grupo.

    `group_areas` (etiqueta -> area) solo se da en la estrategia por areas; `areas` (id_uc -> area), cuando el
    modelo las tiene, sirve para el desglose de areas de cada grupo.
    """
    # Mapa objeto -> lista de UCs que lo originan.
    obj_origins: dict[str, list[str]] = {}
    obj_type: dict[str, str] = {}
    for obj in dataset["phase2"].get("phase2_global_consolidation", []):
        if not isinstance(obj, dict):
            continue
        oid = get_field(obj, "object_id", "id")
        obj_origins[str(oid)] = [uc for uc in as_list(get_field(obj, "origen", "origin", default=[]))]
        obj_type[str(oid)] = str(get_field(obj, "tipo", "type", default="")).lower()

    uc_to_group = {uc: int(lbl) for uc, lbl in zip(ids, labels)}
    groups: dict[int, dict[str, Any]] = {}
    for uc, lbl in zip(ids, labels):
        groups.setdefault(int(lbl), {"use_case_ids": [], "object_ids": set()})
        groups[int(lbl)]["use_case_ids"].append(uc)

    # Asignacion de objetos: al grupo con mas origins; desempate determinista.
    for oid, origins in sorted(obj_origins.items()):
        votes: dict[int, int] = {}
        for uc in origins:
            if uc in uc_to_group:
                g = uc_to_group[uc]
                votes[g] = votes.get(g, 0) + 1
        if not votes:
            continue
        best = max(votes.items(), key=lambda kv: (kv[1], -kv[0]))[0]
        groups[best]["object_ids"].add(oid)
    # Control: cada grupo debe tener al menos un control.
    for g, info in groups.items():
        has_control = any(
            obj_type.get(oid) == "control" for oid in info["object_ids"]
        )
        if not has_control:
            notes.append(f"GRP (label {g}) sin objeto control; revisar cohesion.")

    result_groups = []
    uc_to_group_id: dict[str, str] = {}
    for idx, (g, info) in enumerate(sorted(groups.items()), start=1):
        group_id = f"GRP-{idx:03d}"
        for uc in info["use_case_ids"]:
            uc_to_group_id[uc] = group_id
        breakdown = None
        if areas:
            counts = Counter(areas[u] for u in info["use_case_ids"] if u in areas)
            breakdown = dict(sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])))
        result_groups.append({
            "group_id": group_id,
            "area": (group_areas or {}).get(g),
            "use_case_ids": sorted(info["use_case_ids"]),
            "object_ids": sorted(info["object_ids"]),
            "areas_breakdown": breakdown,
        })

    # Verificacion de cobertura total.
    covered = {uc for grp in result_groups for uc in grp["use_case_ids"]}
    if covered != set(ids):
        notes.append("Cobertura incompleta de casos de uso.")
    return {"groups": result_groups, "uc_to_group": uc_to_group_id}


# --------------------------------------------------------------------------- #
# Persistencia y salida
# --------------------------------------------------------------------------- #

def persist(store: Store, project_id: str, payload: dict[str, Any], dry_run: bool) -> int:
    coll = store.db.clustering_evaluations
    run = coll.count_documents({"project_id": project_id}) + 1
    doc = {
        "id": f"CLUST-{project_id}-{run}",
        "project_id": project_id,
        "module": "architecture",
        "phase": "3",
        "run": run,
        "strategy": payload["strategy"],
        "area_source": payload["area_source"],
        "model": payload["model"],
        "model_revision": payload["model_revision"],
        "seed": payload["seed"],
        "params": payload["params"],
        "proposed_k": payload["proposed_k"],
        "gap_k": payload["gap_k"],
        "granularity_k": payload["granularity_k"],
        "k_range": payload["k_range"],
        "target_size": payload["target_size"],
        "selected_k": payload["selected_k"],
        "candidates": payload["candidates"],
        "metrics": payload["metrics"],
        "alternatives": payload["alternatives"],
        "groups": payload["groups"],
        "moves": payload["moves"],
        "human_decision_ref": payload.get("human_decision_ref"),
        "notes": payload["notes"],
        "date": datetime.now(timezone.utc),
    }
    if dry_run:
        print(json.dumps({"dry_run": True, "would_persist": doc["id"]}, ensure_ascii=False),
              file=sys.stderr)
        return run
    coll.update_one(
        {"project_id": project_id, "run": run}, {"$set": doc}, upsert=True
    )
    return run


def load_areas(dataset: dict[str, Any], areas_file: str | None) -> tuple[dict[str, str], str | None]:
    """Areas por caso de uso: del archivo (--areas-file) o del modelo de casos de uso."""
    if areas_file:
        with open(areas_file, encoding="utf-8") as fh:
            raw = json.load(fh)
        return {str(k): str(v).strip() for k, v in raw.items() if str(v).strip()}, "file"
    areas = areas_by_uc(dataset["ucm"])
    return areas, ("model" if areas else None)


def main() -> int:
    parser = argparse.ArgumentParser(description="Reparto de casos de uso en grupos (Fase 3).")
    parser.add_argument("--project-id", required=True)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--strategy", choices=["clustering", "areas"], default="clustering",
                        help="clustering: por parecido; areas: por el area funcional del modelo de casos de uso.")
    parser.add_argument("--weights", default="0.7,0.2,0.1",
                        help="w_embedding,w_structural,w_data")
    parser.add_argument("--min-size", type=float, default=5.0,
                        help="Casos de uso minimos por servicio del rango plausible de k.")
    parser.add_argument("--max-size", type=float, default=10.0,
                        help="Casos de uso maximos por servicio: acota el rango de k y, ademas, ningun grupo del "
                             "corte propuesto puede superarlo (D-048).")
    parser.add_argument("--text", choices=list(TEXT_MODES), default="nd",
                        help="Texto de embeddings: nd = nombre y descripcion (D-048); full = texto completo "
                             "anterior, solo para sensibilidad.")
    parser.add_argument("--target-size", type=float, default=7.0,
                        help="Casos de uso por servicio de referencia (Santos et al.: ~7); solo informativo (granularity_k).")
    parser.add_argument("--k-max", type=int, default=0)
    parser.add_argument("--k", type=int, default=0, help="Fuerza selected_k (reinyeccion humana).")
    parser.add_argument("--areas-file", default=None,
                        help="JSON {id_uc: area} que sustituye a las areas del modelo (pruebas o reparto manual).")
    parser.add_argument("--moves", default=None,
                        help='JSON {"UC-012": "GRP-004"}: mueve casos de uso a otro grupo del reparto.')
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--human-decision-ref", default=None)
    parser.add_argument("--mongo-uri", default=DEFAULT_MONGO_URI)
    parser.add_argument("--db", default=DEFAULT_DB)
    args = parser.parse_args()

    weights = tuple(float(x) for x in args.weights.split(","))
    if len(weights) != 3:
        parser.error("--weights debe tener 3 valores: w_embedding,w_structural,w_data")
    try:
        moves = json.loads(args.moves) if args.moves else {}
    except json.JSONDecodeError as exc:
        parser.error(f"--moves no es JSON valido: {exc}")

    store = Store(args.mongo_uri, args.db)
    dataset = store.load(args.project_id)
    ids, texts, _ = build_uc_texts(dataset, args.text)
    if not ids:
        print(json.dumps({"error": "Sin casos de uso para el project_id dado."}), file=sys.stderr)
        return 2

    areas, area_source = load_areas(dataset, args.areas_file)
    if args.strategy == "areas":
        missing = [uc for uc in ids if uc not in areas]
        if missing:
            print(json.dumps({"error": "La estrategia por areas exige un area en cada caso de uso.",
                              "use_case_ids_sin_area": missing}, ensure_ascii=False), file=sys.stderr)
            return 2

    np.random.seed(args.seed)
    model = SentenceTransformer(DEFAULT_MODEL_ID, revision=DEFAULT_MODEL_REVISION)
    prefixed = [TEXT_PREFIX + t for t in texts]
    embeddings = model.encode(prefixed, normalize_embeddings=True, show_progress_bar=False)
    embeddings = np.asarray(embeddings, dtype=float)
    truncated = [uc for uc, t in zip(ids, prefixed) if len(model.tokenizer(t)["input_ids"]) > model.max_seq_length]

    adj = build_structural_graph(dataset, ids)
    data_by_uc = build_data_objects(dataset, ids)
    dist = combined_distance(embeddings, adj, data_by_uc, ids, weights)
    eff = effective_weights(distance_terms(embeddings, adj, data_by_uc, ids), weights)

    n = len(ids)
    k_min = 2
    k_lo, k_hi = plausible_k_range(n, args.min_size, args.max_size, k_min)
    default_kmax = max(10, k_hi)
    k_max = args.k_max if args.k_max else default_kmax
    k_max = max(k_min, min(k_max, n - 1))
    k_hi = min(k_hi, k_max)
    k_lo = min(k_lo, k_hi)

    notes: list[str] = []
    notes.append(f"Pesos efectivos (texto/estructura/datos) tras normalizar: {eff[0]}/{eff[1]}/{eff[2]}.")
    lens = [len(t.split()) for t in texts]
    notes.append(f"Texto de embeddings '{args.text}': {min(lens)} a {max(lens)} palabras por caso.")
    if args.text == "nd":
        sin_desc = [uc for uc in ids
                    if not next((u.get("descripcion") for u in dataset["ucm"].get("use_cases", [])
                                 if isinstance(u, dict) and u.get("id_uc") == uc), None)]
        if sin_desc:
            notes.append(f"{len(sin_desc)} casos sin descripcion; su texto es solo el nombre: {', '.join(sin_desc[:10])}.")
    if truncated:
        notes.append(f"{len(truncated)} textos superan {model.max_seq_length} tokens y se truncan: {', '.join(truncated[:10])}.")
    candidates: list[dict[str, Any]] = []
    group_areas: dict[int, str] | None = None
    gap_k: int | None = None
    gran_k: int | None = None
    k_range: dict[str, Any] | None = None

    if args.strategy == "areas":
        labels, area_names = labels_from_areas(ids, areas)
        group_areas = dict(enumerate(area_names))
        proposed_k = selected_k = len(area_names)
        alternatives: list[dict[str, Any]] = []
    else:
        res = cluster(ids, dist, k_min, k_max)
        labels_by_k = {c["k"]: c["labels"] for c in res["candidates"]}
        if res["z"] is None:
            # n < 3: un grupo por caso de uso (no hay fusiones significativas).
            labels = [i for i in range(n)]
            proposed_k = n
            selected_k = args.k or proposed_k
            notes.append("Pocos casos de uso: particion trivial, revisar manualmente.")
        else:
            gap_k = res["proposed_k"]
            gran_k = granularity_k(n, args.target_size, k_min, k_max)
            proposed_k = best_k_in_range(res["candidates"], k_lo, k_hi, gran_k, max_size=args.max_size)
            k_range = {"min_size": args.min_size, "max_size": args.max_size, "lo": k_lo, "hi": k_hi,
                       "max_group_rule": True}
            inside = [c for c in res["candidates"] if k_lo <= c["k"] <= k_hi]
            if inside:
                sil_k = best_k_in_range(res["candidates"], k_lo, k_hi, gran_k)
                big = {c["k"]: max_group_size(c["labels"]) for c in inside}
                if all(v > args.max_size for v in big.values()):
                    notes.append(f"Ningun corte del rango k={k_lo}-{k_hi} deja todos los grupos con {args.max_size:g} "
                                 f"casos o menos; se propone k={proposed_k}, el de grupo mayor mas chico "
                                 f"({big[proposed_k]} casos). Revisar en la compuerta.")
                elif sil_k != proposed_k:
                    notes.append(f"La Silhouette maxima del rango (k={sil_k}) deja un grupo de {big[sil_k]} casos "
                                 f"(mas de {args.max_size:g}); se propone k={proposed_k} (grupo mayor: "
                                 f"{big[proposed_k]}).")
            selected_k = args.k or proposed_k
            if selected_k in labels_by_k:
                labels = labels_by_k[selected_k]
            else:
                from scipy.cluster.hierarchy import fcluster
                labels = list(fcluster(res["z"], t=selected_k, criterion="maxclust") - 1)
        # Modularidad del grafo estructural por particion candidata.
        for c in res["candidates"]:
            c["modularity"] = round(modularity(c["labels"], adj), 4)
        candidates = res["candidates"]
        alternatives = sorted(
            [{"k": c["k"], "silhouette": c["silhouette"]} for c in candidates],
            key=lambda c: -c["silhouette"],
        )[:3]

    if moves:
        try:
            labels = apply_moves(ids, labels, moves)
        except ValueError as exc:
            print(json.dumps({"error": str(exc)}, ensure_ascii=False), file=sys.stderr)
            return 2

    pp = postprocess_4srs(ids, labels, dataset, notes, group_areas=group_areas, areas=areas or None)
    taken: set[str] = set()
    for grp in pp["groups"]:
        # Estrategia por areas: el nombre es mecanico; por clustering lo asigna el agente (null aqui).
        grp["service_name"] = service_name_from_area(grp["area"], taken) if grp.get("area") else None
    metrics = partition_metrics(dist, labels, adj)
    metrics["agreement_with_areas"] = (
        agreement_with_areas(ids, labels, areas) if args.strategy == "clustering" else None
    )

    payload = {
        "strategy": args.strategy,
        "area_source": area_source,
        "model": DEFAULT_MODEL_ID,
        "model_revision": DEFAULT_MODEL_REVISION,
        "seed": args.seed,
        "params": {"k_min": k_min, "k_max": k_max, "text": args.text,
                   "weights": {"embedding": weights[0], "structural": weights[1],
                               "data": weights[2]}},
        "proposed_k": proposed_k,
        "gap_k": gap_k,
        "granularity_k": gran_k,
        "k_range": k_range,
        "target_size": args.target_size,
        "selected_k": selected_k,
        "candidates": [
            {"k": c["k"], "silhouette": c["silhouette"], "modularity": c["modularity"],
             "max_group": max_group_size(c["labels"])}
            for c in sorted(candidates, key=lambda c: c["k"])
        ],
        "metrics": metrics,
        "alternatives": alternatives,
        "groups": pp["groups"],
        "moves": moves or None,
        "human_decision_ref": args.human_decision_ref,
        "notes": notes,
    }

    run = persist(store, args.project_id, payload, args.dry_run)
    payload["run"] = run
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
