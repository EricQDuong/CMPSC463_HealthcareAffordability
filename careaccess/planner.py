"""Planner view: where should k new clinics (or mobile-clinic stops) be opened?

Problem
-------
Input:  a region (road graph, communities with populations, existing clinics),
        a budget of k new clinics and a travel-time threshold T (minutes).
Output: k communities to host new clinics, with access metrics before and
        after: worst-case travel time (the k-center objective),
        population-weighted average and median travel time, and the share of
        residents within T minutes of care.

Methods (implemented in algorithms.facility_location)
-----------------------------------------------------
greedy_kcenter      farthest-first traversal, 2-approximation, O(k (V+E) log V)
greedy_kmedian      greedy for population-weighted average, O(n (V+E) log V + k n^2)
bruteforce_kcenter  exact, O(C(n,k) n k); small regions only
random              baseline
"""
from __future__ import annotations

import math
import random
import time
from dataclasses import dataclass, field
from typing import Dict, List

from algorithms.facility_location import (PlacementResult, brute_force_k_center,
                                          facility_distances, greedy_k_center,
                                          greedy_k_median, random_placement)
from algorithms.selection import median
from careaccess.region import Region

METHODS: Dict[str, str] = {
    "greedy_kcenter": "Greedy k-center (worst-case travel, 2-approximation)",
    "greedy_kmedian": "Greedy k-median (population-weighted average travel)",
    "bruteforce_kcenter": "Brute-force optimal k-center (small regions only)",
    "random": "Random placement (baseline)",
}
BRUTE_FORCE_LIMIT = 100_000        # max site sets the web app lets brute force try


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
class PlanResult:
    method: str
    method_label: str
    k: int
    threshold: float
    sites: List[str]
    steps: List[dict]
    before: AccessMetrics
    after: AccessMetrics
    distance_before: Dict[str, float]
    distance_after: Dict[str, float]
    runtime_ms: float
    evaluated: int = 0
    notes: List[str] = field(default_factory=list)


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


def run_method(region: Region, k: int, method: str, seed: int = 0,
               max_combinations: int = BRUTE_FORCE_LIMIT) -> PlacementResult:
    """Dispatch to the chosen placement algorithm."""
    graph = region.build_graph()
    clients = region.community_ids
    existing = region.clinic_ids
    if method == "greedy_kcenter":
        return greedy_k_center(graph, clients, existing, k)
    if method == "greedy_kmedian":
        return greedy_k_median(graph, clients, region.populations, existing, k)
    if method == "bruteforce_kcenter":
        return brute_force_k_center(graph, clients, existing, k,
                                    max_combinations=max_combinations)
    if method == "random":
        return random_placement(graph, clients, existing, k, random.Random(seed))
    raise ValueError(f"unknown method {method!r}; choose one of {sorted(METHODS)}")


def plan(region: Region, k: int, method: str = "greedy_kcenter", threshold: float = 30.0,
         seed: int = 0, max_combinations: int = BRUTE_FORCE_LIMIT) -> PlanResult:
    """Choose k new clinic sites and report access before and after."""
    if k < 0:
        raise ValueError("k must be non-negative")
    before_dist = current_access(region)

    start = time.perf_counter()
    result = run_method(region, k, method, seed, max_combinations)
    runtime_ms = (time.perf_counter() - start) * 1000.0

    notes = []
    if len(result.sites) < k:
        notes.append(f"Stopped after {len(result.sites)} site(s): adding more would not "
                     f"improve the objective.")
    if method == "bruteforce_kcenter":
        notes.append(f"Brute force examined {result.evaluated:,} site sets "
                     f"(C({len(region.community_ids)},{min(k, len(region.community_ids))}) "
                     f"= {math.comb(len(region.community_ids), min(k, len(region.community_ids))):,}).")

    return PlanResult(
        method=method, method_label=METHODS[method], k=k, threshold=threshold,
        sites=list(result.sites), steps=result.steps,
        before=access_metrics(region, before_dist, threshold),
        after=access_metrics(region, result.distance, threshold),
        distance_before=before_dist, distance_after=result.distance,
        runtime_ms=runtime_ms, evaluated=result.evaluated, notes=notes)
