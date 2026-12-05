"""Deterministic linear-time selection (median of medians, BFPRT 1973).

The planner reports the *median* travel time to the nearest clinic. The
median is less affected by a few remote outliers than the mean. Sorting
would cost O(n log n); median of medians finds any order statistic in
O(n) worst-case time.
"""
from __future__ import annotations

from typing import List, Sequence


def select(values: Sequence[float], k: int) -> float:
    """Return the k-th smallest element of ``values`` (k is 0-indexed).

    Algorithm:
        1. Split the input into groups of 5 and find each group's median
           with insertion sort (constant work per group).
        2. Recursively select the median of those ~n/5 medians as the pivot.
        3. Partition into < pivot, == pivot and > pivot, then continue in
           the one part that contains rank k.

    At least 3/10 of the elements are guaranteed to fall on each side of the
    pivot, which gives the recurrence
        T(n) <= T(n/5) + T(7n/10) + O(n),
    and since 1/5 + 7/10 < 1 it solves to T(n) = O(n).

    Raises:
        IndexError: if k is outside 0..len(values)-1.
    """
    n = len(values)
    if not 0 <= k < n:
        raise IndexError(f"rank {k} out of range for {n} values")

    a: List[float] = list(values)
    while True:
        if len(a) <= 5:
            return _insertion_sorted(a)[k]

        groups = [a[i:i + 5] for i in range(0, len(a), 5)]
        medians = [_insertion_sorted(g)[(len(g) - 1) // 2] for g in groups]
        pivot = select(medians, (len(medians) - 1) // 2)

        lows = [x for x in a if x < pivot]
        highs = [x for x in a if x > pivot]
        n_equal = len(a) - len(lows) - len(highs)

        if k < len(lows):
            a = lows
        elif k < len(lows) + n_equal:
            return pivot
        else:
            k -= len(lows) + n_equal
            a = highs


def median(values: Sequence[float]) -> float:
    """Median in O(n): the middle value, or the mean of the two middle values."""
    n = len(values)
    if n == 0:
        raise ValueError("median of an empty sequence")
    if n % 2 == 1:
        return select(values, n // 2)
    return (select(values, n // 2 - 1) + select(values, n // 2)) / 2.0


def _insertion_sorted(group: Sequence[float]) -> List[float]:
    """Insertion sort for tiny groups (at most 5 items, so O(1) work)."""
    out = list(group)
    for i in range(1, len(out)):
        x = out[i]
        j = i - 1
        while j >= 0 and out[j] > x:
            out[j + 1] = out[j]
            j -= 1
        out[j + 1] = x
    return out
