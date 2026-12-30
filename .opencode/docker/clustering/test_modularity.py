"""Pruebas de la modularidad de Newman con valores conocidos.

Ejecutar dentro de la imagen del clustering (tiene las dependencias):
  docker compose -f .opencode/docker/docker-compose.yml run --rm --no-deps -e PYTHONDONTWRITEBYTECODE=1 \
    --entrypoint python clustering /repo/.opencode/docker/clustering/test_modularity.py
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from cluster_use_cases import modularity  # noqa: E402


def adjacency(n, edges):
    adj = {i: {} for i in range(n)}
    for a, b in edges:
        adj[a][b] = 1.0
        adj[b][a] = 1.0
    return adj


class ModularityTest(unittest.TestCase):
    def test_dos_triangulos_unidos_por_una_arista(self):
        # Grafo clasico: la particion natural tiene Q = 5/14 = 0.3571 (Newman).
        adj = adjacency(6, [(0, 1), (0, 2), (1, 2), (3, 4), (3, 5), (4, 5), (2, 3)])
        self.assertAlmostEqual(modularity([0, 0, 0, 1, 1, 1], adj), 5 / 14, places=6)

    def test_monolito_vale_cero(self):
        adj = adjacency(20, [(0, 1), (2, 3), (4, 5), (6, 7), (8, 9), (10, 11), (12, 13)])
        self.assertAlmostEqual(modularity([0] * 20, adj), 0.0, places=9)

    def test_aristas_disjuntas_sin_cortar(self):
        # 7 aristas disjuntas repartidas en 3 grupos sin cortar ninguna: Q = 1 - sum(a_c^2).
        adj = adjacency(20, [(0, 1), (2, 3), (4, 5), (6, 7), (8, 9), (10, 11), (12, 13)])
        labels = [0] * 6 + [1] * 6 + [2] * 8
        self.assertAlmostEqual(modularity(labels, adj), 1 - (6 / 14) ** 2 - (6 / 14) ** 2 - (2 / 14) ** 2, places=9)

    def test_sin_aristas(self):
        self.assertEqual(modularity([0, 1, 2], adjacency(3, [])), 0.0)

    def test_particion_peor_que_el_azar_es_negativa(self):
        # Cada arista cortada entre comunidades distintas: Q negativa.
        adj = adjacency(4, [(0, 1), (2, 3)])
        self.assertLess(modularity([0, 1, 0, 1], adj), 0.0)


if __name__ == "__main__":
    unittest.main()
