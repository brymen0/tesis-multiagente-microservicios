"""Pruebas de las estrategias de reparto (areas / clustering) y de las metricas comparables.

Ejecutar dentro de la imagen del clustering (tiene las dependencias):
  docker compose -f .opencode/docker/docker-compose.yml run --rm --no-deps -e PYTHONDONTWRITEBYTECODE=1 \
    --entrypoint python clustering /repo/.opencode/docker/clustering/test_strategies.py
"""

import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from cluster_use_cases import (  # noqa: E402
    agreement_with_areas,
    apply_moves,
    areas_by_uc,
    best_k_in_range,
    build_uc_texts,
    cross_relations,
    max_group_size,
    granularity_k,
    group_id_map,
    labels_from_areas,
    partition_metrics,
    plausible_k_range,
    postprocess_4srs,
    service_name_from_area,
)


def adjacency(n, edges):
    adj = {i: {} for i in range(n)}
    for a, b in edges:
        adj[a][b] = 1.0
        adj[b][a] = 1.0
    return adj


IDS = ["UC-1", "UC-2", "UC-3", "UC-4", "UC-5", "UC-6"]
AREAS = {"UC-1": "Agenda", "UC-2": "Agenda", "UC-3": "Facturacion",
         "UC-4": "Facturacion", "UC-5": "Seguridad", "UC-6": "Seguridad"}


class GranularidadTest(unittest.TestCase):
    def test_k_segun_casos_por_servicio(self):
        self.assertEqual(granularity_k(57, 7.0, 2, 10), 8)
        self.assertEqual(granularity_k(86, 7.0, 2, 15), 12)  # Santos et al.: 86 casos -> 12 servicios

    def test_se_acota_al_rango(self):
        self.assertEqual(granularity_k(10, 7.0, 2, 10), 2)
        self.assertEqual(granularity_k(200, 7.0, 2, 10), 10)


class RangoDeKTest(unittest.TestCase):
    def test_rango_plausible_de_granularidad(self):
        self.assertEqual(plausible_k_range(57, 5, 10, 2), (6, 11))   # de 5 a 10 casos por servicio
        self.assertEqual(plausible_k_range(86, 5, 10, 2), (9, 17))
        self.assertEqual(plausible_k_range(10, 5, 10, 2), (2, 2))    # nunca por debajo de k_min

    def test_k_que_maximiza_la_silhouette_dentro_del_rango(self):
        cands = [{"k": 3, "silhouette": 0.30}, {"k": 8, "silhouette": 0.09}, {"k": 9, "silhouette": 0.12},
                 {"k": 10, "silhouette": 0.10}, {"k": 14, "silhouette": 0.50}]
        self.assertEqual(best_k_in_range(cands, 6, 11, fallback=7), 9)   # k=3 y k=14 quedan fuera del rango

    def test_empate_elige_el_menor_k(self):
        cands = [{"k": 8, "silhouette": 0.1}, {"k": 9, "silhouette": 0.1}]
        self.assertEqual(best_k_in_range(cands, 6, 11, fallback=7), 8)

    def test_sin_candidatos_en_el_rango_usa_el_valor_de_respaldo(self):
        self.assertEqual(best_k_in_range([{"k": 3, "silhouette": 0.5}], 6, 11, fallback=7), 7)


def labels_de_tamanos(*tamanos):
    """Etiquetas de un reparto con los tamanos dados (grupo 0 con tamanos[0] casos, etc.)."""
    return [g for g, t in enumerate(tamanos) for _ in range(t)]


class TamanoMaximoPorGrupoTest(unittest.TestCase):
    """D-048: la Silhouette solo compite entre cortes sin grupos mayores que --max-size."""

    # Corrida de prueba 2026-11-23 (25 casos, rango k=3-5): k=3 tenia la Silhouette mas alta y un grupo de 20.
    CANDS = [
        {"k": 3, "silhouette": 0.1068, "labels": labels_de_tamanos(20, 3, 2)},
        {"k": 4, "silhouette": 0.0870, "labels": labels_de_tamanos(15, 5, 3, 2)},
        {"k": 5, "silhouette": 0.0970, "labels": labels_de_tamanos(8, 7, 5, 3, 2)},
    ]

    def test_tamano_del_grupo_mayor(self):
        self.assertEqual(max_group_size(labels_de_tamanos(8, 7, 5)), 8)
        self.assertEqual(max_group_size([]), 0)

    def test_descarta_el_corte_con_un_grupo_demasiado_grande(self):
        self.assertEqual(best_k_in_range(self.CANDS, 3, 5, fallback=4), 3)                # sin la regla
        self.assertEqual(best_k_in_range(self.CANDS, 3, 5, fallback=4, max_size=10), 5)   # con la regla

    def test_si_ninguno_cumple_elige_el_de_grupo_mayor_mas_chico(self):
        cands = [
            {"k": 2, "silhouette": 0.30, "labels": labels_de_tamanos(20, 5)},
            {"k": 3, "silhouette": 0.10, "labels": labels_de_tamanos(12, 8, 5)},
            {"k": 4, "silhouette": 0.20, "labels": labels_de_tamanos(12, 6, 4, 3)},
        ]
        # k=3 y k=4 empatan en grupo mayor (12): gana la Silhouette mas alta.
        self.assertEqual(best_k_in_range(cands, 2, 4, fallback=3, max_size=10), 4)

    def test_entre_los_que_cumplen_gana_la_silhouette(self):
        cands = [
            {"k": 4, "silhouette": 0.12, "labels": labels_de_tamanos(7, 7, 6, 5)},
            {"k": 5, "silhouette": 0.15, "labels": labels_de_tamanos(7, 6, 5, 4, 3)},
            {"k": 3, "silhouette": 0.40, "labels": labels_de_tamanos(11, 9, 5)},
        ]
        self.assertEqual(best_k_in_range(cands, 3, 5, fallback=4, max_size=10), 5)


def dataset_minimo():
    return {
        "ucm": {
            "actors": [{"id_actor": "ACT-1", "nombre": "Tecnico"}],
            "use_cases": [
                {"id_uc": "UC-1", "nombre": "Registrar prestamo", "descripcion": "El tecnico registra el prestamo.",
                 "req_ids": ["REQ-C-1"]},
                {"id_uc": "UC-2", "nombre": "Liberar reserva", "descripcion": "", "req_ids": ["REQ-C-2"]},
            ],
        },
        "specs": [
            {"id_uc": "UC-1", "name": "Registrar prestamo", "actors": ["ACT-1"], "req_ids": ["REQ-C-1"],
             "main_flow": [{"description": "El sistema verifica el bloqueo vigente."}],
             "postconditions": {"success": ["Prestamo registrado."]}},
        ],
        "reqs": [{"id": "REQ-C-1", "texto": "El sistema debe limitar los prestamos simultaneos."},
                 {"id": "REQ-C-2", "texto": "El sistema debe liberar la reserva."}],
        "domain": {"clases": [{"nombre": "Equipo", "requisitos_origen": ["REQ-C-1"]}]},
    }


class TextoDeEmbeddingsTest(unittest.TestCase):
    """D-048: por defecto, nombre y descripcion; `full` conserva el texto completo anterior."""

    def test_nombre_y_descripcion_por_defecto(self):
        ids, texts, _ = build_uc_texts(dataset_minimo())
        self.assertEqual(ids, ["UC-1", "UC-2"])
        self.assertEqual(texts[0], "Registrar prestamo El tecnico registra el prestamo.")
        self.assertEqual(texts[1], "Liberar reserva")   # sin descripcion: solo el nombre

    def test_texto_completo_para_sensibilidad(self):
        _, texts, _ = build_uc_texts(dataset_minimo(), "full")
        for parte in ("verifica el bloqueo", "Prestamo registrado.", "Tecnico", "limitar los prestamos", "Equipo"):
            self.assertIn(parte, texts[0])

    def test_modo_desconocido(self):
        with self.assertRaises(ValueError):
            build_uc_texts(dataset_minimo(), "otro")


class NombreDeServicioTest(unittest.TestCase):
    def test_pascal_case_sin_tildes_ni_conectores(self):
        taken = set()
        self.assertEqual(service_name_from_area("Agenda", taken), "AgendaService")
        self.assertEqual(service_name_from_area("Facturación y caja", taken), "FacturacionCajaService")
        self.assertEqual(service_name_from_area("Seguridad y auditoría", taken), "SeguridadAuditoriaService")
        self.assertEqual(service_name_from_area("Datos históricos y reportes", taken), "DatosHistoricosReportesService")

    def test_nombres_unicos(self):
        taken = set()
        self.assertEqual(service_name_from_area("Agenda", taken), "AgendaService")
        self.assertEqual(service_name_from_area("agenda", taken), "Agenda2Service")

    def test_solo_conectores_no_queda_vacio(self):
        self.assertEqual(service_name_from_area("y de", set()), "YDeService")


class AreasTest(unittest.TestCase):
    def test_areas_del_modelo(self):
        ucm = {"use_cases": [{"id_uc": "UC-1", "area": " Agenda "}, {"id_uc": "UC-2"}, {"id_uc": "UC-3", "area": ""}]}
        self.assertEqual(areas_by_uc(ucm), {"UC-1": "Agenda"})

    def test_etiquetas_ordenadas_por_nombre_y_estables(self):
        labels, names = labels_from_areas(IDS, AREAS)
        self.assertEqual(names, ["Agenda", "Facturacion", "Seguridad"])
        self.assertEqual(labels, [0, 0, 1, 1, 2, 2])

    def test_nombres_que_difieren_solo_en_mayusculas_son_la_misma_area(self):
        labels, names = labels_from_areas(["a", "b"], {"a": "Agenda", "b": "agenda"})
        self.assertEqual(labels, [0, 0])
        self.assertEqual(names, ["Agenda"])


class MovimientosTest(unittest.TestCase):
    def test_ids_de_grupo_por_orden_de_etiqueta(self):
        self.assertEqual(group_id_map([2, 0, 2, 1]), {0: "GRP-001", 1: "GRP-002", 2: "GRP-003"})

    def test_mover_un_caso_a_otro_grupo(self):
        out = apply_moves(IDS, [0, 0, 1, 1, 2, 2], {"UC-2": "GRP-003"})
        self.assertEqual(out, [0, 2, 1, 1, 2, 2])

    def test_caso_desconocido_o_grupo_inexistente(self):
        with self.assertRaises(ValueError):
            apply_moves(IDS, [0, 0, 1, 1, 2, 2], {"UC-99": "GRP-001"})
        with self.assertRaises(ValueError):
            apply_moves(IDS, [0, 0, 1, 1, 2, 2], {"UC-1": "GRP-009"})


class MetricasTest(unittest.TestCase):
    def test_relaciones_que_cruzan(self):
        adj = adjacency(6, [(0, 1), (1, 2), (4, 5)])
        self.assertEqual(cross_relations([0, 0, 1, 1, 2, 2], adj), 1)  # solo (1,2) cruza
        self.assertEqual(cross_relations([0] * 6, adj), 0)

    def test_metricas_de_un_reparto(self):
        dist = np.array([[0 if i == j else (0.1 if i // 2 == j // 2 else 1.0) for j in range(6)] for i in range(6)])
        adj = adjacency(6, [(0, 1), (2, 3)])
        m = partition_metrics(dist, [0, 0, 1, 1, 2, 2], adj)
        self.assertEqual(m["n_groups"], 3)
        self.assertEqual(m["sizes"], [2, 2, 2])
        self.assertEqual(m["cross_relations"], 0)
        self.assertGreater(m["silhouette"], 0.8)
        self.assertAlmostEqual(m["modularity"], 0.5, places=6)  # (0.5-0.25) + (0.5-0.25) + 0, a mano

    def test_silhouette_no_definida_con_un_solo_grupo(self):
        dist = np.zeros((4, 4))
        m = partition_metrics(dist, [0, 0, 0, 0], adjacency(4, [(0, 1)]))
        self.assertIsNone(m["silhouette"])
        self.assertEqual(m["modularity"], 0.0)

    def test_acuerdo_con_las_areas(self):
        ac = agreement_with_areas(IDS, [5, 5, 7, 7, 9, 9], AREAS)  # mismo reparto con otras etiquetas
        self.assertEqual(ac, {"ari": 1.0, "nmi": 1.0})
        peor = agreement_with_areas(IDS, [0, 1, 0, 1, 0, 1], AREAS)
        self.assertLess(peor["ari"], 0.1)

    def test_sin_areas_no_hay_acuerdo(self):
        self.assertIsNone(agreement_with_areas(IDS, [0] * 6, {}))
        self.assertIsNone(agreement_with_areas(IDS, [0] * 6, {"UC-1": "A"}))


class PostprocesoTest(unittest.TestCase):
    def test_area_y_desglose_por_grupo(self):
        labels, names = labels_from_areas(IDS, AREAS)
        labels = apply_moves(IDS, labels, {"UC-2": "GRP-002"})  # UC-2 (Agenda) pasa al grupo de Facturacion
        pp = postprocess_4srs(IDS, labels, {"phase2": {}}, [], group_areas=dict(enumerate(names)), areas=AREAS)
        por_id = {g["group_id"]: g for g in pp["groups"]}
        self.assertEqual(por_id["GRP-002"]["area"], "Facturacion")
        self.assertEqual(por_id["GRP-002"]["areas_breakdown"], {"Facturacion": 2, "Agenda": 1})
        self.assertEqual(por_id["GRP-001"]["use_case_ids"], ["UC-1"])

    def test_sin_areas_el_desglose_es_nulo(self):
        pp = postprocess_4srs(IDS, [0, 0, 1, 1, 2, 2], {"phase2": {}}, [])
        self.assertTrue(all(g["areas_breakdown"] is None and g["area"] is None for g in pp["groups"]))



class DistanciaNormalizada(unittest.TestCase):
    """D-047: cada termino en [0, 1] antes de ponderar y distancia en escala metrica (raiz)."""

    def setUp(self):
        from cluster_use_cases import combined_distance, distance_terms, effective_weights, minmax_offdiag
        self.combined_distance, self.distance_terms = combined_distance, distance_terms
        self.effective_weights, self.minmax_offdiag = effective_weights, minmax_offdiag
        rng = np.random.default_rng(0)
        e = rng.normal(size=(5, 8))
        self.emb = e / np.linalg.norm(e, axis=1, keepdims=True)
        self.ids = ["U1", "U2", "U3", "U4", "U5"]
        self.adj = {0: {1: 1.0}, 1: {0: 1.0, 2: 1.0}, 2: {1: 1.0}, 3: {}, 4: {}}
        self.data = {"U1": {"D1"}, "U2": {"D1"}, "U3": set(), "U4": {"D2"}, "U5": {"D2", "D3"}}

    def test_minmax_lleva_los_pares_a_cero_uno(self):
        m = np.array([[0, 2, 4], [2, 0, 3], [4, 3, 0]], dtype=float)
        r = self.minmax_offdiag(m)
        self.assertAlmostEqual(r[0, 1], 0.0)
        self.assertAlmostEqual(r[0, 2], 1.0)
        self.assertAlmostEqual(r[1, 2], 0.5)
        self.assertTrue(np.all(np.diag(r) == 0))

    def test_terminos_normalizados_y_distancia_metrica(self):
        terms = self.distance_terms(self.emb, self.adj, self.data, self.ids)
        iu = np.triu_indices(5, 1)
        for t in terms:
            self.assertAlmostEqual(float(t[iu].min()), 0.0)
            self.assertAlmostEqual(float(t[iu].max()), 1.0)
        w = (0.7, 0.2, 0.1)
        d = self.combined_distance(self.emb, self.adj, self.data, self.ids, w)
        esperado = np.sqrt(w[0] * terms[0] + w[1] * terms[1] + w[2] * terms[2])
        np.testing.assert_allclose(d, esperado, atol=1e-12)
        np.testing.assert_allclose(d, d.T)
        self.assertTrue(np.all(np.diag(d) == 0))

    def test_pesos_efectivos_suman_uno(self):
        eff = self.effective_weights(self.distance_terms(self.emb, self.adj, self.data, self.ids), (0.7, 0.2, 0.1))
        self.assertAlmostEqual(sum(eff), 1.0, places=1)
        self.assertEqual(len(eff), 3)


if __name__ == "__main__":
    unittest.main()
