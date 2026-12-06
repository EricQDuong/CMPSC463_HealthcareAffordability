"""Tests for clinic placement (greedy k-center and brute force) and the planner."""
import random
import unittest

from algorithms.facility_location import brute_force_k_center, greedy_k_center
from careaccess.generator import build_preset, generate_region
from careaccess.planner import access_metrics, current_access, plan
from careaccess.toy_examples import TOY_LINE_EXPECTED, toy_line_region


class TestToyLine(unittest.TestCase):
    """Manual verification, toy example 2 (report section 5.2)."""

    def setUp(self):
        self.region = toy_line_region()
        self.graph = self.region.build_graph()
        self.towns = self.region.community_ids

    def test_distances_before(self):
        self.assertEqual(current_access(self.region), TOY_LINE_EXPECTED["distances_before"])

    def test_greedy_picks_farthest_town(self):
        result = greedy_k_center(self.graph, self.towns, ["K1"], 1)
        self.assertEqual(result.sites, TOY_LINE_EXPECTED["greedy_sites"])
        self.assertEqual(result.radius, TOY_LINE_EXPECTED["greedy_radius"])

    def test_brute_force_table_and_optimum(self):
        result = brute_force_k_center(self.graph, self.towns, ["K1"], 1, record_all=True)
        table = {row["sites"][0]: row["radius"] for row in result.steps}
        self.assertEqual(table, TOY_LINE_EXPECTED["single_site_radius"])
        self.assertEqual(result.sites, TOY_LINE_EXPECTED["optimal_sites"])
        self.assertEqual(result.radius, TOY_LINE_EXPECTED["optimal_radius"])

    def test_ratio_within_guarantee(self):
        greedy = greedy_k_center(self.graph, self.towns, ["K1"], 1).radius
        optimal = brute_force_k_center(self.graph, self.towns, ["K1"], 1).radius
        self.assertAlmostEqual(greedy / optimal, TOY_LINE_EXPECTED["approximation_ratio"])
        self.assertLessEqual(greedy, 2 * optimal)


class TestApproximationGuarantee(unittest.TestCase):
    """Verification by code execution: greedy <= 2 * optimal on many random regions."""

    def test_random_small_regions(self):
        rng = random.Random(463)
        for trial in range(30):
            region = generate_region(seed=1000 + trial, n_communities=rng.randint(10, 20),
                                     n_clinics=rng.randint(1, 3))
            graph, towns, clinics = region.build_graph(), region.community_ids, region.clinic_ids
            for k in (1, 2, 3):
                greedy = greedy_k_center(graph, towns, clinics, k).radius
                optimal = brute_force_k_center(graph, towns, clinics, k).radius
                self.assertGreaterEqual(greedy + 1e-9, optimal, f"trial {trial}, k={k}")
                self.assertLessEqual(greedy, 2 * optimal + 1e-9, f"trial {trial}, k={k}")


class TestPlacementProperties(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.region = build_preset("default", 463)
        cls.graph = cls.region.build_graph()
        cls.towns = cls.region.community_ids
        cls.clinics = cls.region.clinic_ids

    def test_k_zero_changes_nothing(self):
        result = greedy_k_center(self.graph, self.towns, self.clinics, 0)
        self.assertEqual(result.sites, [])
        self.assertEqual(result.distance, current_access(self.region))

    def test_k_at_least_n_gives_zero_radius(self):
        region = toy_line_region()
        result = greedy_k_center(region.build_graph(), region.community_ids, ["K1"], 10)
        self.assertEqual(result.radius, 0.0)
        self.assertLessEqual(len(result.sites), len(region.community_ids))

    def test_radius_never_increases_with_k(self):
        radii = [greedy_k_center(self.graph, self.towns, self.clinics, k).radius
                 for k in range(0, 8)]
        self.assertEqual(radii, sorted(radii, reverse=True))

    def test_brute_force_never_worse_than_greedy(self):
        for k in range(0, 6):
            greedy = greedy_k_center(self.graph, self.towns, self.clinics, k).radius
            optimal = brute_force_k_center(self.graph, self.towns, self.clinics, k).radius
            self.assertLessEqual(optimal, greedy + 1e-9, f"k={k}")

    def test_brute_force_refuses_huge_search(self):
        with self.assertRaises(ValueError):
            brute_force_k_center(self.graph, self.towns, self.clinics, 4, max_combinations=1000)


class TestPlannerMetrics(unittest.TestCase):
    def test_metrics_on_toy_line(self):
        region = toy_line_region()
        metrics = access_metrics(region, TOY_LINE_EXPECTED["distances_before"], threshold=30)
        self.assertEqual(metrics.max_minutes, 90.0)
        self.assertEqual(metrics.worst_community, "T6")
        self.assertEqual(metrics.median_minutes, 35.0)          # (20 + 50) / 2
        self.assertEqual(metrics.communities_beyond, 3)         # T4, T5, T6
        self.assertAlmostEqual(metrics.pct_within, 50.0)        # equal populations

    def test_plan_improves_access(self):
        result = plan(build_preset("default", 463), 3)
        for method in (result.greedy, result.optimal):
            self.assertLessEqual(method.metrics.max_minutes, result.before.max_minutes)
            self.assertGreaterEqual(method.metrics.pct_within, result.before.pct_within)
            self.assertEqual(len(method.sites), 3)
        self.assertGreaterEqual(result.ratio, 1.0)
        self.assertLessEqual(result.ratio, 2.0)

    def test_plan_on_toy_line_matches_hand_answer(self):
        result = plan(toy_line_region(), 1)
        self.assertEqual(result.greedy.sites, TOY_LINE_EXPECTED["greedy_sites"])
        self.assertEqual(result.optimal.sites, TOY_LINE_EXPECTED["optimal_sites"])
        self.assertAlmostEqual(result.ratio, TOY_LINE_EXPECTED["approximation_ratio"])

    def test_k_out_of_range(self):
        with self.assertRaises(ValueError):
            plan(toy_line_region(), 6)


if __name__ == "__main__":
    unittest.main()
