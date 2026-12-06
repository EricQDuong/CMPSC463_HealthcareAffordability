"""JSON API behind the web page.

Every endpoint is a plain function ``handler(params) -> dict``, where ``params``
holds the query-string values as strings. Keeping HTTP out of these functions
makes them easy to unit-test (see tests/test_api_server.py).

Endpoints
---------
GET /api/presets      region presets, insurance types, clinic types, planner settings
GET /api/region       communities, clinics and roads of one region
GET /api/recommend    patient view: ranked clinics for one patient
GET /api/plan         planner view: k new clinic sites by greedy and by brute force
GET /api/verify       run both toy examples and compare with hand-computed values
GET /api/experiments  results of experiments/run_experiments.py (if it has been run)
"""
from __future__ import annotations

import json
import math
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, Optional, Tuple

from algorithms.facility_location import brute_force_k_center, greedy_k_center
from algorithms.shortest_paths import dijkstra
from careaccess.generator import DEFAULT_SEED, PRESETS, build_preset
from careaccess.planner import MAX_K, METHOD_LABELS, AccessMetrics, MethodResult, current_access, plan
from careaccess.recommender import ClinicOption, recommend
from careaccess.region import CLINIC_TYPES, INSURANCE_LABELS, INSURANCE_TYPES, Region
from careaccess.toy_examples import (TOY_LINE_EXPECTED, TOY_PATIENT_EXPECTED,
                                     toy_line_region, toy_patient_region)

PROJECT_ROOT = Path(__file__).resolve().parents[1]
EXPERIMENT_SUMMARY = PROJECT_ROOT / "experiments" / "results" / "summary.json"


class ApiError(Exception):
    """A request problem reported to the browser as JSON with an HTTP status."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


# --------------------------------------------------------------- region cache
_cache: Dict[Tuple[str, int], Region] = {}
_cache_lock = threading.Lock()


def get_region(preset: str, seed: int) -> Region:
    """Build (or reuse) the region for a preset and seed. Generation is deterministic."""
    key = (preset, seed if not PRESETS[preset].get("toy") else 0)
    with _cache_lock:
        if key not in _cache:
            _cache[key] = build_preset(preset, seed)
        return _cache[key]


_demo_home_cache: Dict[Tuple[str, int], str] = {}


def demo_home(preset: str, seed: int, reg: Region) -> str:
    """Default patient for the Find care tab: the most populous rural town where,
    for an uninsured patient, the cheapest clinic is not the nearest one but costs
    at most 15 extra minutes. This shows the trade-off the tab is about."""
    if preset == "toy_patient":
        return "H"
    key = (preset, seed)
    with _cache_lock:
        if key in _demo_home_cache:
            return _demo_home_cache[key]
    best = None
    for c in reg.communities:
        if c.area != "rural":
            continue
        rec = recommend(reg, c.id, "uninsured", 0.5)
        trade_off = (rec.recommended is not None and rec.nearest is not None
                     and rec.recommended.clinic_id != rec.nearest.clinic_id
                     and rec.extra_minutes <= 15)
        if trade_off and (best is None or c.population > best.population):
            best = c
    choice = (best or reg.communities[0]).id
    with _cache_lock:
        _demo_home_cache[key] = choice
    return choice


def _region_from_params(params: Dict[str, str]) -> Tuple[str, int, Region]:
    preset = _choice(params, "preset", list(PRESETS), "default")
    seed = _int(params, "seed", DEFAULT_SEED, 0, 10_000_000)
    return preset, seed, get_region(preset, seed)


# ---------------------------------------------------------- parameter parsing
def _choice(params: Dict[str, str], name: str, choices, default: str) -> str:
    value = params.get(name, default)
    if value not in choices:
        raise ApiError(f"'{name}' must be one of: {', '.join(choices)}")
    return value


def _int(params: Dict[str, str], name: str, default: int, lo: int, hi: int) -> int:
    try:
        value = int(params.get(name, default))
    except ValueError:
        raise ApiError(f"'{name}' must be a whole number") from None
    if not lo <= value <= hi:
        raise ApiError(f"'{name}' must be between {lo} and {hi}")
    return value


def _float(params: Dict[str, str], name: str, default: Optional[float],
           lo: float, hi: float) -> Optional[float]:
    raw = params.get(name)
    if raw in (None, "", "none"):
        return default
    try:
        value = float(raw)
    except ValueError:
        raise ApiError(f"'{name}' must be a number") from None
    if not (lo <= value <= hi) or math.isnan(value):
        raise ApiError(f"'{name}' must be between {lo:g} and {hi:g}")
    return value


# ------------------------------------------------------------- serialisation
def json_safe(value: Any) -> Any:
    """Replace inf/NaN (not valid JSON) with None, recursively."""
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {k: json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_safe(v) for v in value]
    return value


def _option_dict(option: Optional[ClinicOption]) -> Optional[dict]:
    if option is None:
        return None
    return {
        "rank": option.rank, "clinic_id": option.clinic_id, "clinic_name": option.clinic_name,
        "clinic_type": option.clinic_type, "type_label": option.type_label,
        "minutes": round(option.minutes, 1), "fee": round(option.fee, 2),
        "payment_mode": option.payment_mode, "travel_cost": round(option.travel_cost, 2),
        "total_cost": round(option.total_cost, 2), "path": option.path,
    }


def _metrics_dict(m: AccessMetrics, region: Region) -> dict:
    return {
        "max_minutes": round(m.max_minutes, 1), "worst_community": m.worst_community,
        "worst_community_name": region.label(m.worst_community),
        "avg_minutes": round(m.avg_minutes, 1), "median_minutes": round(m.median_minutes, 1),
        "pct_within": round(m.pct_within, 1), "communities_beyond": m.communities_beyond,
        "threshold": m.threshold,
    }


# ------------------------------------------------------------------ endpoints
def presets(params: Dict[str, str]) -> dict:
    return {
        "presets": [{"id": k, "label": v["label"], "toy": bool(v.get("toy"))}
                    for k, v in PRESETS.items()],
        "default_seed": DEFAULT_SEED,
        "insurance_types": list(INSURANCE_TYPES),
        "insurance_labels": INSURANCE_LABELS,
        "clinic_types": CLINIC_TYPES,
        "methods": METHOD_LABELS,
        "max_k": MAX_K,
    }


def region(params: Dict[str, str]) -> dict:
    preset, seed, reg = _region_from_params(params)
    data = reg.to_dict()
    for clinic in data["clinics"]:
        clinic["type_label"] = CLINIC_TYPES.get(clinic["type"], clinic["type"])
    xs = [c["x"] for c in data["communities"]] + [k["x"] for k in data["clinics"]]
    ys = [c["y"] for c in data["communities"]] + [k["y"] for k in data["clinics"]]
    graph = reg.build_graph()
    data.update({
        "preset": preset,
        "seed": seed if not PRESETS[preset].get("toy") else None,
        "is_toy": bool(PRESETS[preset].get("toy")),
        "demo_home": demo_home(preset, seed, reg),
        "bounds": {"min_x": min(xs), "max_x": max(xs), "min_y": min(ys), "max_y": max(ys)},
        "stats": {"communities": len(reg.communities), "clinics": len(reg.clinics),
                  "roads": graph.num_edges, "vertices": graph.num_nodes,
                  "population": reg.total_population},
    })
    return data


def recommend_view(params: Dict[str, str]) -> dict:
    preset, _, reg = _region_from_params(params)
    home = params.get("home") or reg.community_ids[0]
    if not reg.has_community(home):
        raise ApiError(f"unknown home community '{home}'")
    insurance = _choice(params, "insurance", INSURANCE_TYPES, "uninsured")
    time_value = _float(params, "time_value", 0.5, 0.0, 10.0)
    max_minutes = _float(params, "max_minutes", None, 1.0, 1000.0)
    is_toy = bool(PRESETS[preset].get("toy"))

    start = time.perf_counter()
    rec = recommend(reg, home, insurance, time_value, max_minutes, include_trace=is_toy)
    runtime_ms = (time.perf_counter() - start) * 1000.0

    same = (rec.recommended is not None and rec.nearest is not None
            and rec.recommended.clinic_id == rec.nearest.clinic_id)
    return json_safe({
        "home": {"id": home, "name": reg.label(home)},
        "insurance": insurance, "insurance_label": INSURANCE_LABELS[insurance],
        "time_value": time_value, "max_minutes": max_minutes,
        "recommended": _option_dict(rec.recommended),
        "nearest": _option_dict(rec.nearest),
        "same_choice": same,
        "savings": round(rec.savings, 2),
        "extra_minutes": round(rec.extra_minutes, 1),
        "options": [_option_dict(o) for o in rec.options],
        "excluded": rec.excluded,
        "trace": rec.trace,
        "runtime_ms": round(runtime_ms, 3),
    })


def _method_dict(m: MethodResult, reg: Region) -> dict:
    step_by_site = {st["site"]: st for st in m.steps}
    sites = []
    for order, site in enumerate(m.sites, start=1):
        step = step_by_site.get(site, {})
        far, after = step.get("farthest_distance"), step.get("radius_after")
        sites.append({"order": order, "id": site, "name": reg.label(site),
                      "farthest_minutes": None if far is None else round(far, 1),
                      "radius_after": None if after is None else round(after, 1)})
    return {
        "method": m.method, "label": m.label, "sites": sites,
        "metrics": _metrics_dict(m.metrics, reg),
        "distance": {c: round(d, 1) for c, d in m.distance.items()},
        "runtime_ms": round(m.runtime_ms, 3),
        "evaluated": m.evaluated,
    }


def plan_view(params: Dict[str, str]) -> dict:
    _, _, reg = _region_from_params(params)
    k = _int(params, "k", 3, 0, MAX_K)
    threshold = _float(params, "threshold", 30.0, 1.0, 600.0)
    try:
        result = plan(reg, k, threshold)
    except ValueError as exc:
        raise ApiError(str(exc)) from None
    return json_safe({
        "k": k, "threshold": threshold,
        "before": _metrics_dict(result.before, reg),
        "distance_before": {c: round(d, 1) for c, d in result.distance_before.items()},
        "greedy": _method_dict(result.greedy, reg),
        "optimal": _method_dict(result.optimal, reg),
        "ratio": round(result.ratio, 3),
        "notes": result.notes,
    })


def _check(name: str, expected: Any, actual: Any) -> dict:
    if isinstance(expected, float) and isinstance(actual, (int, float)):
        passed = math.isclose(expected, actual, rel_tol=1e-9, abs_tol=1e-9)
    else:
        passed = expected == actual
    return {"name": name, "expected": expected, "actual": actual, "passed": passed}


def verify(params: Dict[str, str]) -> dict:
    """Run the real algorithms on both toy regions and compare with the hand answers."""
    # Toy 1: Dijkstra + cost ranking
    exp1 = TOY_PATIENT_EXPECTED
    r1 = toy_patient_region()
    trace: list = []
    dist, _ = dijkstra(r1.build_graph(), exp1["home"], trace=trace)
    rec = recommend(r1, exp1["home"], exp1["insurance"], exp1["time_value"])
    checks1 = [
        _check("Extraction order", exp1["extraction_order"], [s["node"] for s in trace]),
        _check("Shortest travel times", exp1["distances"], dist),
        _check("Total cost at X", exp1["totals"]["X"],
               next(o.total_cost for o in rec.options if o.clinic_id == "X")),
        _check("Total cost at Y", exp1["totals"]["Y"],
               next(o.total_cost for o in rec.options if o.clinic_id == "Y")),
        _check("Nearest clinic", exp1["nearest"], rec.nearest.clinic_id),
        _check("Recommended clinic", exp1["recommended"], rec.recommended.clinic_id),
        _check("Savings vs nearest ($)", exp1["savings"], rec.savings),
    ]

    # Toy 2: greedy k-center vs brute force
    exp2 = TOY_LINE_EXPECTED
    r2 = toy_line_region()
    g2, towns, clinics = r2.build_graph(), r2.community_ids, r2.clinic_ids
    before = current_access(r2)
    greedy = greedy_k_center(g2, towns, clinics, exp2["k"])
    brute = brute_force_k_center(g2, towns, clinics, exp2["k"], record_all=True)
    table = {row["sites"][0]: row["radius"] for row in brute.steps}
    ratio = greedy.radius / brute.radius if brute.radius else 1.0
    checks2 = [
        _check("Travel times before", exp2["distances_before"], before),
        _check("Greedy site", exp2["greedy_sites"], greedy.sites),
        _check("Greedy worst-case minutes", exp2["greedy_radius"], greedy.radius),
        _check("Brute-force table", exp2["single_site_radius"], table),
        _check("Optimal site", exp2["optimal_sites"], brute.sites),
        _check("Optimal worst-case minutes", exp2["optimal_radius"], brute.radius),
        _check("Approximation ratio <= 2", True, ratio <= 2.0),
    ]

    return json_safe({
        "all_passed": all(c["passed"] for c in checks1 + checks2),
        "patient": {
            "trace": trace,
            "options": [_option_dict(o) for o in rec.options],
            "checks": checks1,
        },
        "placement": {
            "distances_before": before,
            "greedy_steps": greedy.steps,
            "brute_force_table": [{"site": row["sites"][0], "radius": row["radius"],
                                   "worst": row["worst_client"]} for row in brute.steps],
            "greedy_radius": greedy.radius, "optimal_radius": brute.radius,
            "optimal_sites": brute.sites, "ratio": ratio,
            "checks": checks2,
        },
    })


def experiments(params: Dict[str, str]) -> dict:
    if not EXPERIMENT_SUMMARY.exists():
        return {"available": False,
                "message": "No results yet. Run  python -m experiments.run_experiments  "
                           "from the project folder, then reload this tab."}
    data = json.loads(EXPERIMENT_SUMMARY.read_text(encoding="utf-8"))
    data["available"] = True
    return data


ROUTES: Dict[str, Callable[[Dict[str, str]], dict]] = {
    "/api/presets": presets,
    "/api/region": region,
    "/api/recommend": recommend_view,
    "/api/plan": plan_view,
    "/api/verify": verify,
    "/api/experiments": experiments,
}
