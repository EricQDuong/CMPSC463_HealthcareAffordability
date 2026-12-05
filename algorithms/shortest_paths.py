"""Shortest-path algorithms on a graph with non-negative edge weights.

* ``dijkstra``              single source, binary heap, O((V + E) log V)
* ``multi_source_dijkstra`` many sources at once, same bound
* ``reconstruct_path``      follow parent pointers back to the source
* ``floyd_warshall``        all pairs, O(V^3); used to cross-check Dijkstra
"""
from __future__ import annotations

import heapq
import itertools
from typing import Dict, Iterable, List, Optional, Tuple

from algorithms.graph import Graph, Node

INF = float("inf")

Distances = Dict[Node, float]
Parents = Dict[Node, Optional[Node]]


def dijkstra(graph: Graph, source: Node,
             trace: Optional[List[dict]] = None) -> Tuple[Distances, Parents]:
    """Compute shortest travel times from ``source`` to every vertex.

    Algorithm (Dijkstra with a binary min-heap and lazy deletion):
        1. dist[source] = 0 and dist[v] = infinity for every other v.
        2. Repeatedly pop the unvisited vertex u with the smallest tentative
           distance. With non-negative weights that distance is final.
        3. Relax every edge (u, v, w): if dist[u] + w < dist[v], improve
           dist[v], record u as v's parent and push v with its new key.
           Old heap entries for v are skipped later ("lazy deletion").

    Time:  O((V + E) log V). Each edge causes at most one push, and each
           push or pop costs O(log V).
    Space: O(V + E) for the distance table and the heap.

    Args:
        graph: road network.
        source: starting vertex.
        trace: if a list is given, one record per extracted vertex is
            appended to it (used by the Verification tab and the report).

    Returns:
        (dist, parent). ``dist[v]`` is the shortest travel time (INF if v is
        unreachable) and ``parent[v]`` is v's predecessor on a shortest path.
    """
    if source not in graph:
        raise KeyError(f"unknown source vertex {source!r}")

    dist: Distances = {u: INF for u in graph.nodes()}
    parent: Parents = {u: None for u in graph.nodes()}
    dist[source] = 0.0

    counter = itertools.count()        # tie-breaker so the heap never compares nodes
    heap = [(0.0, next(counter), source)]
    visited = set()

    while heap:
        d_u, _, u = heapq.heappop(heap)
        if u in visited:               # stale entry left behind by a later improvement
            continue
        visited.add(u)

        relaxed = []
        for v, w in graph.neighbors(u):
            candidate = d_u + w
            if candidate < dist[v]:
                relaxed.append({"node": v, "old": dist[v], "new": candidate})
                dist[v] = candidate
                parent[v] = u
                heapq.heappush(heap, (candidate, next(counter), v))

        if trace is not None:
            trace.append({"step": len(trace) + 1, "node": u,
                          "distance": d_u, "relaxed": relaxed})

    return dist, parent


def multi_source_dijkstra(graph: Graph, sources: Iterable[Node]
                          ) -> Tuple[Distances, Parents, Dict[Node, Optional[Node]]]:
    """Distance from every vertex to its *nearest* source.

    This is the same as running Dijkstra from an imaginary super-source joined
    to every real source by a zero-weight edge. Every source starts in the heap
    at distance 0, so one run answers "how far is the nearest clinic?" for
    every town at once. Running Dijkstra separately from each clinic would
    instead cost O(|sources| (V + E) log V).

    Time: O((V + E) log V).

    Returns:
        (dist, parent, origin). ``origin[v]`` is the source nearest to v,
        or None if v cannot reach any source.
    """
    dist: Distances = {u: INF for u in graph.nodes()}
    parent: Parents = {u: None for u in graph.nodes()}
    origin: Dict[Node, Optional[Node]] = {u: None for u in graph.nodes()}

    counter = itertools.count()
    heap = []
    for s in sources:
        if s not in graph:
            raise KeyError(f"unknown source vertex {s!r}")
        if dist[s] > 0.0:
            dist[s] = 0.0
            origin[s] = s
            heap.append((0.0, next(counter), s))
    heapq.heapify(heap)

    visited = set()
    while heap:
        d_u, _, u = heapq.heappop(heap)
        if u in visited:
            continue
        visited.add(u)
        for v, w in graph.neighbors(u):
            candidate = d_u + w
            if candidate < dist[v]:
                dist[v] = candidate
                parent[v] = u
                origin[v] = origin[u]
                heapq.heappush(heap, (candidate, next(counter), v))

    return dist, parent, origin


def reconstruct_path(parent: Parents, target: Node) -> List[Node]:
    """Follow parent pointers from ``target`` back to its source. O(path length).

    The caller should check that ``target`` is reachable (finite distance)
    first. For an unreachable target this returns just ``[target]``.
    """
    path = []
    node: Optional[Node] = target
    while node is not None:
        path.append(node)
        node = parent[node]
    path.reverse()
    return path


def floyd_warshall(graph: Graph) -> Dict[Node, Distances]:
    """All-pairs shortest paths by dynamic programming.

    Recurrence: d_k[i][j] = min(d_{k-1}[i][j], d_{k-1}[i][k] + d_{k-1}[k][j]),
    where d_k only allows vertices 1..k as intermediate stops.

    Time: O(V^3). Space: O(V^2).

    The project uses it as an independent check on Dijkstra in the tests,
    and in the runtime experiment as the slower all-pairs alternative to
    running Dijkstra once from every vertex.
    """
    nodes = graph.nodes()
    index = {u: i for i, u in enumerate(nodes)}
    n = len(nodes)

    d = [[INF] * n for _ in range(n)]
    for i in range(n):
        d[i][i] = 0.0
    for u, v, w in graph.edges():
        i, j = index[u], index[v]
        if w < d[i][j]:
            d[i][j] = w
            d[j][i] = w

    for k in range(n):
        row_k = d[k]
        for i in range(n):
            d_ik = d[i][k]
            if d_ik == INF:
                continue
            row_i = d[i]
            for j in range(n):
                candidate = d_ik + row_k[j]
                if candidate < row_i[j]:
                    row_i[j] = candidate

    return {u: {v: d[index[u]][index[v]] for v in nodes} for u in nodes}
