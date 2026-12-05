# CareAccess: Healthcare Affordability and Access Planner

CMPSC 463 (Design and Analysis of Algorithms) capstone project.

CareAccess is a web application that uses graph algorithms to answer two questions
about healthcare affordability and access in a region:

1. **Find care (patient view).** For a patient's town, insurance type and value of
   travel time, which clinic is the cheapest *overall*: visit fee plus the cost of
   getting there and back? The nearest clinic is often not the cheapest one.
2. **Plan new clinics (planner view).** Given a budget of *k* new clinics, where
   should they open so that the worst-off town is as close to care as possible?

| Team member | Role |
|---|---|
| _Name 1_ | _e.g. patient view (Dijkstra, cost model, QuickSort), Simulation A_ |
| _Name 2_ | _e.g. planner view (k-center, k-median, brute force), Simulations B-D_ |

Demo video: _add link here_
Report: [`report/CMPSC463_Healthcare_Affordability_Report.docx`](report/CMPSC463_Healthcare_Affordability_Report.docx)

---

## Run it

Only Python 3.8+ is needed. There are no packages to install.

**In PyCharm:** open the project, right-click `main.py` and choose **Run 'main'**.
A browser tab opens at <http://127.0.0.1:8000/>. Stop the server with the red Stop button.

**From a terminal:**

```bash
python main.py              # starts the server and opens the browser
python main.py --port 8080  # if port 8000 is busy (the app also tries the next free port)
```

### What's in the app

| Tab | What it does |
|---|---|
| Find care | Pick a home town, insurance and value of travel time. The highway-sign panel shows the cheapest clinic overall; the map draws its route (green) next to the route to the nearest clinic (dashed). Click any town on the map to make it the patient's home. |
| Plan new clinics | Choose *k*, a method and the travel time that counts as "good access". The map shades every town by minutes to the nearest clinic, now and with the new clinics. |
| Experiments | Interactive charts of simulations A-D (run `experiments/run_experiments.py` to refresh them). |
| Verify algorithms | Runs the code on the two hand-traced toy examples from the report and checks all 14 answers. |

Use the **Region** menu to switch between the default region (120 towns), a small region
(18 towns, where brute force is fast enough), a large region (300 towns) and the two
toy examples. Any seed generates a new random region.

---

## Algorithms

| Algorithm | Where | Used for | Time |
|---|---|---|---|
| Dijkstra (binary heap, lazy deletion) | `algorithms/shortest_paths.py` | travel time from a patient's home to every clinic | O((V+E) log V) |
| Multi-source Dijkstra | `algorithms/shortest_paths.py` | each town's distance to its nearest clinic, in one run | O((V+E) log V) |
| Floyd-Warshall | `algorithms/shortest_paths.py` | cross-checking Dijkstra; runtime comparison | O(V^3) |
| Randomized 3-way QuickSort | `algorithms/sorting.py` | ranking clinics by total cost | O(c log c) expected |
| Median of medians (BFPRT) | `algorithms/selection.py` | median travel time in the planner metrics | O(n) worst case |
| Greedy k-center (farthest-first) | `algorithms/facility_location.py` | placing clinics to minimise the worst trip (2-approximation) | O(k (V+E) log V) |
| Greedy k-median | `algorithms/facility_location.py` | placing clinics to minimise the population-weighted average trip | O(n (V+E) log V + k n^2) |
| Brute-force k-center | `algorithms/facility_location.py` | exact optimum on small regions, to measure greedy's ratio | O(C(n,k) n k) |
| Prim's MST (dense) + k-nearest neighbours | `careaccess/generator.py` | building a connected synthetic road network | O(n^2) |

---

## Project structure

```
main.py                      entry point: starts the web server
algorithms/                  pure algorithms, no healthcare-specific code
  graph.py                   weighted undirected graph (adjacency list)
  shortest_paths.py          Dijkstra, multi-source Dijkstra, Floyd-Warshall
  sorting.py                 randomized three-way QuickSort
  selection.py               median of medians (linear-time selection)
  facility_location.py       greedy k-center, greedy k-median, brute force, random
careaccess/                  the healthcare domain
  region.py                  communities, clinics, roads, visit-fee model
  generator.py               seeded synthetic region generator and presets
  toy_examples.py            hand-checkable toy regions with expected answers
  recommender.py             patient view pipeline
  planner.py                 planner view pipeline and access metrics
webapp/
  server.py                  standard-library HTTP server
  api.py                     JSON endpoints used by the page
  static/                    index.html, styles.css, app.js (no frameworks)
experiments/
  run_experiments.py         simulations A-D; writes experiments/results/
  plots.py                   PNG charts for the report (needs matplotlib)
  results/                   CSV tables, summary.json, figures/
tests/                       70 unit and integration tests (unittest)
data/regions/                exported example regions (JSON)
report/                      project report (Word)
```

---

## Tests

```bash
python -m unittest discover -s tests -v
```

In PyCharm: right-click the `tests` folder and choose **Run 'Python tests in tests'**.

The tests include the hand-traced toy examples, Dijkstra against Floyd-Warshall on 40 random
graphs, QuickSort and selection against Python's `sorted`, greedy k-center against brute force on
90 random instances (checking the 2x guarantee), and requests to the running HTTP server.

## Experiments

```bash
python -m experiments.run_experiments           # about 10 seconds
python -m experiments.run_experiments --quick   # smaller sizes
```

Results are written to `experiments/results/` (CSV tables and `summary.json`) and appear in the
app's Experiments tab. If `matplotlib` is installed (`pip install matplotlib`), PNG charts are saved
to `experiments/results/figures/` as well. Runtimes depend on the computer; every other number is
reproducible because all randomness is seeded.

## Data

All regions are **synthetic** and generated from a seed (`careaccess/generator.py`), because
real patient-level prices and travel data are not public. The fee ranges for each clinic type are
illustrative modelling assumptions, not real prices. Export a region with:

```bash
python -m careaccess.generator --preset default --seed 463
```
