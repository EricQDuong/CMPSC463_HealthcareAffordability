"""Tests for the graph and shortest-path algorithms."""
import random
import unittest

from algorithms.graph import Graph
from algorithms.shortest_paths import (INF, dijkstra, floyd_warshall, multi_source_dijkstra,
                                       reconstruct_path)
from careaccess.toy_examples import TOY_PATIENT_EXPECTED, toy_patient_region


def random_graph(rng: random.Random, n: int, extra_edges: int) -> Graph:
    """Connected random graph: a random spanning tree plus extra random edges."""
    g = Graph()
    for v in range(n):
        g.add_node(v)
    for v in range(1, n):
        g.add_edge(v, rng.randrange(v), rng.randint(1, 50))
    for _ in range(extra_edges):
        u, v = rng.randrange(n), rng.randrange(n)
        g.add_edge(u, v, rng.randint(0, 50))
    return g


class TestGraph(unittest.TestCase):
    def test_counts_and_neighbours(self):
        g = Graph()
        g.add_edge("a", "b", 3)
        g.add_edge("b", "c", 4)
        self.assertEqual(g.num_nodes, 3)
        self.assertEqual(g.num_edges, 2)
        self.assertIn(("a", 3.0), g.neighbors("b"))
        self.assertIn(("c", 4.0), g.neighbors("b"))

    def test_negative_weight_rejected(self):
        with self.assertRaises(ValueError):
            Graph().add_edge("a", "b", -1)


class TestDijkstraToyExample(unittest.TestCase):
    """Manual verification, toy example 1 (report section 5.1)."""

    def setUp(self):
        self.graph = toy_patient_region().build_graph()

    def test_distances_match_hand_trace(self):
        dist, _ = dijkstra(self.graph, "H")
        self.assertEqual(dist, TOY_PATIENT_EXPECTED["distances"])

    def test_extraction_order_matches_hand_trace(self):
        trace = []
        dijkstra(self.graph, "H", trace=trace)
        self.assertEqual([step["node"] for step in trace],
                         TOY_PATIENT_EXPECTED["extraction_order"])

    def test_b_improves_from_25_to_20(self):
        trace = []
        dijkstra(self.graph, "H", trace=trace)
        relax_a = trace[1]["relaxed"]          # step 2 extracts A
        self.assertIn({"node": "B", "old": 25.0, "new": 20.0}, relax_a)

    def test_paths(self):
        _, parent = dijkstra(self.graph, "H")
        self.assertEqual(reconstruct_path(parent, "Y"), ["H", "A", "B", "Y"])
        self.assertEqual(reconstruct_path(parent, "X"), ["H", "A", "X"])


class TestDijkstraEdgeCases(unittest.TestCase):
    def test_unreachable_vertex_is_infinite(self):
        g = Graph()
        g.add_edge(1, 2, 5)
        g.add_node(3)
        dist, _ = dijkstra(g, 1)
        self.assertEqual(dist[3], INF)

    def test_zero_weight_edge(self):
        g = Graph()
        g.add_edge("a", "b", 0)
        g.add_edge("b", "c", 7)
        dist, _ = dijkstra(g, "a")
        self.assertEqual(dist, {"a": 0.0, "b": 0.0, "c": 7.0})

    def test_unknown_source(self):
        with self.assertRaises(KeyError):
            dijkstra(Graph(), "missing")

    def test_parallel_edges_use_cheapest(self):
        g = Graph()
        g.add_edge("a", "b", 9)
        g.add_edge("a", "b", 2)
        self.assertEqual(dijkstra(g, "a")[0]["b"], 2.0)


class TestAgainstFloydWarshall(unittest.TestCase):
    """Verification by code execution: two independent algorithms must agree."""

    def test_random_graphs(self):
        rng = random.Random(2026)
        for trial in range(40):
            g = random_graph(rng, n=rng.randint(2, 25), extra_edges=rng.randint(0, 40))
            all_pairs = floyd_warshall(g)
            for source in g.nodes():
                dist, _ = dijkstra(g, source)
                for v in g.nodes():
                    self.assertAlmostEqual(dist[v], all_pairs[source][v],
                                           msg=f"trial {trial}, {source}->{v}")

    def test_path_length_equals_distance(self):
        rng = random.Random(7)
        g = random_graph(rng, n=30, extra_edges=40)
        dist, parent = dijkstra(g, 0)
        weight = {}
        for u, v, w in g.edges():
            weight[(u, v)] = min(w, weight.get((u, v), INF))
            weight[(v, u)] = min(w, weight.get((v, u), INF))
        for target in g.nodes():
            path = reconstruct_path(parent, target)
            self.assertEqual(path[0], 0)
            length = sum(weight[(a, b)] for a, b in zip(path, path[1:]))
            self.assertAlmostEqual(length, dist[target])


class TestMultiSourceDijkstra(unittest.TestCase):
    def test_equals_minimum_over_single_source_runs(self):
        rng = random.Random(11)
        for _ in range(20):
            g = random_graph(rng, n=20, extra_edges=15)
            sources = rng.sample(g.nodes(), 3)
            multi, _, origin = multi_source_dijkstra(g, sources)
            singles = [dijkstra(g, s)[0] for s in sources]
            for v in g.nodes():
                expected = min(d[v] for d in singles)
                self.assertAlmostEqual(multi[v], expected)
                self.assertAlmostEqual(singles[sources.index(origin[v])][v], expected)

    def test_no_sources_means_everything_unreachable(self):
        g = Graph()
        g.add_edge(1, 2, 1)
        dist, _, origin = multi_source_dijkstra(g, [])
        self.assertEqual(dist, {1: INF, 2: INF})
        self.assertEqual(origin, {1: None, 2: None})


if __name__ == "__main__":
    unittest.main()
