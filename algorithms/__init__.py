"""Pure, domain-independent algorithm implementations.

Nothing in this package knows about clinics or insurance: it only works
with graphs, numbers and lists. The healthcare-specific logic lives in the
``careaccess`` package, which calls into these modules.

Modules
-------
graph             Weighted undirected graph (adjacency list).
shortest_paths    Dijkstra, multi-source Dijkstra, Floyd-Warshall.
sorting           Randomized three-way QuickSort.
selection         Deterministic linear-time selection (median of medians).
facility_location Greedy k-center, greedy k-median, brute-force k-center,
                  random placement baseline.
"""
