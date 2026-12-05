"""Patient view: find the most affordable clinic the patient can reach.

Problem
-------
Input:  a region (road graph G, clinics with fee schedules), the patient's
        home community h, insurance type, the value of travel time
        t ($ per minute) and an optional maximum one-way travel time.
Output: the eligible clinics ranked by total cost, where
            total(c) = fee(c, insurance) + 2 * minutes(h, c) * t
        (2 * because the patient travels there and back), plus the shortest
        route to each clinic and a comparison with the nearest-clinic baseline.

Algorithm
---------
1. Dijkstra from h gives the travel time to every clinic.   O((V + E) log V)
2. Score each clinic with the fee model.                    O(c)
3. Rank with randomized QuickSort by (total, minutes, id).   O(c log c) expected
4. Baseline: the nearest eligible clinic, by a linear scan.  O(c)
Total: O((V + E) log V + c log c).
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field
from typing import Dict, List, Optional

from algorithms.shortest_paths import INF, Parents, dijkstra, reconstruct_path
from algorithms.sorting import quicksort
from careaccess.region import INSURANCE_TYPES, Region


@dataclass
class ClinicOption:
    """One clinic as seen by one patient."""

    clinic_id: str
    clinic_name: str
    clinic_type: str
    type_label: str
    minutes: float                  # one-way shortest travel time
    fee: float                      # out-of-pocket visit fee
    payment_mode: str               # copay, sliding scale, free, self-pay
    travel_cost: float              # 2 * minutes * time value
    total_cost: float               # fee + travel_cost
    path: List[str] = field(default_factory=list)
    rank: int = 0


@dataclass
class Recommendation:
    home_id: str
    insurance: str
    time_value: float
    max_minutes: Optional[float]
    options: List[ClinicOption]                 # ranked, cheapest first
    recommended: Optional[ClinicOption]
    nearest: Optional[ClinicOption]
    excluded: List[dict]                        # clinics not offered, with the reason
    trace: Optional[List[dict]] = None          # Dijkstra steps (toy regions / report)

    @property
    def savings(self) -> float:
        """Dollars saved by choosing the recommended clinic over the nearest one."""
        if self.recommended is None or self.nearest is None:
            return 0.0
        return self.nearest.total_cost - self.recommended.total_cost

    @property
    def extra_minutes(self) -> float:
        """Extra one-way minutes spent to reach the recommended clinic."""
        if self.recommended is None or self.nearest is None:
            return 0.0
        return self.recommended.minutes - self.nearest.minutes


def score_clinics(region: Region, dist: Dict[str, float], insurance: str,
                  time_value: float, max_minutes: Optional[float] = None,
                  parent: Optional[Parents] = None):
    """Score every clinic for one patient. O(c), plus path lengths if ``parent`` is given.

    Returns:
        (options, excluded). ``options`` is unsorted; ``excluded`` lists
        clinics that will not see the patient or that are out of range.
    """
    options: List[ClinicOption] = []
    excluded: List[dict] = []
    for clinic in region.clinics:
        minutes = dist.get(clinic.id, INF)
        priced = clinic.fee_for(insurance)
        if priced is None:
            excluded.append({"clinic_id": clinic.id, "clinic_name": clinic.name,
                             "reason": "does not serve this insurance type"})
            continue
        if minutes == INF:
            excluded.append({"clinic_id": clinic.id, "clinic_name": clinic.name,
                             "reason": "no road connection"})
            continue
        if max_minutes is not None and minutes > max_minutes:
            excluded.append({"clinic_id": clinic.id, "clinic_name": clinic.name,
                             "reason": f"more than {max_minutes:g} min away"})
            continue
        fee, mode = priced
        travel = 2.0 * minutes * time_value
        options.append(ClinicOption(
            clinic_id=clinic.id, clinic_name=clinic.name, clinic_type=clinic.type,
            type_label=clinic.type_label, minutes=minutes, fee=fee, payment_mode=mode,
            travel_cost=travel, total_cost=fee + travel,
            path=reconstruct_path(parent, clinic.id) if parent is not None else []))
    return options, excluded


def rank_options(options: List[ClinicOption]) -> List[ClinicOption]:
    """Sort by total cost with QuickSort. Ties go to the shorter trip, then the id."""
    ranked = quicksort(options, key=lambda o: (o.total_cost, o.minutes, o.clinic_id),
                       rng=random.Random(463))
    for i, option in enumerate(ranked, start=1):
        option.rank = i
    return ranked


def nearest_option(options: List[ClinicOption]) -> Optional[ClinicOption]:
    """Baseline: the eligible clinic with the shortest trip (ties: cheaper first). O(c)."""
    best: Optional[ClinicOption] = None
    for o in options:
        if best is None or (o.minutes, o.total_cost, o.clinic_id) < \
                (best.minutes, best.total_cost, best.clinic_id):
            best = o
    return best


def recommend(region: Region, home_id: str, insurance: str, time_value: float = 0.5,
              max_minutes: Optional[float] = None, include_trace: bool = False
              ) -> Recommendation:
    """Full patient-view pipeline (see the module docstring)."""
    if not region.has_community(home_id):
        raise KeyError(f"unknown community {home_id!r}")
    if insurance not in INSURANCE_TYPES:
        raise ValueError(f"insurance must be one of {INSURANCE_TYPES}")
    if time_value < 0:
        raise ValueError("time value must be non-negative")

    trace: Optional[List[dict]] = [] if include_trace else None
    dist, parent = dijkstra(region.build_graph(), home_id, trace=trace)
    options, excluded = score_clinics(region, dist, insurance, time_value, max_minutes, parent)
    ranked = rank_options(options)
    return Recommendation(
        home_id=home_id, insurance=insurance, time_value=time_value, max_minutes=max_minutes,
        options=ranked, recommended=ranked[0] if ranked else None,
        nearest=nearest_option(ranked), excluded=excluded, trace=trace)
