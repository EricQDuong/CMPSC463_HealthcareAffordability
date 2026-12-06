"""Facility-location algorithms: where should new clinics be opened?

Setting
-------
``clients``  vertices that need access (communities).
``existing`` vertices that already hold a facility (existing clinics).
``k``        number of new facilities to open. Following the project
             model, a new clinic can be opened in any community, so the
             candidate sites are the clients themselves.

d(c, F) is the shortest-path travel time from client c to its nearest
facility in F. Shortest-path distances form a metric: they are
symmetric and obey the triangle inequality.

Objective (k-center)
--------------------
Choose k sites S to minimise  max_c d(c, existing + S),  the trip of the
worst-off town. The problem is NP-hard, so we implement:

* ``greedy_k_center``      farthest-first traversal, a 2-approximation
* ``brute_force_k_center`` the exact optimum, by trying all C(n, k) site sets
                           (fine for the project's regions of at most 20 towns)
"""
from __future__ import annotations

import itertools
import math
from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Mapping, Optional, Sequence

from algorithms.graph import Graph, Node
from algorithms.shortest_paths import INF, dijkstra, multi_source_dijkstra

@dataclass
class PlacementResult:
    """Outcome of a placement algorithm."""

    method: str
    sites: List[Node]                 # new facility sites, in the order chosen
    distance: Dict[Node, float]       # client -> travel time to nearest facility
    radius: float                     # k-center objective: max over clients
    steps: List[dict] = field(default_factory=list)   # trace for UI / report
    evaluated: int = 0                # candidate solutions examined


# --------------------------------------------------------------------- helpers
def facility_distances(graph: Graph, clients: Sequence[Node],
                       facilities: Iterable[Node]) -> Dict[Node, float]:
    """Travel time from every client to its nearest facility.

    Uses a single multi-source Dijkstra run: O((V + E) log V).
    """
    facilities = list(facilities)
    if not facilities:
        return {c: INF for c in clients}
    dist, _, _ = multi_source_dijkstra(graph, facilities)
    return {c: dist[c] for c in clients}


def _radius(distance: Mapping[Node, float]) -> float:
    return max(distance.values()) if distance else 0.0


def _farthest(clients: Sequence[Node], distance: Mapping[Node, float]) -> Node:
    """Client with the largest distance; ties go to the earliest client. O(n)."""
    best = clients[0]
    for c in clients[1:]:
        if distance[c] > distance[best]:
            best = c
    return best


# --------------------------------------------------------------- greedy k-center
def greedy_k_center(graph: Graph, clients: Sequence[Node],
                    existing: Iterable[Node], k: int) -> PlacementResult:
    """Farthest-first traversal (Gonzalez, 1985), started from the existing clinics.

    Repeat k times:
        1. find the client c* farthest from every open facility;
        2. open a new clinic at c*;
        3. update every client's nearest-facility distance with one Dijkstra
           run from c*.
    Stop early if every client is already at distance 0.

    Guarantee: radius(greedy) <= 2 * radius(optimal).
    Proof sketch: let r* be the optimal radius and suppose greedy ends with
    some client u at distance > 2r*. Each chosen c_i was the farthest client
    when it was picked, so it was also > 2r* from every earlier facility.
    The k + 1 clients {c_1, ..., c_k, u} are therefore pairwise more than
    2r* apart and more than 2r* from every existing clinic. In the optimal
    solution each of them needs a facility within r*. That facility cannot
    be an existing clinic, and no two of them can share one (by the triangle
    inequality they would be within 2r* of each other). So the optimum
    would need k + 1 new facilities, a contradiction.

    Time: O((V + E) log V) for the initial multi-source run, then k iterations
          of O(n) scan + O((V + E) log V) Dijkstra, i.e. O(k (V + E) log V).
    """
    if k < 0:
        raise ValueError("k must be non-negative")
    clients = list(clients)
    if not clients:
        return PlacementResult("greedy_kcenter", [], {}, 0.0)

    distance = facility_distances(graph, clients, existing)
    sites: List[Node] = []
    steps: List[dict] = []

    for step in range(1, k + 1):
        far = _farthest(clients, distance)
        if distance[far] == 0.0:            # everyone already has a clinic in town
            break
        record = {"step": step, "site": far, "farthest_distance": distance[far]}
        sites.append(far)

        new_dist, _ = dijkstra(graph, far)
        for c in clients:
            if new_dist[c] < distance[c]:
                distance[c] = new_dist[c]
        record["radius_after"] = _radius(distance)
        steps.append(record)

    return PlacementResult("greedy_kcenter", sites, distance, _radius(distance), steps)


# ----------------------------------------------------------- brute-force k-center
def brute_force_k_center(graph: Graph, clients: Sequence[Node], existing: Iterable[Node],
                         k: int, max_combinations: int = 500_000,
                         record_all: bool = False) -> PlacementResult:
    """Exact k-center by exhaustive search over every set of k sites.

    For each of the C(n, k) site sets, compute the radius
    max_j min(d(j, existing), min_{s in S} d(j, s)) and keep the smallest.
    Branch-and-bound: stop scanning a candidate as soon as its partial radius
    reaches the best radius found so far.

    Time: O(n (V + E) log V) to build the distance table, plus
          O(C(n, k) * n * k) for the search. Exponential in k; with at most 20
          towns and k <= 5 that is at most C(20, 5) = 15,504 sets.

    Args:
        max_combinations: safety limit. A ValueError is raised instead of
            running for a very long time.
        record_all: also record every candidate's radius in ``steps``
            (disables pruning; for the toy example).
    """
    if k < 0:
        raise ValueError("k must be non-negative")
    clients = list(clients)
    existing = list(existing)
    n = len(clients)
    if n == 0:
        return PlacementResult("bruteforce_kcenter", [], {}, 0.0)
    k = min(k, n)
    total = math.comb(n, k)
    if total > max_combinations:
        raise ValueError(
            f"brute force would examine C({n},{k}) = {total:,} site sets "
            f"(limit {max_combinations:,}); use a smaller region or k")

    base_map = facility_distances(graph, clients, existing)
    base = [base_map[c] for c in clients]
    rows = []
    for s in clients:
        dist_s, _ = dijkstra(graph, s)
        rows.append([dist_s[c] for c in clients])

    best_radius = INF
    best_combo: Optional[tuple] = None
    evaluated = 0
    steps: List[dict] = []

    for combo in itertools.combinations(range(n), k):
        evaluated += 1
        radius, worst = -1.0, 0                # every distance is >= 0, so client 0 sets it
        for j in range(n):
            m = base[j]
            for s in combo:
                if rows[s][j] < m:
                    m = rows[s][j]
            if m > radius:
                radius, worst = m, j
                if not record_all and radius >= best_radius:
                    break                      # cannot beat the best set any more
        if record_all:
            steps.append({"sites": [clients[i] for i in combo], "radius": radius,
                          "worst_client": clients[worst]})
        if best_combo is None or radius < best_radius:
            best_radius, best_combo = radius, combo

    sites = [clients[i] for i in (best_combo or ())]
    distance = facility_distances(graph, clients, existing + sites)
    return PlacementResult("bruteforce_kcenter", sites, distance, _radius(distance),
                           steps, evaluated)
