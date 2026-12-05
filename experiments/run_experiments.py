"""Run every experiment in report section 6 and save the results.

    python -m experiments.run_experiments          full run (about a minute)
    python -m experiments.run_experiments --quick  smaller sizes, for a fast check

Outputs go to experiments/results/:
    sim_*.csv      raw tables, one per experiment
    summary.json   everything the web app's Experiments tab and the report use
    figures/*.png  charts (only if matplotlib is installed: pip install matplotlib)

Simulations
-----------
A  Patient affordability: 5,000 synthetic patients, nearest vs cheapest clinic,
   by insurance type and urban/rural, plus sensitivity to the value of time.
B  Clinic placement quality: greedy k-center vs greedy k-median vs random as k
   grows, and greedy's measured approximation ratio against brute force on
   100 random small regions.
C  Runtime scaling: Dijkstra vs graph size, Floyd-Warshall vs repeated
   Dijkstra, and brute force vs greedy as k grows.
D  Before/after: open 5 community health centers at the greedy sites and
   re-run the patient simulation.

All randomness is seeded, so results are reproducible. Runtimes depend on
the computer.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import platform
import random
import sys
import time
from datetime import datetime
from pathlib import Path
from statistics import mean
from typing import Dict, Iterable, List, Sequence

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:                      # allow "python experiments/run_experiments.py"
    sys.path.insert(0, str(ROOT))

from algorithms.facility_location import (brute_force_k_center, facility_distances,  # noqa: E402
                                          greedy_k_center, greedy_k_median, random_placement)
from algorithms.selection import median                                               # noqa: E402
from algorithms.shortest_paths import dijkstra, floyd_warshall                         # noqa: E402
from careaccess.generator import DEFAULT_SEED, build_preset, generate_region           # noqa: E402
from careaccess.planner import access_metrics                                          # noqa: E402
from careaccess.recommender import nearest_option, rank_options, score_clinics         # noqa: E402
from careaccess.region import INSURANCE_TYPES, Clinic, Region, Road                    # noqa: E402

RESULTS_DIR = ROOT / "experiments" / "results"
TIME_VALUE = 0.50                    # $ per minute of travel (base case)
THRESHOLD = 30.0                     # "within 30 minutes of care"
NEW_CLINIC_FEES = {"private": 30.0, "medicare": 20.0, "medicaid": 0.0, "uninsured": 30.0}


# ============================================================== helpers
def write_csv(name: str, rows: List[dict]) -> None:
    if not rows:
        return
    path = RESULTS_DIR / name
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def r(x: float, nd: int = 2) -> float:
    return round(float(x), nd)


def timed(fn, *args, repeat: int = 1, **kwargs):
    """Run fn ``repeat`` times; return (last result, mean milliseconds)."""
    start = time.perf_counter()
    result = None
    for _ in range(repeat):
        result = fn(*args, **kwargs)
    return result, (time.perf_counter() - start) * 1000.0 / repeat


# ======================================================= simulation A
def sample_patients(region: Region, n: int, rng: random.Random) -> List[dict]:
    """Patients live in a community chosen by population; insurance by the local mix."""
    homes = rng.choices(region.communities, weights=[c.population for c in region.communities], k=n)
    patients = []
    for c in homes:
        insurance = rng.choices(INSURANCE_TYPES,
                                weights=[c.insurance_mix[t] for t in INSURANCE_TYPES])[0]
        patients.append({"home": c.id, "area": c.area, "insurance": insurance})
    return patients


def distance_cache(region: Region) -> Dict[str, Dict[str, float]]:
    """One Dijkstra run per community: n * O((V + E) log V)."""
    graph = region.build_graph()
    return {c: dijkstra(graph, c)[0] for c in region.community_ids}


def evaluate_patients(region: Region, patients: Sequence[dict], cache: Dict[str, Dict[str, float]],
                      time_value: float) -> List[dict]:
    rows = []
    for i, p in enumerate(patients):
        options, _ = score_clinics(region, cache[p["home"]], p["insurance"], time_value)
        if not options:
            continue
        ranked = rank_options(options)
        best, near = ranked[0], nearest_option(ranked)
        rows.append({
            "patient": i, "home": p["home"], "area": p["area"], "insurance": p["insurance"],
            "nearest": near.clinic_id, "nearest_type": near.clinic_type,
            "nearest_minutes": r(near.minutes, 1), "nearest_total": r(near.total_cost),
            "recommended": best.clinic_id, "recommended_type": best.clinic_type,
            "recommended_minutes": r(best.minutes, 1), "recommended_total": r(best.total_cost),
            "differs": int(best.clinic_id != near.clinic_id),
            "savings": r(near.total_cost - best.total_cost),
            "extra_minutes": r(best.minutes - near.minutes, 1),
        })
    return rows


def summarize_patients(rows: Sequence[dict]) -> dict:
    if not rows:
        return {}
    differ = [x for x in rows if x["differs"]]
    return {
        "patients": len(rows),
        "pct_differ": r(100.0 * len(differ) / len(rows), 1),
        "mean_savings_all": r(mean(x["savings"] for x in rows)),
        "mean_savings_when_differ": r(mean(x["savings"] for x in differ)) if differ else 0.0,
        "median_savings_when_differ": r(median([x["savings"] for x in differ])) if differ else 0.0,
        "mean_extra_minutes_when_differ": r(mean(x["extra_minutes"] for x in differ), 1)
        if differ else 0.0,
        "mean_cost_nearest": r(mean(x["nearest_total"] for x in rows)),
        "mean_cost_recommended": r(mean(x["recommended_total"] for x in rows)),
        "mean_minutes_nearest": r(mean(x["nearest_minutes"] for x in rows), 1),
        "mean_minutes_recommended": r(mean(x["recommended_minutes"] for x in rows), 1),
        "pct_recommended_within_threshold": r(
            100.0 * sum(1 for x in rows if x["recommended_minutes"] <= THRESHOLD) / len(rows), 1),
    }


def sim_a(region: Region, n_patients: int, seed: int) -> dict:
    print(f"[A] Patient affordability: {n_patients} patients ...")
    patients = sample_patients(region, n_patients, random.Random(seed))
    cache = distance_cache(region)
    rows = evaluate_patients(region, patients, cache, TIME_VALUE)
    write_csv("sim_a_patients.csv", rows)

    groups = [{"group": "All patients", **summarize_patients(rows)}]
    for ins in INSURANCE_TYPES:
        groups.append({"group": ins, **summarize_patients([x for x in rows if x["insurance"] == ins])})
    for area in ("urban", "rural"):
        groups.append({"group": area, **summarize_patients([x for x in rows if x["area"] == area])})
    write_csv("sim_a_groups.csv", groups)

    sensitivity = []
    for tv in (0.0, 0.1, 0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0):
        trial = evaluate_patients(region, patients, cache, tv)
        row = {"time_value": tv}
        for label, subset in (("all", trial), ("urban", [x for x in trial if x["area"] == "urban"]),
                              ("rural", [x for x in trial if x["area"] == "rural"])):
            s = summarize_patients(subset)
            row[f"pct_differ_{label}"] = s["pct_differ"]
            row[f"mean_savings_{label}"] = s["mean_savings_all"]
        sensitivity.append(row)
    write_csv("sim_a_sensitivity.csv", sensitivity)

    by_type = {}
    for x in rows:
        by_type[x["recommended_type"]] = by_type.get(x["recommended_type"], 0) + 1
    return {"time_value": TIME_VALUE, "groups": groups, "sensitivity": sensitivity,
            "recommended_type_counts": by_type, "_rows": rows, "_patients": patients}


# ======================================================= simulation B
def sim_b_curve(region: Region, k_max: int, random_trials: int) -> List[dict]:
    """Access metrics as k grows. Greedy choices are nested, so the k-site answer
    is the first k sites of the k_max run."""
    print(f"[B] Placement quality on the default region, k = 0..{k_max} ...")
    graph, towns, clinics = region.build_graph(), region.community_ids, region.clinic_ids
    center = greedy_k_center(graph, towns, clinics, k_max).sites
    med = greedy_k_median(graph, towns, region.populations, clinics, k_max).sites
    rows = []
    for k in range(k_max + 1):
        row = {"k": k}
        for label, sites in (("kcenter", center[:k]), ("kmedian", med[:k])):
            m = access_metrics(region, facility_distances(graph, towns, clinics + sites), THRESHOLD)
            row[f"{label}_max"] = r(m.max_minutes, 1)
            row[f"{label}_avg"] = r(m.avg_minutes, 1)
            row[f"{label}_within"] = r(m.pct_within, 1)
        rand = [access_metrics(region, random_placement(graph, towns, clinics, k,
                                                         random.Random(1000 * k + t)).distance,
                               THRESHOLD) for t in range(random_trials)]
        row["random_max"] = r(mean(m.max_minutes for m in rand), 1)
        row["random_avg"] = r(mean(m.avg_minutes for m in rand), 1)
        row["random_within"] = r(mean(m.pct_within for m in rand), 1)
        rows.append(row)
    write_csv("sim_b_k_curve.csv", rows)
    return rows


def sim_b_ratios(n_regions: int, seed: int) -> dict:
    print(f"[B] Approximation ratio on {n_regions} random small regions (brute force) ...")
    rng = random.Random(seed)
    rows = []
    for trial in range(n_regions):
        region = generate_region(seed=seed + trial, n_communities=rng.randint(12, 20),
                                 n_clinics=rng.randint(1, 3))
        graph, towns, clinics = region.build_graph(), region.community_ids, region.clinic_ids
        for k in (1, 2, 3):
            greedy = greedy_k_center(graph, towns, clinics, k).radius
            optimal = brute_force_k_center(graph, towns, clinics, k).radius
            rand = random_placement(graph, towns, clinics, k, random.Random(trial * 10 + k)).radius
            rows.append({"region_seed": seed + trial, "towns": len(towns), "k": k,
                         "greedy_radius": r(greedy, 1), "optimal_radius": r(optimal, 1),
                         "random_radius": r(rand, 1),
                         "greedy_ratio": r(greedy / optimal if optimal else 1.0, 4),
                         "random_ratio": r(rand / optimal if optimal else 1.0, 4)})
    write_csv("sim_b_ratios.csv", rows)

    ratios = [x["greedy_ratio"] for x in rows]
    edges = [1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2.0]
    histogram = [{"bin": "optimal (1.0)", "count": sum(1 for q in ratios if q <= 1.0 + 1e-9)}]
    for lo, hi in zip(edges, edges[1:]):
        histogram.append({"bin": f"{lo:.1f}-{hi:.1f}",
                          "count": sum(1 for q in ratios if lo + 1e-9 < q <= hi + 1e-9)})
    by_k = []
    for k in (1, 2, 3):
        sub = [x for x in rows if x["k"] == k]
        by_k.append({"k": k, "instances": len(sub),
                     "mean_greedy_ratio": r(mean(x["greedy_ratio"] for x in sub), 3),
                     "max_greedy_ratio": r(max(x["greedy_ratio"] for x in sub), 3),
                     "pct_greedy_optimal": r(100.0 * sum(1 for x in sub
                                                         if x["greedy_ratio"] <= 1 + 1e-9) / len(sub), 1),
                     "mean_random_ratio": r(mean(x["random_ratio"] for x in sub), 3)})
    return {
        "instances": len(rows),
        "mean_ratio": r(mean(ratios), 3),
        "median_ratio": r(median(ratios), 3),
        "max_ratio": r(max(ratios), 3),
        "pct_optimal": r(100.0 * histogram[0]["count"] / len(ratios), 1),
        "mean_random_ratio": r(mean(x["random_ratio"] for x in rows), 3),
        "histogram": histogram,
        "by_k": by_k,
    }


# ======================================================= simulation C
def sim_c(quick: bool) -> dict:
    print("[C] Runtime scaling ...")
    sizes = (50, 100, 200, 400) if quick else (50, 100, 200, 400, 800, 1600)
    dijkstra_rows = []
    for n in sizes:
        region = generate_region(seed=DEFAULT_SEED, n_communities=n, n_clinics=max(2, n // 10))
        graph = region.build_graph()
        sources = random.Random(n).sample(graph.nodes(), 20)
        start = time.perf_counter()
        for s in sources:
            dijkstra(graph, s)
        ms = (time.perf_counter() - start) * 1000.0 / len(sources)
        _, greedy_ms = timed(greedy_k_center, graph, region.community_ids, region.clinic_ids, 5)
        v, e = graph.num_nodes, graph.num_edges
        dijkstra_rows.append({"communities": n, "vertices": v, "edges": e, "dijkstra_ms": r(ms, 3),
                              "ns_per_unit": r(ms * 1e6 / ((v + e) * math.log2(v)), 1),
                              "greedy_k5_ms": r(greedy_ms, 2)})
    write_csv("sim_c_dijkstra.csv", dijkstra_rows)

    allpairs_rows = []
    for n in ((25, 50, 100) if quick else (25, 50, 100, 200, 400)):
        region = generate_region(seed=DEFAULT_SEED, n_communities=n, n_clinics=max(2, n // 10))
        graph = region.build_graph()
        _, fw_ms = timed(floyd_warshall, graph)
        _, dj_ms = timed(lambda g: {u: dijkstra(g, u)[0] for u in g.nodes()}, graph)
        allpairs_rows.append({"vertices": graph.num_nodes, "edges": graph.num_edges,
                              "floyd_warshall_ms": r(fw_ms, 1), "repeated_dijkstra_ms": r(dj_ms, 1)})
    write_csv("sim_c_allpairs.csv", allpairs_rows)

    region = generate_region(seed=DEFAULT_SEED, n_communities=20 if quick else 28, n_clinics=2)
    graph, towns, clinics = region.build_graph(), region.community_ids, region.clinic_ids
    brute_rows = []
    for k in range(1, (4 if quick else 6) + 1):
        brute, bf_ms = timed(brute_force_k_center, graph, towns, clinics, k)
        greedy, g_ms = timed(greedy_k_center, graph, towns, clinics, k, repeat=5)
        brute_rows.append({"k": k, "towns": len(towns), "site_sets": math.comb(len(towns), k),
                           "brute_force_ms": r(bf_ms, 1), "greedy_ms": r(g_ms, 3),
                           "optimal_radius": r(brute.radius, 1), "greedy_radius": r(greedy.radius, 1)})
    write_csv("sim_c_bruteforce.csv", brute_rows)
    return {"dijkstra": dijkstra_rows, "allpairs": allpairs_rows, "bruteforce": brute_rows}


# ======================================================= simulation D
def with_new_clinics(region: Region, sites: Iterable[str], tag: str) -> Region:
    """Copy of ``region`` with a community health center opened in each site."""
    clinics = list(region.clinics)
    roads = list(region.roads)
    for i, site in enumerate(sites, start=1):
        host = region.community(site)
        cid = f"N{tag}{i}"
        clinics.append(Clinic(cid, f"New clinic in {host.name}", "community_health_center",
                              host.x + 0.5, host.y + 0.5, host.id, dict(NEW_CLINIC_FEES), None))
        roads.append(Road(host.id, cid, 1.5, 0.6))
    return Region(f"{region.name} + {tag}", list(region.communities), clinics, roads,
                  region.description, region.seed)


def sim_d(region: Region, patients: List[dict], k: int) -> List[dict]:
    print(f"[D] Before/after: opening {k} community health centers ...")
    graph, towns, clinics = region.build_graph(), region.community_ids, region.clinic_ids
    scenarios = [
        ("Current clinics", region),
        (f"+{k} at greedy k-center sites",
         with_new_clinics(region, greedy_k_center(graph, towns, clinics, k).sites, "C")),
        (f"+{k} at greedy k-median sites",
         with_new_clinics(region, greedy_k_median(graph, towns, region.populations,
                                                  clinics, k).sites, "M")),
    ]
    rows = []
    for label, reg in scenarios:
        access = access_metrics(reg, facility_distances(reg.build_graph(), reg.community_ids,
                                                        reg.clinic_ids), THRESHOLD)
        evaluated = evaluate_patients(reg, patients, distance_cache(reg), TIME_VALUE)
        row = {"scenario": label,
               "worst_minutes": r(access.max_minutes, 1), "avg_minutes": r(access.avg_minutes, 1),
               "median_minutes": r(access.median_minutes, 1),
               "pct_residents_within_30": r(access.pct_within, 1)}
        for group, subset in (("all", evaluated),
                              ("rural", [x for x in evaluated if x["area"] == "rural"]),
                              ("uninsured", [x for x in evaluated if x["insurance"] == "uninsured"])):
            s = summarize_patients(subset)
            row[f"{group}_mean_cost"] = s["mean_cost_recommended"]
            row[f"{group}_mean_minutes"] = s["mean_minutes_recommended"]
        rows.append(row)
    write_csv("sim_d_before_after.csv", rows)
    return rows


# ================================================================ main
def main(argv: List[str] = None) -> dict:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--quick", action="store_true", help="smaller sizes for a fast check")
    args = parser.parse_args(argv)

    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    started = time.perf_counter()
    region = build_preset("default", DEFAULT_SEED)
    graph = region.build_graph()

    a = sim_a(region, 1500 if args.quick else 5000, seed=2026)
    curve = sim_b_curve(region, k_max=10, random_trials=10 if args.quick else 30)
    ratios = sim_b_ratios(30 if args.quick else 100, seed=5000)
    c = sim_c(args.quick)
    d = sim_d(region, a["_patients"], k=5)

    summary = {
        "generated": datetime.now().isoformat(timespec="seconds"),
        "environment": {"python": platform.python_version(), "platform": platform.platform(),
                        "quick": args.quick},
        "region": {"description": region.description, "communities": len(region.communities),
                   "clinics": len(region.clinics), "vertices": graph.num_nodes,
                   "roads": graph.num_edges, "population": region.total_population},
        "settings": {"time_value": TIME_VALUE, "threshold": THRESHOLD,
                     "new_clinic_fees": NEW_CLINIC_FEES},
        "sim_a": {k: v for k, v in a.items() if not k.startswith("_")},
        "sim_b": {"k_curve": curve, "ratios": ratios},
        "sim_c": c,
        "sim_d": d,
    }
    summary["runtime_seconds"] = r(time.perf_counter() - started, 1)
    (RESULTS_DIR / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")

    try:
        from experiments import plots
        written = plots.make_all(summary, RESULTS_DIR / "figures")
        print(f"Charts: {len(written)} PNG files in {RESULTS_DIR / 'figures'}")
    except ImportError:
        print("matplotlib is not installed, so PNG charts were skipped "
              "(the web app draws its own charts).")

    print(f"Done in {summary['runtime_seconds']} s. Results in {RESULTS_DIR}")
    return summary


if __name__ == "__main__":
    main()
