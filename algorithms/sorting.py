"""Randomized three-way QuickSort.

The patient view uses it to rank clinics from cheapest to most expensive
total cost.

Why three-way partitioning? Many clinics can have the same fee (for
example several $0 Medicaid copays). Classic two-way QuickSort degrades
toward O(n^2) when there are many equal keys. Three-way (Dutch national
flag) partitioning puts every key equal to the pivot in a middle block
that is never recursed into.
"""
from __future__ import annotations

import random
from typing import Any, Callable, Iterable, List, Optional, TypeVar

T = TypeVar("T")


def quicksort(items: Iterable[T], key: Optional[Callable[[T], Any]] = None,
              rng: Optional[random.Random] = None) -> List[T]:
    """Return a new list with ``items`` sorted by ``key`` in ascending order.

    Algorithm:
        1. Choose a pivot uniformly at random from a[lo..hi].
        2. Partition into  < pivot | == pivot | > pivot  in one pass.
        3. Recurse on the smaller outer part and loop on the larger one, so
           the recursion depth stays O(log n) even in a bad case.

    Time:  expected O(n log n) for any input, because the random pivot makes
           a bad split unlikely. Worst case O(n^2), with vanishing probability.
    Space: O(n) for the output copy plus O(log n) stack.

    QuickSort is not stable. Callers that need a deterministic order for
    ties should put a tie-breaker (such as an id) in the key.

    Args:
        items: values to sort (not modified).
        key: function mapping an item to a comparable key (default: identity).
        rng: random source for pivots. A fixed seed keeps runs reproducible.
    """
    data = list(items)
    keys = [key(x) for x in data] if key is not None else list(data)
    _quicksort(data, keys, 0, len(data) - 1, rng or random.Random(0))
    return data


def _quicksort(a: List[Any], k: List[Any], lo: int, hi: int, rng: random.Random) -> None:
    """Sort a[lo..hi] in place, keeping the parallel key list k aligned with a."""
    while lo < hi:
        pivot = k[rng.randint(lo, hi)]

        # Invariant: k[lo:lt] < pivot, k[lt:i] == pivot, k[gt+1:hi+1] > pivot.
        lt, i, gt = lo, lo, hi
        while i <= gt:
            if k[i] < pivot:
                _swap(a, k, lt, i)
                lt += 1
                i += 1
            elif pivot < k[i]:
                _swap(a, k, i, gt)
                gt -= 1
            else:
                i += 1

        # Recurse into the smaller side and loop on the larger side.
        if (lt - lo) < (hi - gt):
            _quicksort(a, k, lo, lt - 1, rng)
            lo = gt + 1
        else:
            _quicksort(a, k, gt + 1, hi, rng)
            hi = lt - 1


def _swap(a: List[Any], k: List[Any], i: int, j: int) -> None:
    a[i], a[j] = a[j], a[i]
    k[i], k[j] = k[j], k[i]
