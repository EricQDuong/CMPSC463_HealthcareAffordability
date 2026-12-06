"""Tests for the synthetic region generator and the Region model."""
import json
import tempfile
import unittest
from pathlib import Path

from algorithms.shortest_paths import INF, dijkstra
from careaccess.generator import PRESETS, build_preset, generate_region
from careaccess.region import CLINIC_TYPES, INSURANCE_TYPES, Region


class TestGenerator(unittest.TestCase):
    def test_same_seed_same_region(self):
        a = generate_region(seed=42, n_communities=20, n_clinics=5).to_dict()
        b = generate_region(seed=42, n_communities=20, n_clinics=5).to_dict()
        self.assertEqual(json.dumps(a), json.dumps(b))

    def test_different_seed_different_region(self):
        a = generate_region(seed=1, n_communities=20, n_clinics=5).to_dict()
        b = generate_region(seed=2, n_communities=20, n_clinics=5).to_dict()
        self.assertNotEqual(json.dumps(a), json.dumps(b))

    def test_counts(self):
        region = generate_region(seed=7, n_communities=15, n_clinics=4)
        self.assertEqual(len(region.communities), 15)
        self.assertEqual(len(region.clinics), 4)
        self.assertEqual(len({c.id for c in region.communities}), 15)

    def test_at_most_20_towns(self):
        with self.assertRaises(ValueError):
            generate_region(seed=1, n_communities=21)

    def test_towns_are_spread_out(self):
        region = build_preset("default", 463)
        pts = [(c.x, c.y) for c in region.communities]
        closest = min(((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) ** 0.5
                      for i, a in enumerate(pts) for b in pts[i + 1:])
        self.assertGreaterEqual(closest, 9.0)            # room for a map icon per town

    def test_every_vertex_reachable(self):
        for seed in (1, 2, 3, 463):
            region = generate_region(seed=seed, n_communities=20, n_clinics=5)
            graph = region.build_graph()
            dist, _ = dijkstra(graph, region.community_ids[0])
            self.assertTrue(all(d < INF for d in dist.values()), f"seed {seed}")

    def test_insurance_mix_and_clinic_fields(self):
        region = build_preset("default", 463)
        for c in region.communities:
            self.assertEqual(set(c.insurance_mix), set(INSURANCE_TYPES))
            self.assertAlmostEqual(sum(c.insurance_mix.values()), 1.0, places=2)
            self.assertGreater(c.population, 0)
        for k in region.clinics:
            self.assertIn(k.type, CLINIC_TYPES)
            self.assertTrue(region.has_community(k.host))
            self.assertTrue(set(k.copays) <= set(INSURANCE_TYPES))

    def test_all_presets_build(self):
        for name in PRESETS:
            region = build_preset(name, 463)
            self.assertGreater(len(region.communities), 0)
            self.assertGreater(len(region.clinics), 0)

    def test_json_round_trip(self):
        region = build_preset("default", 463)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "region.json"
            region.save_json(path)
            loaded = Region.load_json(path)
        self.assertEqual(loaded.to_dict(), region.to_dict())


if __name__ == "__main__":
    unittest.main()
