"""Tests for the JSON API functions and an end-to-end check of the HTTP server."""
import json
import threading
import unittest
import urllib.error
import urllib.request

from webapp import api
from webapp.server import create_server


class TestApiFunctions(unittest.TestCase):
    def test_presets(self):
        data = api.presets({})
        ids = [p["id"] for p in data["presets"]]
        self.assertIn("default", ids)
        self.assertIn("toy_patient", ids)
        self.assertEqual(set(data["methods"]), {"greedy", "optimal"})
        self.assertEqual(data["max_k"], 5)

    def test_region_payload(self):
        data = api.region({"preset": "default", "seed": "463"})
        self.assertEqual(data["stats"]["communities"], 20)
        self.assertTrue(all("type_label" in k for k in data["clinics"]))
        self.assertIn(data["demo_home"], {c["id"] for c in data["communities"]})

    def test_recommend_toy(self):
        data = api.recommend_view({"preset": "toy_patient", "home": "H",
                                   "insurance": "uninsured", "time_value": "0.5"})
        self.assertEqual(data["recommended"]["clinic_id"], "Y")
        self.assertEqual(data["nearest"]["clinic_id"], "X")
        self.assertEqual(data["savings"], 125.0)
        self.assertEqual([step["node"] for step in data["trace"]], ["H", "A", "X", "B", "Y"])

    def test_plan_default(self):
        data = api.plan_view({"preset": "default", "seed": "463", "k": "3", "threshold": "30"})
        for method in ("greedy", "optimal"):
            self.assertEqual(len(data[method]["sites"]), 3)
            self.assertLessEqual(data[method]["metrics"]["max_minutes"], data["before"]["max_minutes"])
        self.assertLessEqual(data["optimal"]["metrics"]["max_minutes"],
                             data["greedy"]["metrics"]["max_minutes"])
        self.assertEqual(data["optimal"]["evaluated"], 1140)          # C(20, 3)

    def test_bad_parameters_raise_api_error(self):
        with self.assertRaises(api.ApiError):
            api.recommend_view({"preset": "default", "insurance": "platinum"})
        with self.assertRaises(api.ApiError):
            api.plan_view({"preset": "default", "k": "-1"})
        with self.assertRaises(api.ApiError):          # at most 5 new clinics
            api.plan_view({"preset": "default", "k": "6"})

    def test_verify_all_checks_pass(self):
        data = api.verify({})
        self.assertTrue(data["all_passed"], [c for c in data["patient"]["checks"]
                                             + data["placement"]["checks"] if not c["passed"]])

    def test_json_safe(self):
        self.assertEqual(api.json_safe({"a": float("inf"), "b": [1.5, float("nan")]}),
                         {"a": None, "b": [1.5, None]})


class TestHttpServer(unittest.TestCase):
    """Start the real server on a free port and request a few URLs."""

    @classmethod
    def setUpClass(cls):
        cls.server = create_server("127.0.0.1", 0)       # port 0: the OS picks a free port
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def get(self, path):
        return urllib.request.urlopen(f"http://127.0.0.1:{self.port}{path}", timeout=10)

    def test_index_page(self):
        with self.get("/") as response:
            self.assertEqual(response.status, 200)
            self.assertIn(b"CareAccess", response.read())

    def test_static_files(self):
        for name in ("app.js", "styles.css"):
            with self.get(f"/static/{name}") as response:
                self.assertEqual(response.status, 200)

    def test_api_json(self):
        with self.get("/api/recommend?preset=toy_patient&home=H&insurance=uninsured") as response:
            data = json.loads(response.read())
        self.assertEqual(data["recommended"]["clinic_id"], "Y")

    def test_errors_are_json(self):
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self.get("/api/plan?k=abc")
        self.assertEqual(ctx.exception.code, 400)
        self.assertIn("error", json.loads(ctx.exception.read()))

    def test_path_traversal_blocked(self):
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self.get("/static/../api.py")
        self.assertEqual(ctx.exception.code, 404)


if __name__ == "__main__":
    unittest.main()
