"""Toy regions used for manual verification (report section 5).

Both examples are small enough to trace by hand. The expected answers
below were worked out manually (the derivations are in the report).
``tests/`` and the web app's Verification tab both run the real code on
these regions and check that it reproduces the hand-computed values.

Toy 1: patient routing (Dijkstra + cost ranking)
------------------------------------------------
Roads (minutes):  H-A 10,  H-B 25,  A-B 10,  A-X 5,  B-Y 10
X = hospital outpatient (uninsured cash price $180)
Y = community health center (uninsured sliding-scale fee $40)
Uninsured patient at H, travel valued at $0.50 per minute (round trip).

Toy 2: clinic placement (greedy k-center vs brute force)
--------------------------------------------------------
Six towns on one highway at mile markers 0, 10, 20, 50, 60, 90 (1 mile = 1 minute).
An existing clinic sits in T1. Open k = 1 new clinic.
"""
from __future__ import annotations

from careaccess.region import Clinic, Community, Region, Road

_EVEN_MIX = {"private": 0.25, "medicaid": 0.25, "medicare": 0.25, "uninsured": 0.25}


def toy_patient_region() -> Region:
    communities = [
        Community("H", "Home (H)", 10.0, 50.0, 1000, "rural", dict(_EVEN_MIX)),
        Community("A", "Town A", 38.0, 30.0, 1000, "rural", dict(_EVEN_MIX)),
        Community("B", "Town B", 38.0, 72.0, 1000, "rural", dict(_EVEN_MIX)),
    ]
    clinics = [
        Clinic("X", "Clinic X (hospital outpatient)", "hospital_outpatient", 62.0, 18.0, "A",
               copays={"private": 50.0, "medicare": 35.0, "medicaid": 5.0}, self_pay_price=180.0),
        Clinic("Y", "Clinic Y (community health center)", "community_health_center", 70.0, 84.0,
               "B", copays={"private": 30.0, "medicare": 20.0, "medicaid": 0.0, "uninsured": 40.0},
               self_pay_price=None),
    ]
    roads = [
        Road("H", "A", 10.0, 10.0),
        Road("H", "B", 25.0, 25.0),
        Road("A", "B", 10.0, 10.0),
        Road("A", "X", 5.0, 5.0),
        Road("B", "Y", 10.0, 10.0),
    ]
    return Region("Toy example 1 - patient routing", communities, clinics, roads,
                  description="Five-vertex road network from report section 5.1.")


TOY_PATIENT_EXPECTED = {
    "home": "H",
    "insurance": "uninsured",
    "time_value": 0.5,
    "extraction_order": ["H", "A", "X", "B", "Y"],
    "distances": {"H": 0.0, "A": 10.0, "X": 15.0, "B": 20.0, "Y": 30.0},
    "fees": {"X": 180.0, "Y": 40.0},
    "travel_costs": {"X": 15.0, "Y": 30.0},          # 2 * minutes * $0.50
    "totals": {"X": 195.0, "Y": 70.0},
    "nearest": "X",
    "recommended": "Y",
    "savings": 125.0,
    # With travel time valued highly enough the hospital wins:
    # 180 + 30t < 40 + 60t  <=>  t > 140 / 30 = 4.67 dollars per minute.
    "break_even_time_value": 140.0 / 30.0,
}


def toy_line_region() -> Region:
    markers = {"T1": 0, "T2": 10, "T3": 20, "T4": 50, "T5": 60, "T6": 90}
    communities = [Community(t, f"Town {t}", 5.0 + 0.9 * m, 50.0, 1000, "rural", dict(_EVEN_MIX))
                   for t, m in markers.items()]
    clinics = [
        Clinic("K1", "Existing clinic in T1", "community_health_center", 5.0, 40.0, "T1",
               copays={"private": 30.0, "medicare": 20.0, "medicaid": 0.0, "uninsured": 40.0}),
    ]
    order = list(markers)
    roads = [Road(a, b, float(markers[b] - markers[a]), float(markers[b] - markers[a]))
             for a, b in zip(order, order[1:])]
    roads.append(Road("T1", "K1", 0.0, 0.0))          # the clinic is inside town T1
    return Region("Toy example 2 - clinic placement", communities, clinics, roads,
                  description="Six towns on one highway, one existing clinic, k = 1 (report 5.2).")


TOY_LINE_EXPECTED = {
    "k": 1,
    "distances_before": {"T1": 0.0, "T2": 10.0, "T3": 20.0, "T4": 50.0, "T5": 60.0, "T6": 90.0},
    "greedy_sites": ["T6"],
    "greedy_radius": 40.0,
    "single_site_radius": {"T1": 90.0, "T2": 80.0, "T3": 70.0, "T4": 40.0, "T5": 30.0, "T6": 40.0},
    "optimal_sites": ["T5"],
    "optimal_radius": 30.0,
    "approximation_ratio": 40.0 / 30.0,
}
