"""PNG charts for the report (needs matplotlib; the web app draws its own charts).

Style rules: thin marks, hairline solid grid, one y-axis per chart, a legend
whenever there are two or more series, and the same color for the same method
in every chart (greedy k-center blue, greedy k-median orange, random aqua).
"""
from __future__ import annotations

from pathlib import Path
from typing import Dict, List

import matplotlib

matplotlib.use("Agg")                       # render to files, no window needed
import matplotlib.pyplot as plt             # noqa: E402

INK = "#191919"
INK_2 = "#666666"
GRID = "#e7e7e7"
AXIS = "#c2c2c2"
NEUTRAL = "#9a9a9a"
SERIES = {"kcenter": "#257de0", "kmedian": "#f47230", "random": "#00b894",
          "urban": "#257de0", "rural": "#f47230", "single": "#257de0",
          "floyd": "#f47230", "dijkstra": "#257de0", "brute": "#f47230", "greedy": "#257de0"}

plt.rcParams.update({
    "font.family": "sans-serif", "font.size": 10, "text.color": INK,
    "axes.edgecolor": AXIS, "axes.labelcolor": INK_2, "axes.titlesize": 11,
    "axes.titleweight": "bold", "axes.titlecolor": INK, "axes.titlelocation": "left",
    "xtick.color": INK_2, "ytick.color": INK_2, "axes.grid": True, "grid.color": GRID,
    "grid.linewidth": 0.8, "grid.linestyle": "-", "axes.axisbelow": True,
    "axes.spines.top": False, "axes.spines.right": False, "legend.frameon": False,
    "figure.dpi": 150, "savefig.bbox": "tight", "savefig.facecolor": "white",
})


def _line(ax, xs, ys, color, label):
    ax.plot(xs, ys, color=color, linewidth=2, solid_capstyle="round", label=label,
            marker="o", markersize=6, markerfacecolor=color, markeredgecolor="white",
            markeredgewidth=1.5)


def _bar_labels(ax, bars, fmt):
    for b in bars:
        ax.annotate(fmt(b.get_height()), (b.get_x() + b.get_width() / 2, b.get_height()),
                    xytext=(0, 3), textcoords="offset points", ha="center", va="bottom",
                    fontsize=9, color=INK)


def fig_a_groups(summary: dict, out: Path) -> Path:
    groups = {g["group"]: g for g in summary["sim_a"]["groups"]}
    names = ["private", "medicaid", "medicare", "uninsured", "urban", "rural"]
    labels = ["Private", "Medicaid", "Medicare", "Uninsured", "Urban", "Rural"]
    pct = [groups[n]["pct_differ"] for n in names]
    save = [groups[n]["mean_savings_when_differ"] for n in names]

    fig, axes = plt.subplots(1, 2, figsize=(11, 3.6))
    b = axes[0].bar(labels, pct, width=0.55, color=SERIES["single"])
    _bar_labels(axes[0], b, lambda v: f"{v:.0f}%")
    axes[0].set_title("Patients whose cheapest clinic is not the nearest")
    axes[0].set_ylabel("% of patients")
    b = axes[1].bar(labels, save, width=0.55, color=SERIES["single"])
    _bar_labels(axes[1], b, lambda v: f"${v:.0f}")
    axes[1].set_title("Average saving when they differ")
    axes[1].set_ylabel("$ per visit (fee + travel)")
    for ax in axes:
        ax.axvline(3.5, color=AXIS, linewidth=0.8)          # insurance | area
        ax.tick_params(axis="x", length=0, labelsize=8.5)
        ax.grid(axis="x", visible=False)
    fig.tight_layout()
    path = out / "fig_a_groups.png"
    fig.savefig(path)
    plt.close(fig)
    return path


def fig_a_sensitivity(summary: dict, out: Path) -> Path:
    rows = summary["sim_a"]["sensitivity"]
    xs = [x["time_value"] for x in rows]
    fig, ax = plt.subplots(figsize=(6.4, 3.6))
    for key, label in (("urban", "Urban patients"), ("rural", "Rural patients")):
        ys = [x[f"pct_differ_{key}"] for x in rows]
        _line(ax, xs, ys, SERIES[key], label)
        ax.annotate(label, (xs[-1], ys[-1]), xytext=(6, 0), textcoords="offset points",
                    va="center", fontsize=9, color=INK)
    ax.set_title("Cheapest clinic differs from nearest, by value of travel time")
    ax.set_xlabel("Value of travel time ($ per minute)")
    ax.set_ylabel("% of patients")
    ax.set_ylim(bottom=0)
    ax.set_xlim(right=xs[-1] * 1.22)
    ax.legend(loc="upper right")
    path = out / "fig_a_sensitivity.png"
    fig.savefig(path)
    plt.close(fig)
    return path


def fig_b_curve(summary: dict, out: Path) -> Path:
    rows = summary["sim_b"]["k_curve"]
    ks = [x["k"] for x in rows]
    fig, axes = plt.subplots(1, 2, figsize=(10, 3.8))
    series = (("kcenter", "Greedy k-center"), ("kmedian", "Greedy k-median"),
              ("random", "Random (mean)"))
    for key, label in series:
        _line(axes[0], ks, [x[f"{key}_max"] for x in rows], SERIES[key], label)
        _line(axes[1], ks, [x[f"{key}_within"] for x in rows], SERIES[key], label)
    axes[0].set_title("Worst-off community: minutes to nearest clinic")
    axes[0].set_ylabel("minutes")
    axes[1].set_title(f"Residents within {summary['settings']['threshold']:.0f} min of a clinic")
    axes[1].set_ylabel("% of residents")
    for ax in axes:
        ax.set_xlabel("new clinics opened (k)")
        ax.set_xticks(ks)
    axes[0].set_ylim(bottom=0)
    axes[1].legend(loc="lower right")
    fig.tight_layout()
    path = out / "fig_b_k_curve.png"
    fig.savefig(path)
    plt.close(fig)
    return path


def fig_b_ratios(summary: dict, out: Path) -> Path:
    hist = summary["sim_b"]["ratios"]["histogram"]
    fig, ax = plt.subplots(figsize=(7.4, 3.5))
    labels = [h["bin"].replace("optimal (1.0)", "1.0\n(optimal)") for h in hist]
    b = ax.bar(labels, [h["count"] for h in hist], width=0.6, color=SERIES["single"])
    for bar in b:
        if bar.get_height() > 0:
            _bar_labels(ax, [bar], lambda v: f"{v:.0f}")
    ax.set_title("Greedy k-center radius / optimal radius (brute force)")
    ax.set_xlabel("approximation ratio (the guarantee is at most 2.0)")
    ax.set_ylabel("instances")
    ax.tick_params(axis="x", length=0, labelsize=8)
    ax.grid(axis="x", visible=False)
    path = out / "fig_b_ratios.png"
    fig.savefig(path)
    plt.close(fig)
    return path


def fig_c_dijkstra(summary: dict, out: Path) -> Path:
    rows = summary["sim_c"]["dijkstra"]
    xs = [x["vertices"] + x["edges"] for x in rows]
    ys = [x["dijkstra_ms"] for x in rows]
    fig, ax = plt.subplots(figsize=(6.4, 3.6))
    _line(ax, xs, ys, SERIES["dijkstra"], "Dijkstra")
    for x, y, row in zip(xs, ys, rows):
        if row is rows[-1] or row is rows[0]:
            ax.annotate(f"{y:.2f} ms", (x, y), xytext=(-4, 8), textcoords="offset points",
                        ha="right", fontsize=9, color=INK)
    ax.set_title("Dijkstra: time per run grows almost linearly with V + E")
    ax.set_xlabel("graph size V + E")
    ax.set_ylabel("milliseconds per run")
    ax.set_ylim(bottom=0)
    path = out / "fig_c_dijkstra.png"
    fig.savefig(path)
    plt.close(fig)
    return path


def fig_c_allpairs(summary: dict, out: Path) -> Path:
    rows = summary["sim_c"]["allpairs"]
    xs = [x["vertices"] for x in rows]
    fig, ax = plt.subplots(figsize=(6.4, 3.6))
    _line(ax, xs, [x["floyd_warshall_ms"] for x in rows], SERIES["floyd"], "Floyd-Warshall, O(V^3)")
    _line(ax, xs, [x["repeated_dijkstra_ms"] for x in rows], SERIES["dijkstra"],
          "Dijkstra from every vertex, O(V (V+E) log V)")
    ax.set_yscale("log")
    ax.set_title("All-pairs travel times on sparse road networks")
    ax.set_xlabel("vertices V")
    ax.set_ylabel("milliseconds (log scale)")
    ax.legend(loc="upper left")
    path = out / "fig_c_allpairs.png"
    fig.savefig(path)
    plt.close(fig)
    return path


def fig_c_bruteforce(summary: dict, out: Path) -> Path:
    rows = summary["sim_c"]["bruteforce"]
    ks = [x["k"] for x in rows]
    fig, ax = plt.subplots(figsize=(6.4, 3.6))
    _line(ax, ks, [x["brute_force_ms"] for x in rows], SERIES["brute"], "Brute force, O(C(n,k) n k)")
    _line(ax, ks, [x["greedy_ms"] for x in rows], SERIES["greedy"], "Greedy, O(k (V+E) log V)")
    ax.set_yscale("log")
    ax.set_xticks(ks)
    ax.set_title(f"Exact vs greedy placement on {rows[0]['towns']} towns")
    ax.set_xlabel("new clinics (k)")
    ax.set_ylabel("milliseconds (log scale)")
    ax.legend(loc="upper left")
    path = out / "fig_c_bruteforce.png"
    fig.savefig(path)
    plt.close(fig)
    return path


def fig_d_before_after(summary: dict, out: Path) -> Path:
    rows = summary["sim_d"]
    labels = ["Current", "+5 k-center", "+5 k-median"]
    colors = [NEUTRAL, SERIES["kcenter"], SERIES["kmedian"]]
    panels = (("worst_minutes", "Worst-off community (min)", lambda v: f"{v:.0f}"),
              ("avg_minutes", "Average resident (min)", lambda v: f"{v:.1f}"),
              ("rural_mean_cost", "Rural patient's best total ($)", lambda v: f"${v:.0f}"))
    fig, axes = plt.subplots(1, 3, figsize=(10.5, 3.4))
    for ax, (key, title, fmt) in zip(axes, panels):
        b = ax.bar(labels, [x[key] for x in rows], width=0.55, color=colors)
        _bar_labels(ax, b, fmt)
        ax.set_title(title, fontsize=10)
        ax.tick_params(axis="x", length=0, labelsize=8.5)
        ax.grid(axis="x", visible=False)
        ax.margins(y=0.15)
    fig.tight_layout()
    path = out / "fig_d_before_after.png"
    fig.savefig(path)
    plt.close(fig)
    return path


def make_all(summary: dict, out_dir: Path) -> List[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    makers = (fig_a_groups, fig_a_sensitivity, fig_b_curve, fig_b_ratios, fig_c_dijkstra,
              fig_c_allpairs, fig_c_bruteforce, fig_d_before_after)
    return [make(summary, out_dir) for make in makers]
