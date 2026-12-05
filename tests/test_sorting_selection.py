"""Tests for randomized QuickSort and median-of-medians selection."""
import random
import unittest

from algorithms.selection import median, select
from algorithms.sorting import quicksort


class TestQuickSort(unittest.TestCase):
    def test_matches_builtin_sorted_on_random_lists(self):
        rng = random.Random(1)
        for _ in range(200):
            data = [rng.randint(-50, 50) for _ in range(rng.randint(0, 60))]
            self.assertEqual(quicksort(data), sorted(data))

    def test_many_duplicates(self):
        data = [3] * 500 + [1] * 500 + [2] * 500
        self.assertEqual(quicksort(data), sorted(data))

    def test_already_sorted_and_reversed(self):
        data = list(range(2000))
        self.assertEqual(quicksort(data), data)
        self.assertEqual(quicksort(data[::-1]), data)

    def test_key_function_and_input_not_modified(self):
        words = ["pear", "fig", "banana", "kiwis"]
        original = list(words)
        self.assertEqual(quicksort(words, key=len), ["fig", "pear", "kiwis", "banana"])
        self.assertEqual(words, original)

    def test_tuple_keys_break_ties(self):
        items = [("b", 2.0), ("a", 2.0), ("c", 1.0)]
        result = quicksort(items, key=lambda t: (t[1], t[0]))
        self.assertEqual(result, [("c", 1.0), ("a", 2.0), ("b", 2.0)])

    def test_empty_and_single(self):
        self.assertEqual(quicksort([]), [])
        self.assertEqual(quicksort([5]), [5])


class TestSelection(unittest.TestCase):
    def test_every_rank_matches_sorting(self):
        rng = random.Random(5)
        for _ in range(60):
            data = [rng.uniform(0, 100) for _ in range(rng.randint(1, 80))]
            ordered = sorted(data)
            for k in range(len(data)):
                self.assertEqual(select(data, k), ordered[k])

    def test_duplicates(self):
        data = [7, 7, 7, 1, 1, 9, 9, 9, 9, 3]
        ordered = sorted(data)
        for k in range(len(data)):
            self.assertEqual(select(data, k), ordered[k])

    def test_median_odd_and_even(self):
        self.assertEqual(median([5, 1, 3]), 3)
        self.assertEqual(median([4, 1, 3, 2]), 2.5)

    def test_invalid_rank(self):
        with self.assertRaises(IndexError):
            select([1, 2, 3], 3)
        with self.assertRaises(ValueError):
            median([])


if __name__ == "__main__":
    unittest.main()
