"""Tests for the patient view (fee model + Dijkstra + QuickSort ranking)."""
import unittest

from careaccess.generator import build_preset
from careaccess.recommender import recommend
from careaccess.region import INSURANCE_TYPES, Clinic
from careaccess.toy_examples import TOY_PATIENT_EXPECTED, toy_patient_region


class TestFeeModel(unittest.TestCase):
    def setUp(self):
        self.hospital = Clinic("K1", "H", "hospital_outpatient", 0, 0, "C1",
                               copays={"private": 50.0, "medicaid": 5.0}, self_pay_price=250.0)
        self.free = Clinic("K2", "F", "free_clinic", 0, 0, "C1", copays={"uninsured": 0.0})
        self.chc = Clinic("K3", "C", "community_health_center", 0, 0, "C1",
                          copays={"uninsured": 35.0, "medicaid": 0.0})

    def test_in_network_copay(self):
        self.assertEqual(self.hospital.fee_for("private"), (50.0, "in-network copay"))

    def test_self_pay_when_insurance_not_accepted(self):
        self.assertEqual(self.hospital.fee_for("uninsured"), (250.0, "self-pay (cash price)"))

    def test_free_clinic_serves_only_uninsured(self):
        self.assertEqual(self.free.fee_for("uninsured"), (0.0, "free"))
        self.assertIsNone(self.free.fee_for("private"))

    def test_sliding_scale(self):
        self.assertEqual(self.chc.fee_for("uninsured"), (35.0, "sliding scale"))


class TestToyRecommendation(unittest.TestCase):
    """Manual verification, toy example 1 (report section 5.1)."""

    def setUp(self):
        self.region = toy_patient_region()
        exp = TOY_PATIENT_EXPECTED
        self.rec = recommend(self.region, exp["home"], exp["insurance"], exp["time_value"])

    def test_totals(self):
        totals = {o.clinic_id: o.total_cost for o in self.rec.options}
        self.assertEqual(totals, TOY_PATIENT_EXPECTED["totals"])

    def test_fee_and_travel_split(self):
        for o in self.rec.options:
            self.assertEqual(o.fee, TOY_PATIENT_EXPECTED["fees"][o.clinic_id])
            self.assertEqual(o.travel_cost, TOY_PATIENT_EXPECTED["travel_costs"][o.clinic_id])

    def test_nearest_is_not_cheapest(self):
        self.assertEqual(self.rec.nearest.clinic_id, TOY_PATIENT_EXPECTED["nearest"])
        self.assertEqual(self.rec.recommended.clinic_id, TOY_PATIENT_EXPECTED["recommended"])
        self.assertEqual(self.rec.savings, TOY_PATIENT_EXPECTED["savings"])

    def test_break_even_time_value(self):
        t = TOY_PATIENT_EXPECTED["break_even_time_value"]
        below = recommend(self.region, "H", "uninsured", t - 0.01)
        above = recommend(self.region, "H", "uninsured", t + 0.01)
        self.assertEqual(below.recommended.clinic_id, "Y")
        self.assertEqual(above.recommended.clinic_id, "X")

    def test_max_travel_filter(self):
        rec = recommend(self.region, "H", "uninsured", 0.5, max_minutes=20)
        self.assertEqual([o.clinic_id for o in rec.options], ["X"])
        self.assertEqual(rec.excluded[0]["clinic_id"], "Y")

    def test_route_returned(self):
        self.assertEqual(self.rec.recommended.path, ["H", "A", "B", "Y"])


class TestRecommendationProperties(unittest.TestCase):
    """Properties that must hold for every patient in a generated region."""

    @classmethod
    def setUpClass(cls):
        cls.region = build_preset("default", 463)

    def test_ranking_is_sorted_and_recommended_is_cheapest(self):
        for home in self.region.community_ids[::7]:
            for insurance in INSURANCE_TYPES:
                rec = recommend(self.region, home, insurance, 0.5)
                totals = [o.total_cost for o in rec.options]
                self.assertEqual(totals, sorted(totals))
                self.assertLessEqual(rec.recommended.total_cost, rec.nearest.total_cost)
                self.assertGreaterEqual(rec.savings, 0.0)
                self.assertEqual([o.rank for o in rec.options],
                                 list(range(1, len(rec.options) + 1)))

    def test_free_value_of_time_picks_lowest_fee(self):
        rec = recommend(self.region, self.region.community_ids[0], "uninsured", 0.0)
        self.assertEqual(rec.recommended.fee, min(o.fee for o in rec.options))

    def test_invalid_inputs(self):
        with self.assertRaises(KeyError):
            recommend(self.region, "NOPE", "private")
        with self.assertRaises(ValueError):
            recommend(self.region, self.region.community_ids[0], "gold-plan")
        with self.assertRaises(ValueError):
            recommend(self.region, self.region.community_ids[0], "private", -1)


if __name__ == "__main__":
    unittest.main()
