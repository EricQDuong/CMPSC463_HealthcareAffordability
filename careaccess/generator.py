"""Seeded synthetic region generator.

Real patient-level price and travel data is not publicly available. To keep
the experiments reproducible, every region is generated from a random
seed: the same seed always gives the same region.

The generator builds in the access patterns described in the project brief:

* a main city, a small city and scattered rural towns (at most 20 towns,
  so the map stays readable and brute force stays fast);
* most clinics (especially hospitals and free clinics) in urban areas,
  which leaves rural towns with long trips;
* different payment rules per clinic type, so the nearest clinic is often
  not the most affordable one.

Road network: a minimum spanning tree (dense Prim's algorithm, O(n^2))
guarantees that every town is connected. Each town is then also linked to
its 3 nearest neighbours, which adds the extra routes a real road network
has.

Every number in the constants below is an illustrative modelling
assumption, not real-world data.
"""
from __future__ import annotations

import heapq
import math
import random
from typing import Dict, List, Optional, Sequence, Tuple

from careaccess.region import Clinic, Community, Region, Road

# ------------------------------------------------------------------ geography
REGION_MILES = 100.0                              # the region is a 100 x 100 mile square
MAX_TOWNS = 20                                    # every region has at most 20 towns
MIN_SEPARATION = 9.0                              # miles between towns, so map icons never overlap
MAIN_CITY = (56.0, 47.0, 8.0)                     # centre x, centre y, spread (std dev, miles)
SMALL_CITY = (22.0, 76.0, 5.0)
MAIN_CITY_SHARE = 0.30                            # share of communities in each cluster;
SMALL_CITY_SHARE = 0.10                           # the rest are rural towns

ROAD_WINDING = 1.25                               # road miles per straight-line mile
SPEED_MPH = {"urban": 25.0, "mixed": 35.0, "rural": 45.0}
NEAREST_NEIGHBOURS = 3

# --------------------------------------------------------------- demographics
BASE_INSURANCE_MIX = {
    "urban": {"private": 0.55, "medicaid": 0.22, "medicare": 0.15, "uninsured": 0.08},
    "rural": {"private": 0.46, "medicaid": 0.20, "medicare": 0.22, "uninsured": 0.12},
}

# -------------------------------------------------------------------- clinics
CLINIC_TYPE_SHARES = [
    ("hospital_outpatient", 0.20),
    ("urgent_care", 0.30),
    ("community_health_center", 0.35),
    ("free_clinic", 0.15),
]
URBAN_PROBABILITY = {                             # chance a clinic of this type is urban
    "hospital_outpatient": 0.90,
    "urgent_care": 0.80,
    "community_health_center": 0.50,
    "free_clinic": 0.85,
}
FEE_RANGES = {                                    # (low, high) dollars per visit
    "hospital_outpatient": {
        "copays": {"private": (40, 60), "medicare": (30, 45), "medicaid": (0, 8)},
        "self_pay": (220, 320),
    },
    "urgent_care": {
        "copays": {"private": (50, 75), "medicare": (25, 40)},
        "medicaid_if_accepted": (0, 10),          # half of urgent cares take Medicaid
        "self_pay": (130, 180),
    },
    "community_health_center": {
        "copays": {"private": (25, 40), "medicare": (15, 25), "medicaid": (0, 4),
                   "uninsured": (20, 45)},        # uninsured pay a sliding-scale fee
        "self_pay": None,
    },
    "free_clinic": {
        "copays": {"uninsured": (0, 0)},          # uninsured patients only
        "self_pay": None,
    },
}
CLINIC_NAME_SUFFIX = {
    "hospital_outpatient": "General Hospital (Outpatient)",
    "urgent_care": "Urgent Care",
    "community_health_center": "Community Health Center",
    "free_clinic": "Free Clinic",
}

_NAME_PREFIXES = ["Oak", "Maple", "Cedar", "Pine", "Elm", "Birch", "Willow", "Ash", "Spruce",
                  "Hickory", "Walnut", "Chestnut", "Laurel", "Holly", "Aspen", "Juniper",
                  "Poplar", "Sycamore", "Magnolia", "Hazel", "Linden", "Alder", "Cypress",
                  "Rowan", "Briar"]
_NAME_SUFFIXES = ["ton", "ville", "field", "brook", "dale", "wood", "ford", "port", "haven",
                  "ridge", "creek", " Hill", "burg", "view", "mont", "stead", "bury", "crest",
                  " Glen", " Springs"]

# ---------------------------------------------------------------------- presets
PRESETS: Dict[str, dict] = {
    "default": {"label": "Region - 20 towns, 5 clinics", "n_communities": 20, "n_clinics": 5},
    "toy_patient": {"label": "Toy example 1 - patient routing (report)", "toy": True},
    "toy_line": {"label": "Toy example 2 - clinic placement (report)", "toy": True},
}
DEFAULT_SEED = 463


def build_preset(preset: str, seed: int = DEFAULT_SEED) -> Region:
    """Build the region for a named preset. Toy presets ignore the seed."""
    if preset not in PRESETS:
        raise KeyError(f"unknown preset {preset!r}; choose one of {sorted(PRESETS)}")
    if preset == "toy_patient":
        from careaccess.toy_examples import toy_patient_region
        return toy_patient_region()
    if preset == "toy_line":
        from careaccess.toy_examples import toy_line_region
        return toy_line_region()
    spec = PRESETS[preset]
    return generate_region(seed, spec["n_communities"], spec["n_clinics"])


# ------------------------------------------------------------------- generator
def generate_region(seed: int = DEFAULT_SEED, n_communities: int = 20,
                    n_clinics: int = 5) -> Region:
    """Generate a reproducible synthetic region.

    Time: O(n^2) in the number of communities (separation checks, Prim's
    MST and nearest-neighbour search), plus O(m) for m clinics.
    """
    if not 2 <= n_communities <= MAX_TOWNS:
        raise ValueError(f"a region needs between 2 and {MAX_TOWNS} communities")
    rng = random.Random(seed)

    communities = _make_communities(rng, n_communities)
    roads = _make_roads(communities)
    clinics, clinic_roads = _make_clinics(rng, communities, n_clinics)

    total_pop = sum(c.population for c in communities)
    description = (f"Synthetic region (seed {seed}): {n_communities} communities, "
                   f"{len(clinics)} clinics, {total_pop:,} residents.")
    return Region(name=f"Region seed {seed} ({n_communities} towns)",
                  communities=communities, clinics=clinics,
                  roads=roads + clinic_roads, description=description, seed=seed)


# --------------------------------------------------------------- communities
def _make_communities(rng: random.Random, n: int) -> List[Community]:
    n_main = max(1, round(n * MAIN_CITY_SHARE))
    n_small = max(1, round(n * SMALL_CITY_SHARE))
    n_rural = max(0, n - n_main - n_small)
    names = _town_names(rng, n)

    plan: List[Tuple[str, Optional[Tuple[float, float, float]], int]] = [
        ("urban", MAIN_CITY, n_main), ("urban", SMALL_CITY, n_small), ("rural", None, n_rural)]

    points: List[Tuple[float, float]] = []
    communities: List[Community] = []
    for area, cluster, count in plan:
        if count == 0:
            continue
        if cluster is None:
            min_sep = max(MIN_SEPARATION, 0.45 * math.sqrt(REGION_MILES ** 2 / count))
        else:
            cluster_area = math.pi * (2 * cluster[2]) ** 2
            min_sep = max(MIN_SEPARATION, 0.45 * math.sqrt(cluster_area / count))
        for _ in range(count):
            x, y = _sample_point(rng, cluster, points, min_sep)
            points.append((x, y))
            if area == "urban":
                population = int(rng.lognormvariate(9.3, 0.5))      # median ~11,000
            else:
                population = int(rng.lognormvariate(7.0, 0.6))      # median ~1,100
            idx = len(communities)
            communities.append(Community(
                id=f"C{idx + 1:03d}", name=names[idx], x=round(x, 2), y=round(y, 2),
                population=max(population, 150), area=area,
                insurance_mix=_insurance_mix(rng, area)))
    return communities


def _sample_point(rng: random.Random, cluster: Optional[Tuple[float, float, float]],
                  points: Sequence[Tuple[float, float]], min_sep: float,
                  max_tries: int = 300) -> Tuple[float, float]:
    """Rejection-sample a point that keeps ``min_sep`` miles from existing points."""
    lo, hi = 5.0, REGION_MILES - 5.0
    x = y = 0.0
    for _ in range(max_tries):
        if cluster is None:
            x, y = rng.uniform(lo, hi), rng.uniform(lo, hi)
        else:
            cx, cy, sd = cluster
            x = min(hi, max(lo, rng.gauss(cx, sd)))
            y = min(hi, max(lo, rng.gauss(cy, sd)))
        if all((x - px) ** 2 + (y - py) ** 2 >= min_sep ** 2 for px, py in points):
            break
    return x, y


def _insurance_mix(rng: random.Random, area: str) -> Dict[str, float]:
    raw = {k: max(0.02, v + rng.uniform(-0.03, 0.03))
           for k, v in BASE_INSURANCE_MIX[area].items()}
    total = sum(raw.values())
    return {k: round(v / total, 4) for k, v in raw.items()}


def _town_names(rng: random.Random, n: int) -> List[str]:
    combos = [p + s for p in _NAME_PREFIXES for s in _NAME_SUFFIXES]
    rng.shuffle(combos)
    names = combos[:n]
    for i in range(len(names), n):                 # more towns than name combinations
        names.append(f"{combos[i % len(combos)]} {i // len(combos) + 1}")
    return names


# --------------------------------------------------------------------- roads
def _make_roads(communities: List[Community]) -> List[Road]:
    """Minimum spanning tree (connectivity) plus 3-nearest-neighbour links."""
    n = len(communities)
    xs = [c.x for c in communities]
    ys = [c.y for c in communities]

    def straight(i: int, j: int) -> float:
        return math.hypot(xs[i] - xs[j], ys[i] - ys[j])

    pairs = set()

    # Dense Prim's algorithm on the complete Euclidean graph: O(n^2) time, O(n) memory.
    in_tree = [False] * n
    best = [math.inf] * n
    link = [-1] * n
    best[0] = 0.0
    for _ in range(n):
        u = min((i for i in range(n) if not in_tree[i]), key=best.__getitem__)
        in_tree[u] = True
        if link[u] >= 0:
            pairs.add((min(u, link[u]), max(u, link[u])))
        for v in range(n):
            if not in_tree[v]:
                d = straight(u, v)
                if d < best[v]:
                    best[v], link[v] = d, u

    # k-nearest-neighbour links: O(n^2 log k).
    for i in range(n):
        nearest = heapq.nsmallest(NEAREST_NEIGHBOURS, (j for j in range(n) if j != i),
                                  key=lambda j: straight(i, j))
        for j in nearest:
            pairs.add((min(i, j), max(i, j)))

    roads = []
    for i, j in sorted(pairs):
        a, b = communities[i], communities[j]
        if a.area == b.area == "urban":
            speed = SPEED_MPH["urban"]
        elif a.area != b.area:
            speed = SPEED_MPH["mixed"]
        else:
            speed = SPEED_MPH["rural"]
        miles = straight(i, j) * ROAD_WINDING
        roads.append(Road(a.id, b.id, minutes=round(miles / speed * 60.0, 1),
                          miles=round(miles, 2)))
    return roads


# ------------------------------------------------------------------- clinics
def _clinic_type_counts(m: int) -> List[Tuple[str, int]]:
    """Split m clinics across types by the largest-remainder method."""
    exact = [(t, share * m) for t, share in CLINIC_TYPE_SHARES]
    counts = {t: int(x) for t, x in exact}
    leftover = m - sum(counts.values())
    for t, x in sorted(exact, key=lambda tx: tx[1] - int(tx[1]), reverse=True)[:leftover]:
        counts[t] += 1
    return [(t, counts[t]) for t, _ in CLINIC_TYPE_SHARES]


def _make_clinics(rng: random.Random, communities: List[Community],
                  m: int) -> Tuple[List[Clinic], List[Road]]:
    urban = [c for c in communities if c.area == "urban"]
    rural = [c for c in communities if c.area == "rural"] or urban
    used = set()                                   # (host id, type): one clinic of a type per town
    clinics: List[Clinic] = []
    roads: List[Road] = []

    for ctype, count in _clinic_type_counts(m):
        for _ in range(count):
            pool = urban if rng.random() < URBAN_PROBABILITY[ctype] else rural
            candidates = [c for c in pool if (c.id, ctype) not in used] or \
                         [c for c in communities if (c.id, ctype) not in used]
            host = rng.choices(candidates, weights=[c.population for c in candidates])[0]
            used.add((host.id, ctype))

            idx = len(clinics) + 1
            clinic = Clinic(
                id=f"K{idx:02d}", name=f"{host.name} {CLINIC_NAME_SUFFIX[ctype]}", type=ctype,
                x=round(host.x + rng.uniform(-0.8, 0.8), 2),
                y=round(host.y + rng.uniform(-0.8, 0.8), 2),
                host=host.id, copays=_draw_copays(rng, ctype),
                self_pay_price=_draw_self_pay(rng, ctype))
            clinics.append(clinic)

            miles = rng.uniform(0.4, 1.2)          # short access road to the clinic
            roads.append(Road(host.id, clinic.id,
                              minutes=round(miles / SPEED_MPH["urban"] * 60.0, 1),
                              miles=round(miles, 2)))
    return clinics, roads


def _draw_copays(rng: random.Random, ctype: str) -> Dict[str, float]:
    spec = FEE_RANGES[ctype]
    copays = {ins: float(round(rng.uniform(lo, hi))) for ins, (lo, hi) in spec["copays"].items()}
    if "medicaid_if_accepted" in spec and rng.random() < 0.5:
        lo, hi = spec["medicaid_if_accepted"]
        copays["medicaid"] = float(round(rng.uniform(lo, hi)))
    return copays


def _draw_self_pay(rng: random.Random, ctype: str) -> Optional[float]:
    rng_range = FEE_RANGES[ctype]["self_pay"]
    if rng_range is None:
        return None
    lo, hi = rng_range
    return float(5 * round(rng.uniform(lo, hi) / 5))   # cash prices end in 0 or 5


if __name__ == "__main__":                       # python -m careaccess.generator --preset default
    import argparse
    from pathlib import Path

    parser = argparse.ArgumentParser(description="Export a region preset to JSON.")
    parser.add_argument("--preset", default="default", choices=sorted(PRESETS))
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED)
    parser.add_argument("--out", type=Path, default=None)
    args = parser.parse_args()
    region = build_preset(args.preset, args.seed)
    out = args.out or Path("data") / "regions" / f"{args.preset}_seed{args.seed}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    region.save_json(out)
    print(f"Wrote {out}: {region.description}")
