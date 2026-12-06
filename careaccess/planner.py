"""Planner view: where should k new clinics (or mobile-clinic stops) be opened?

Problem
-------
Input:  a region (road graph, communities with populations, existing clinics),
        a budget of k new clinics and a travel-time threshold T (minutes).
Output: k communities to host new clinics, chosen two ways, with access
        metrics now and after each plan: worst-case travel time (the k-center
        objective), population-weighted average and median travel time, and the
        share of residents within T minutes of care.

Methods (implemented in algorithms.facility_location)
-----------------------------------------------------
greedy      farthest-first traversal, a 2-approximation, O(k (V+E) log V)
optimal     brute force over all C(n, k) site sets, O(n (V+E) log V + C(n,k) n k)

Regions have at most 20 towns and k is at most 5, so the exact optimum takes
at most C(20, 5) = 15,504 site sets and can always be shown next to greedy.
"""
from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Dict, List

from algorithms.facility_location import (PlacementResult, brute_force_k_center,
                                          facility_distances, greedy_k_center)
from algorithms.selection import median
from careaccess.region import Region

MAX_K = 5                            # largest number of new clinics the planner offers

METHOD_LABELS: Dict[str, str] = {
    "greedy": "Greedy k-center (fast, at most 2x the best)",
    "optimal": "Brute force (exact best answer)",
}


@dataclass
class AccessMetrics:
    """How well a set of clinics serves a region."""

    max_minutes: float              # worst-off community (k-center objective)
    worst_community: str
    avg_minutes: float              # population-weighted mean travel time
    median_minutes: float           # median community travel time (linear-time selection)
    pct_within: float               # % of residents within the threshold
    communities_beyond: int         # communities farther than the threshold
    threshold: float


@dataclass
class MethodResult:
    """One placement method's answer."""

    method: str
    label: str
    sites: List[str]
    steps: List[dict]
    metrics: AccessMetrics
    distance: Dict[str, float]
    runtime_ms: float
    evaluated: int = 0              # site sets examined (brute force)


@dataclass
class PlanResult:
    k: int
    threshold: float
    before: AccessMetrics
    distance_before: Dict[str, float]
    greedy: MethodResult
    optimal: MethodResult
    notes: List[str] = field(default_factory=list)

    @property
    def ratio(self) -> float:
        """Greedy's worst trip divided by the optimal worst trip (1.0 = optimal)."""
        best = self.optimal.metrics.max_minutes
        return self.greedy.metrics.max_minutes / best if best else 1.0


def access_metrics(region: Region, distance: Dict[str, float],
                   threshold: float = 30.0) -> AccessMetrics:
    """Compute access metrics in O(n): one pass, plus linear-time median."""
    pops = region.populations
    total_pop = sum(pops.values()) or 1
    worst = max(distance, key=lambda c: (distance[c], c))
    weighted = sum(pops[c] * distance[c] for c in distance) / total_pop
    within = sum(pops[c] for c in distance if distance[c] <= threshold)
    return AccessMetrics(
        max_minutes=distance[worst], worst_community=worst, avg_minutes=weighted,
        median_minutes=median(list(distance.values())),
        pct_within=100.0 * within / total_pop,
        communities_beyond=sum(1 for d in distance.values() if d > threshold),
        threshold=threshold)


def current_access(region: Region) -> Dict[str, float]:
    """Travel time from each community to its nearest existing clinic (one Dijkstra)."""
    return facility_distances(region.build_graph(), region.community_ids, region.clinic_ids)


def _timed(method: str, fn, region: Region, threshold: float) -> MethodResult:
    start = time.perf_counter()
    result: PlacementResult = fn()
    runtime_ms = (time.perf_counter() - start) * 1000.0
    return MethodResult(method=method, label=METHOD_LABELS[method], sites=list(result.sites),
                        steps=result.steps,
                        metrics=access_metrics(region, result.distance, threshold),
                        distance=result.distance, runtime_ms=runtime_ms,
                        evaluated=result.evaluated)


def plan(region: Region, k: int, threshold: float = 30.0) -> PlanResult:
    """Choose k new clinic sites with greedy and with brute force; compare them."""
    if not 0 <= k <= MAX_K:
        raise ValueError(f"k must be between 0 and {MAX_K}")
    graph = region.build_graph()
    towns, clinics = region.community_ids, region.clinic_ids
    before = current_access(region)

    greedy = _timed("greedy", lambda: greedy_k_center(graph, towns, clinics, k), region, threshold)
    optimal = _timed("optimal", lambda: brute_force_k_center(graph, towns, clinics, k),
                     region, threshold)

    notes = []
    if len(greedy.sites) < k:
        notes.append(f"Greedy stopped after {len(greedy.sites)} site(s): every town "
                     f"already had a clinic.")
    return PlanResult(k=k, threshold=threshold,
                      before=access_metrics(region, before, threshold),
                      distance_before=before, greedy=greedy, optimal=optimal, notes=notes)
