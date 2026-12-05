"""Weighted undirected graph stored as an adjacency list.

A region's road network is modelled as a graph G = (V, E):

* every community (town) and every clinic is a vertex, and
* every road segment is an undirected edge whose weight is the travel
  time in minutes.

Space usage is O(V + E). Adding a vertex or an edge is O(1), and listing
the neighbours of ``u`` is O(deg(u)).
"""
from __future__ import annotations

from typing import Dict, Hashable, Iterator, List, Tuple

Node = Hashable
Edge = Tuple[Node, Node, float]


class Graph:
    """Undirected graph with non-negative edge weights."""

    def __init__(self) -> None:
        # u -> list of (neighbour, weight). Parallel edges are allowed;
        # shortest-path algorithms simply use the cheaper one.
        self._adj: Dict[Node, List[Tuple[Node, float]]] = {}
        # Every undirected edge stored once, for algorithms that iterate
        # over edges (for example Floyd-Warshall initialisation).
        self._edges: List[Edge] = []

    # ------------------------------------------------------------------ build
    def add_node(self, u: Node) -> None:
        """Add vertex ``u`` if it is not already present. O(1)."""
        if u not in self._adj:
            self._adj[u] = []

    def add_edge(self, u: Node, v: Node, weight: float) -> None:
        """Add the undirected edge {u, v} with the given weight. O(1).

        Raises:
            ValueError: if ``weight`` is negative. Travel times can never be
                negative, and Dijkstra's algorithm requires this.
        """
        if weight < 0:
            raise ValueError(f"edge weight must be non-negative, got {weight}")
        self.add_node(u)
        self.add_node(v)
        self._adj[u].append((v, float(weight)))
        if u != v:
            self._adj[v].append((u, float(weight)))
        self._edges.append((u, v, float(weight)))

    # ----------------------------------------------------------------- query
    def neighbors(self, u: Node) -> List[Tuple[Node, float]]:
        """Return the (neighbour, weight) pairs adjacent to ``u``."""
        return self._adj[u]

    def nodes(self) -> List[Node]:
        """Return all vertices in insertion order."""
        return list(self._adj)

    def edges(self) -> Iterator[Edge]:
        """Iterate over every undirected edge exactly once."""
        return iter(self._edges)

    @property
    def num_nodes(self) -> int:
        return len(self._adj)

    @property
    def num_edges(self) -> int:
        return len(self._edges)

    def __contains__(self, u: object) -> bool:
        return u in self._adj

    def __len__(self) -> int:
        return len(self._adj)

    def __repr__(self) -> str:
        return f"Graph(V={self.num_nodes}, E={self.num_edges})"
