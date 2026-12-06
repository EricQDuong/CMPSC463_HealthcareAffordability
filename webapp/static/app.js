"use strict";
/*
 * CareAccess front end: plain JavaScript, no libraries.
 *
 * The page talks to the Python server through four JSON endpoints:
 *   /api/region     the map (communities, clinics, roads)
 *   /api/recommend  "Find care": Dijkstra + fee model + QuickSort ranking
 *   /api/plan       "Plan new clinics": greedy k-center and brute-force k-center
 *   /api/verify     toy examples checked against hand-computed answers
 *   /api/experiments  simulation results for the Experiments tab
 * Every number shown is computed by the Python algorithms; this file only draws.
 */

/* ================================================================ constants */
const SVG_NS = "http://www.w3.org/2000/svg";

// Clinic types: color plus a letter, so identity never relies on color alone.
const CLINIC_STYLE = {
  hospital_outpatient: { color: "#257de0", letter: "H", ink: "#ffffff" },
  urgent_care: { color: "#f47230", letter: "U", ink: "#ffffff" },
  community_health_center: { color: "#00b894", letter: "C", ink: "#ffffff" },
  free_clinic: { color: "#f2a600", letter: "F", ink: "#0b0b0b" },
};
const SIGN_GREEN = "#0b6b48";
const INK = "#1c2b33";
const INK_2 = "#56666e";
const ROAD = "#c3cfca";
const GRID = "#e7e7e7";
const AXIS = "#c2c2c2";

// Travel time to the nearest clinic: one hue, light (close) to dark (far).
const RAMP = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"];
const RAMP_BREAKS = [10, 20, 30, 45, 60, 90];          // minutes; the last bin is "over 90"

// Same color for the same method in every chart.
const METHOD_COLOR = { greedy: "#257de0", optimal: "#f47230" };
const NEUTRAL = "#9a9a9a";

const INSURANCE_SHORT = { private: "Private", medicaid: "Medicaid", medicare: "Medicare", uninsured: "Uninsured" };
const NO_LIMIT = 190;                                     // max-trip slider value meaning "no limit"

const state = {
  meta: null,
  region: null,
  nodes: new Map(),
  maxPop: 1,
  tab: "patient",
  patient: { result: null, selected: null, requestId: 0, stale: true },
  planner: { result: null, view: "greedy", requestId: 0, stale: true },
  views: { "patient-map": newView(), "planner-map": newView() },   // zoom and pan of each picture map
  zoom: {},                                                         // their zoom controls
  experiments: null,
  verify: null,
};

/* ================================================================== helpers */
const $ = (id) => document.getElementById(id);

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function s(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null) node.setAttribute(key, value);
  }
  return node;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function esc(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const money = (v) => (v === null || v === undefined ? "-" : "$" + Number(v).toFixed(2));
const money0 = (v) => "$" + Math.round(Number(v)).toLocaleString("en-US");
const fmtInt = (v) => Number(v).toLocaleString("en-US");
const mins = (v) => (v === null || v === undefined ? "unreachable" : (Math.round(v * 10) / 10).toString());

function debounce(fn, ms) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

async function api(path, params = {}) {
  const url = new URL(path, window.location.origin);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, value);
  }
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function showError(id, message) {
  const box = $(id);
  box.textContent = message;
  box.hidden = false;
}

function hideError(id) {
  $(id).hidden = true;
}

function regionParams() {
  return { preset: state.region.preset, seed: state.region.seed ?? "" };
}

/* ================================================================== tooltip */
const tooltip = {
  el: null,
  show(evt, html) {
    this.el.innerHTML = html;
    this.el.hidden = false;
    this.move(evt);
  },
  move(evt) {
    const pad = 14;
    const rect = this.el.getBoundingClientRect();
    let left = evt.clientX + pad;
    let top = evt.clientY + pad;
    if (left + rect.width > window.innerWidth - 8) left = evt.clientX - rect.width - pad;
    if (top + rect.height > window.innerHeight - 8) top = evt.clientY - rect.height - pad;
    this.el.style.left = `${left}px`;
    this.el.style.top = `${top}px`;
  },
  hide() {
    this.el.hidden = true;
  },
};

function attachTooltip(node, htmlFn) {
  node.addEventListener("mouseenter", (evt) => tooltip.show(evt, htmlFn()));
  node.addEventListener("mousemove", (evt) => tooltip.move(evt));
  node.addEventListener("mouseleave", () => tooltip.hide());
}

/* ===================================================================== init */
document.addEventListener("DOMContentLoaded", init);

async function init() {
  tooltip.el = $("tooltip");
  syncHeaderHeight();
  window.addEventListener("resize", debounce(() => {
    syncHeaderHeight();
    redrawVisible();
  }, 150));

  try {
    state.meta = await api("/api/presets");
  } catch (err) {
    document.body.prepend(h("div", { class: "alert", role: "alert" },
      `Could not reach the CareAccess server (${err.message}). Start it with "python main.py".`));
    return;
  }

  buildRegionPicker();
  buildPatientControls();
  buildPlannerControls();
  state.zoom = {
    patient: setupMapZoom($("patient-map"), () => { if (state.region) drawPatientMap(); }),
    planner: setupMapZoom($("planner-map"), () => { if (state.planner.result) drawPlannerMap(); }),
  };
  document.querySelectorAll('[role="tab"]').forEach((tab) => {
    tab.addEventListener("click", () => selectTab(tab.dataset.tab));
  });

  const fromHash = window.location.hash.slice(1);
  if (["patient", "planner", "experiments", "verify"].includes(fromHash)) state.tab = fromHash;
  await loadRegion();
  selectTab(state.tab);
}

function syncHeaderHeight() {
  const height = document.querySelector(".masthead").offsetHeight + document.querySelector(".tabs").offsetHeight;
  document.documentElement.style.setProperty("--header-h", `${height}px`);
}

function selectTab(name) {
  state.tab = name;
  history.replaceState(null, "", `#${name}`);
  document.querySelectorAll('[role="tab"]').forEach((tab) => {
    tab.setAttribute("aria-selected", String(tab.dataset.tab === name));
  });
  document.querySelectorAll(".view").forEach((view) => {
    view.hidden = view.id !== `view-${name}`;
  });
  tooltip.hide();
  redrawVisible();
  refreshActiveTab();
}

function redrawVisible() {
  // Map labels are sized in screen pixels, so redraw when the visible size changes.
  if (state.tab === "patient" && state.patient.result) drawPatientMap();
  if (state.tab === "planner" && state.planner.result) drawPlannerMap();
  if (state.tab === "experiments" && state.experiments) renderExperiments();
  if (state.tab === "verify" && state.verify) renderVerify();
}

function refreshActiveTab() {
  if (!state.region) return;
  if (state.tab === "patient" && state.patient.stale) updatePatient();
  if (state.tab === "planner" && state.planner.stale) updatePlanner();
  if (state.tab === "experiments") loadExperiments();
  if (state.tab === "verify") loadVerify();
}

/* =============================================================== region pick */
function buildRegionPicker() {
  const select = $("preset-select");
  for (const preset of state.meta.presets) select.append(h("option", { value: preset.id }, preset.label));
  select.value = "default";
  $("seed-input").value = state.meta.default_seed;
  select.addEventListener("change", () => {
    $("seed-input").disabled = isToy(select.value);
    loadRegion();
  });
  $("region-form").addEventListener("submit", (evt) => {
    evt.preventDefault();
    loadRegion();
  });
}

function isToy(presetId) {
  const preset = state.meta.presets.find((p) => p.id === presetId);
  return Boolean(preset && preset.toy);
}

async function loadRegion() {
  const preset = $("preset-select").value;
  const seed = $("seed-input").value || state.meta.default_seed;
  try {
    const region = await api("/api/region", { preset, seed });
    state.region = region;
    state.nodes = new Map();
    region.communities.forEach((c) => state.nodes.set(c.id, { ...c, kind: "community" }));
    region.clinics.forEach((k) => state.nodes.set(k.id, { ...k, kind: "clinic" }));
    state.maxPop = Math.max(...region.communities.map((c) => c.population));
    $("region-summary").textContent =
      `${region.stats.communities} towns, ${region.stats.clinics} clinics, ` +
      `${region.stats.roads} road segments, ${fmtInt(region.stats.population)} residents`;
    populateHomeSelect();
    configurePlanner();
    for (const view of Object.values(state.views)) resetView(view);      // a new region starts at the whole map
    Object.values(state.zoom).forEach((z) => z.sync());
    state.patient.stale = true;
    state.planner.stale = true;
    state.patient.result = null;
    state.planner.result = null;
    refreshActiveTab();
  } catch (err) {
    showError("patient-error", err.message);
  }
}

/* ================================================================ find care */
function buildPatientControls() {
  const group = $("insurance-group");
  for (const type of state.meta.insurance_types) {
    const button = h("button", { type: "button", "data-value": type, "aria-pressed": String(type === "uninsured") },
      INSURANCE_SHORT[type] || type);
    button.addEventListener("click", () => {
      group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
      updatePatientSoon();
    });
    group.append(button);
  }
  $("home-select").addEventListener("change", updatePatientSoon);
  $("time-value").addEventListener("input", () => { showPatientOutputs(); updatePatientSoon(); });
  $("max-minutes").addEventListener("input", () => { showPatientOutputs(); updatePatientSoon(); });
  $("patient-form").addEventListener("submit", (evt) => evt.preventDefault());
  showPatientOutputs();
}

function showPatientOutputs() {
  const tv = Number($("time-value").value);
  $("time-value-out").textContent = `$${tv.toFixed(2)} per minute ($${Math.round(tv * 60)} per hour)`;
  const mm = Number($("max-minutes").value);
  $("max-minutes-out").textContent = mm >= NO_LIMIT ? "No limit" : `${mm} minutes each way`;
}

function currentInsurance() {
  return $("insurance-group").querySelector('[aria-pressed="true"]').dataset.value;
}

function populateHomeSelect() {
  const select = $("home-select");
  const previous = select.value;
  clear(select);
  const towns = [...state.region.communities].sort((a, b) => a.name.localeCompare(b.name));
  for (const c of towns) {
    select.append(h("option", { value: c.id }, `${c.name} (${c.area}, ${fmtInt(c.population)} people)`));
  }
  const keep = state.nodes.has(previous) && state.nodes.get(previous).kind === "community";
  select.value = keep ? previous : defaultHome();
}

function defaultHome() {
  if (state.region.demo_home) return state.region.demo_home;
  const rural = state.region.communities.filter((c) => c.area === "rural")
    .sort((a, b) => b.population - a.population);
  return (rural[0] || state.region.communities[0]).id;
}

function setHome(id) {
  $("home-select").value = id;
  updatePatient();
}

const updatePatientSoon = debounce(() => updatePatient(), 120);

async function updatePatient() {
  if (!state.region) return;
  const requestId = ++state.patient.requestId;
  const maxMinutes = Number($("max-minutes").value);
  const params = {
    ...regionParams(),
    home: $("home-select").value,
    insurance: currentInsurance(),
    time_value: $("time-value").value,
    max_minutes: maxMinutes >= NO_LIMIT ? "" : maxMinutes,
  };
  $("route-sign").style.opacity = 0.65;
  try {
    const result = await api("/api/recommend", params);
    if (requestId !== state.patient.requestId) return;      // a newer request replaced this one
    state.patient.result = result;
    state.patient.selected = result.recommended ? result.recommended.clinic_id : null;
    state.patient.stale = false;
    hideError("patient-error");
    renderPatient();
  } catch (err) {
    showError("patient-error", err.message);
  } finally {
    $("route-sign").style.opacity = 1;
  }
}

function renderPatient() {
  const r = state.patient.result;
  if (!r) return;
  const sign = $("route-sign");
  if (r.recommended) {
    sign.classList.remove("is-empty");
    $("sign-name").textContent = r.recommended.clinic_name;
    $("sign-minutes").textContent = mins(r.recommended.minutes);
    $("sign-total").textContent = money(r.recommended.total_cost);
    $("sign-detail").textContent =
      `${money(r.recommended.fee)} visit fee (${r.recommended.payment_mode}) plus ` +
      `${money(r.recommended.travel_cost)} for the round trip.`;
  } else {
    sign.classList.add("is-empty");
    $("sign-name").textContent = "No clinic within reach";
    $("sign-minutes").textContent = "-";
    $("sign-total").textContent = "-";
    $("sign-detail").textContent = "Allow a longer trip or pick another insurance type.";
  }

  const compare = $("compare-box");
  clear(compare);
  if (r.recommended && r.nearest) {
    if (r.same_choice) {
      compare.append(h("p", {}, "This is also the nearest clinic that will see this patient, so there is no trade-off."));
    } else {
      compare.append(h("p", {},
        "The nearest clinic is ", h("strong", {}, r.nearest.clinic_name),
        `: ${mins(r.nearest.minutes)} minutes away but ${money(r.nearest.total_cost)} in total. Choosing the cheapest clinic saves `,
        h("strong", {}, money(r.savings)), ` for ${mins(r.extra_minutes)} more minutes each way.`));
    }
  }

  const tbody = $("options-table").querySelector("tbody");
  clear(tbody);
  for (const o of r.options) {
    const style = CLINIC_STYLE[o.clinic_type];
    const row = h("tr", { "data-clinic": o.clinic_id, tabindex: "0", class: o.clinic_id === state.patient.selected ? "is-selected" : null },
      h("td", { class: "num" }, String(o.rank)),
      h("td", {},
        h("span", { class: "type-dot", style: `background:${style.color};color:${style.ink}`, "aria-hidden": "true" }, style.letter),
        o.clinic_name,
        h("span", { class: "sub" }, `${o.type_label}, ${o.payment_mode}${r.nearest && o.clinic_id === r.nearest.clinic_id ? ", nearest" : ""}`)),
      h("td", { class: "num" }, `${mins(o.minutes)} min`),
      h("td", { class: "num" }, money(o.fee)),
      h("td", { class: "num" }, money(o.travel_cost)),
      h("td", { class: "num" }, h("strong", {}, money(o.total_cost))));
    const choose = () => {
      state.patient.selected = o.clinic_id;
      tbody.querySelectorAll("tr").forEach((tr) => tr.classList.toggle("is-selected", tr.dataset.clinic === o.clinic_id));
      drawPatientMap({ animate: true });
    };
    row.addEventListener("click", choose);
    row.addEventListener("keydown", (evt) => { if (evt.key === "Enter" || evt.key === " ") { evt.preventDefault(); choose(); } });
    tbody.append(row);
  }

  $("excluded-note").textContent = r.excluded.length
    ? "Not listed: " + r.excluded.map((e) => `${e.clinic_name} (${e.reason})`).join("; ") + "."
    : "";
  $("patient-runtime").textContent =
    `Computed in ${r.runtime_ms.toFixed(2)} ms: Dijkstra over ${state.region.stats.vertices} vertices and ` +
    `${state.region.stats.roads} roads, then QuickSort of ${r.options.length} clinics by total cost.`;
  drawPatientMap({ animate: true });
}

/* ====================================================================== maps */
// Graph-style drawing helpers. The Verify algorithms tab uses these, so its toy
// examples look exactly like the hand-drawn graphs in the report.
function prepareMap(svg, region, padFraction = 0.05, bottomPx = 0, topPx = 0, view = null) {
  clear(svg);
  const b = region.bounds;
  const width = Math.max(b.max_x - b.min_x, 1);
  const height = Math.max(b.max_y - b.min_y, 1);
  const span = Math.max(width, height);
  const pad = span * padFraction + 3;
  const unit = span / 100;
  // px = map units per screen pixel, so labels and icons keep a readable size.
  // bottomPx keeps a strip of that many screen pixels free for the legend.
  const rect = svg.getBoundingClientRect();
  const vbW = width + 2 * pad;
  const vbH = height + 2 * pad;
  const sized = rect.width > 0 && rect.height > bottomPx + topPx;
  const scale = sized ? Math.min(rect.width / vbW, (rect.height - bottomPx - topPx) / vbH) : 8 / unit;
  let px = 1 / scale;
  // The whole-map view fills the pane, with the region centred in it.
  const fullW = sized ? rect.width * px : vbW;
  const fullH = sized ? rect.height * px : vbH + (bottomPx + topPx) * px;
  const base = {
    x: b.min_x - pad - (fullW - vbW) / 2,
    y: b.min_y - pad - topPx * px - (fullH - vbH - (bottomPx + topPx) * px) / 2,
    w: fullW,
    h: fullH,
  };
  const basePx = px;
  let vb = base;
  if (view && sized) {
    // Zoomed in: show a smaller window of the same map. Icons and labels are
    // drawn in px units, so they grow only a little (ZOOM_GROWTH) as you zoom.
    view.base = base;
    clampView(view);
    vb = viewWindow(view);
    px = basePx / Math.pow(view.zoom, 1 - ZOOM_GROWTH);
  }
  svg.setAttribute("viewBox", `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  const layers = {};
  for (const name of ["roads", "routes", "communities", "clinics", "marks", "labels"]) {
    layers[name] = s("g", { class: name });
    svg.append(layers[name]);
  }
  const pos = new Map();
  region.communities.forEach((c) => pos.set(c.id, { x: c.x, y: c.y }));
  region.clinics.forEach((k) => pos.set(k.id, { x: k.x, y: k.y }));
  return { svg, region, unit, px, basePx, base, layers, pos, animate: false };
}

function drawRoads(ctx, { labels = false } = {}) {
  const { unit, layers } = ctx;
  for (const road of ctx.region.roads) {
    const a = ctx.pos.get(road.u);
    const b = ctx.pos.get(road.v);
    layers.roads.append(s("line", {
      x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: ROAD, "stroke-width": 0.45 * unit, "stroke-linecap": "round",
    }));
    if (labels && road.minutes > 0) {
      layers.labels.append(label((a.x + b.x) / 2, (a.y + b.y) / 2 + 15 * ctx.px, `${road.minutes} min`, ctx,
        { px: 12, weight: 600, color: INK_2 }));
    }
  }
}

function drawRoute(ctx, path, kind) {
  if (!path || path.length < 2) return;
  const points = path.map((id) => ctx.pos.get(id)).map((n) => `${n.x},${n.y}`).join(" ");
  const { unit, layers } = ctx;
  const attrs = kind === "chosen"
    ? { stroke: SIGN_GREEN, "stroke-width": 1.35 * unit }
    : { stroke: INK, "stroke-width": 0.6 * unit, "stroke-dasharray": `${1.6 * unit} ${1.1 * unit}` };
  const line = s("polyline", { points, fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round", ...attrs });
  layers.routes.append(line);
  if (kind === "chosen" && line.getTotalLength) {
    const length = line.getTotalLength();
    if (length > 0) {
      line.style.setProperty("--len", length);
      line.classList.add("route-draw");
    }
  }
}

function label(x, y, text, ctx, { px = 13, weight = 800, color = INK, anchor = "middle" } = {}) {
  const node = s("text", {
    x, y, "font-size": px * ctx.px, "font-weight": weight, fill: color, "text-anchor": anchor,
    stroke: "#ffffff", "stroke-width": 3.5 * ctx.px, "paint-order": "stroke", "stroke-linejoin": "round",
  });
  node.textContent = text;
  return node;
}

function clinicSize(ctx, scale = 1) {
  return Math.max(2.8 * ctx.unit, 18 * ctx.px) * scale;
}

function clinicMarker(clinic, ctx, scale = 1) {
  const style = CLINIC_STYLE[clinic.type] || { color: INK, letter: "?", ink: "#fff" };
  const size = clinicSize(ctx, scale);
  const g = s("g", { transform: `translate(${clinic.x} ${clinic.y})` });
  g.append(s("rect", {
    x: -size / 2, y: -size / 2, width: size, height: size, rx: size * 0.18,
    fill: style.color, stroke: "#ffffff", "stroke-width": 2 * ctx.px,
  }));
  const text = s("text", {
    "font-size": size * 0.66, "font-weight": 800, fill: style.ink, "text-anchor": "middle",
    "dominant-baseline": "central", "pointer-events": "none",
  });
  text.textContent = style.letter;
  g.append(text);
  return g;
}

function clinicTooltip(clinic) {
  const fees = state.meta.insurance_types.map((t) => {
    const fee = clinic.copays[t];
    const text = fee !== undefined ? money(fee) : (clinic.self_pay_price !== null ? `${money(clinic.self_pay_price)} cash` : "not served");
    return `${INSURANCE_SHORT[t]}: ${text}`;
  }).join("<br>");
  return `<strong>${esc(clinic.name)}</strong><span class="muted">${esc(clinic.type_label)}</span><br>${fees}`;
}

/* ============================================================== picture map */
// The Find care and Plan new clinics maps are drawn as a small illustrated
// map: land, a river, fields and trees as scenery; roads; houses for towns;
// clinic buildings marked with their type letter. Scenery is decoration only:
// travel times come from the road network, never from the picture.
const SCENE = {
  land: "#e6efdf", field1: "#dbe8cd", field2: "#ece6cc", water: "#b6d7ea", waterEdge: "#9cc5dd",
  roadEdge: "#b0bab5", road: "#fdfcf8", tree: "#93c08d", treeDark: "#6fa66c", trunk: "#8b6b4e",
  wall: "#fffaf0", roof: "#a4634a", outline: "#4b5960", cityA: "#9eb0bf", cityB: "#c2ced6", window: "#fff3bf",
};
const SLOT_ANGLES = [-38, -142, 38, 142];   // where clinic icons sit around their town, in degrees
const REDUCED_MOTION = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function mulberry32(seed) {                // small seeded random generator, so scenery is stable
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function segmentDistance(x, y, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2));
  return Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
}

function bezierPoints(p, n) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push([
      u * u * u * p[0][0] + 3 * u * u * t * p[1][0] + 3 * u * t * t * p[2][0] + t * t * t * p[3][0],
      u * u * u * p[0][1] + 3 * u * u * t * p[1][1] + 3 * u * t * t * p[2][1] + t * t * t * p[3][1],
    ]);
  }
  return out;
}

function prepareScene(svg, region, { animate = false } = {}) {
  const view = state.views[svg.id] || null;
  const ctx = prepareMap(svg, region, 0.06, region.is_toy ? 0 : 100, region.is_toy ? 0 : 44, view);
  ctx.animate = animate && !REDUCED_MOTION;
  const vb = ctx.base;

  // Scenery is drawn for the whole-map view and kept while zooming, so the
  // trees and the river stay put and grow with the map like a real zoom.
  const key = `${region.preset}|${region.seed}|${vb.x.toFixed(3)}|${vb.y.toFixed(3)}|${vb.w.toFixed(3)}|${vb.h.toFixed(3)}`;
  if (view && view.scene && view.scene.key === key) {
    ctx.layers.scene = view.scene.node;
  } else {
    ctx.layers.scene = s("g", { class: "scene", "aria-hidden": "true" });
    ctx.layers.scene.append(s("rect", {
      x: vb.x - vb.w, y: vb.y - vb.h, width: vb.w * 3, height: vb.h * 3, fill: SCENE.land,
    }));
    if (!region.is_toy) {
      const whole = { ...ctx, px: ctx.basePx, vb, slots: new Map(), pos: new Map(ctx.pos) };
      for (const k of region.clinics) whole.pos.set(k.id, slotPosition(whole, k.host));
      drawScenery(whole);
    }
    if (view) view.scene = { key, node: ctx.layers.scene };
  }
  svg.insertBefore(ctx.layers.scene, ctx.layers.roads);

  ctx.slots = new Map();
  if (!region.is_toy) {
    // Clinic data sit about a mile from their town, which would overlap the town's
    // icon, so each clinic is drawn in a fixed slot beside its town.
    for (const k of region.clinics) ctx.pos.set(k.id, slotPosition(ctx, k.host));
  }
  return ctx;
}

function slotPosition(ctx, townId) {
  const town = ctx.pos.get(townId);
  const used = ctx.slots.get(townId) || 0;
  ctx.slots.set(townId, used + 1);
  const angle = (SLOT_ANGLES[used % SLOT_ANGLES.length] * Math.PI) / 180;
  const dist = 31 * ctx.px;
  return { x: town.x + Math.cos(angle) * dist, y: town.y + Math.sin(angle) * dist };
}

function drawScenery(ctx) {
  const { region, vb, px, layers } = ctx;
  const rng = mulberry32(((region.seed || 7) * 2654435761) >>> 0);
  const sites = [...ctx.pos.values()];
  const segments = region.roads.map((r) => [ctx.pos.get(r.u), ctx.pos.get(r.v)]);
  const nearSite = (x, y, d) => sites.some((p) => Math.hypot(p.x - x, p.y - y) < d);
  const nearRoad = (x, y, d) => segments.some(([a, b]) => segmentDistance(x, y, a, b) < d);

  // River: try gentle curves across the map and keep the one farthest from every town.
  let best = null;
  for (let i = 0; i < 40; i++) {
    const vertical = rng() < 0.5;
    const along = (f) => (vertical ? [vb.x + f * vb.w, 0] : [0, vb.y + f * vb.h]);
    const a = 0.15 + 0.7 * rng();
    const b = 0.15 + 0.7 * rng();
    const sway = () => (rng() - 0.5) * 0.6;
    const pts = vertical
      ? [[along(a)[0], vb.y - 10 * px], [along(a + sway())[0], vb.y + vb.h / 3],
        [along(b + sway())[0], vb.y + (2 * vb.h) / 3], [along(b)[0], vb.y + vb.h + 10 * px]]
      : [[vb.x - 10 * px, along(a)[1]], [vb.x + vb.w / 3, along(a + sway())[1]],
        [vb.x + (2 * vb.w) / 3, along(b + sway())[1]], [vb.x + vb.w + 10 * px, along(b)[1]]];
    const samples = bezierPoints(pts, 40);
    const score = Math.min(...samples.map(([x, y]) => Math.min(...sites.map((p) => Math.hypot(p.x - x, p.y - y)))));
    if (!best || score > best.score) best = { pts, score, samples };
  }
  const d = `M${best.pts[0]} C${best.pts[1]} ${best.pts[2]} ${best.pts[3]}`;
  layers.scene.append(s("path", { d, fill: "none", stroke: SCENE.waterEdge, "stroke-width": 15 * px, "stroke-linecap": "round" }));
  layers.scene.append(s("path", { d, fill: "none", stroke: SCENE.water, "stroke-width": 10 * px, "stroke-linecap": "round" }));
  const river = bezierPoints(best.pts, 80);
  const nearRiver = (x, y, dd) => river.some(([rx, ry]) => Math.hypot(rx - x, ry - y) < dd);
  const randomPoint = () => [vb.x + rng() * vb.w, vb.y + rng() * vb.h];

  // Farm fields in open country.
  let fields = 0;
  for (let i = 0; i < 300 && fields < 8; i++) {
    const [x, y] = randomPoint();
    if (nearSite(x, y, 62 * px) || nearRoad(x, y, 26 * px) || nearRiver(x, y, 34 * px)) continue;
    const w = (40 + rng() * 34) * px;
    const hgt = (26 + rng() * 18) * px;
    const angle = (rng() - 0.5) * 50;
    const g = s("g", { transform: `rotate(${angle.toFixed(1)} ${x} ${y})` });
    g.append(s("rect", { x: x - w / 2, y: y - hgt / 2, width: w, height: hgt, rx: 4 * px, fill: rng() < 0.5 ? SCENE.field1 : SCENE.field2 }));
    for (let r = 1; r < 4; r++) {
      const yy = y - hgt / 2 + (r * hgt) / 4;
      g.append(s("line", { x1: x - w / 2 + 4 * px, x2: x + w / 2 - 4 * px, y1: yy, y2: yy, stroke: "#ffffff", "stroke-opacity": 0.45, "stroke-width": 1.2 * px }));
    }
    layers.scene.append(g);
    fields += 1;
  }

  // Groves of trees.
  const trees = [];
  const okForTree = (x, y) => !nearSite(x, y, 34 * px) && !nearRoad(x, y, 11 * px) && !nearRiver(x, y, 13 * px)
    && !trees.some((t) => Math.hypot(t.x - x, t.y - y) < 11 * px);
  for (let g = 0, tries = 0; g < 10 && tries < 400; tries++) {
    const [cx, cy] = randomPoint();
    if (!okForTree(cx, cy)) continue;
    g += 1;
    const count = 5 + Math.floor(rng() * 8);
    for (let i = 0; i < count * 4 && count > 0; i++) {
      const x = cx + (rng() - 0.5) * 70 * px;
      const y = cy + (rng() - 0.5) * 50 * px;
      if (okForTree(x, y)) trees.push({ x, y, r: (5 + rng() * 2.5) * px, dark: rng() < 0.4 });
    }
  }
  trees.sort((a, b) => a.y - b.y);
  for (const t of trees) {
    layers.scene.append(s("rect", { x: t.x - 1.2 * px, y: t.y, width: 2.4 * px, height: 5 * px, fill: SCENE.trunk }));
    layers.scene.append(s("circle", { cx: t.x, cy: t.y - t.r * 0.35, r: t.r, fill: t.dark ? SCENE.treeDark : SCENE.tree }));
  }
}

function drawRoadNetwork(ctx, { labels = false } = {}) {
  const { px, layers } = ctx;
  const casing = s("g");
  const top = s("g");
  layers.roads.append(casing, top);
  for (const road of ctx.region.roads) {
    const a = ctx.pos.get(road.u);
    const b = ctx.pos.get(road.v);
    const access = state.nodes.get(road.u).kind === "clinic" || state.nodes.get(road.v).kind === "clinic";
    const w = access ? 3 : 5;
    const line = { x1: a.x, y1: a.y, x2: b.x, y2: b.y, "stroke-linecap": "round" };
    casing.append(s("line", { ...line, stroke: SCENE.roadEdge, "stroke-width": (w + 2.6) * px }));
    top.append(s("line", { ...line, stroke: SCENE.road, "stroke-width": w * px }));
    if (labels && road.minutes > 0) {
      layers.labels.append(label((a.x + b.x) / 2, (a.y + b.y) / 2 + 16 * px, `${road.minutes} min`, ctx,
        { px: 12, weight: 600, color: INK_2 }));
    }
  }
}

function pictureRoute(ctx, path, kind) {
  if (!path || path.length < 2) return null;
  const pts = path.map((id) => ctx.pos.get(id));
  const points = pts.map((n) => `${n.x},${n.y}`).join(" ");
  const { px, layers } = ctx;
  if (kind === "nearest") {
    layers.routes.append(s("polyline", {
      points, fill: "none", stroke: INK, "stroke-width": 2.6 * px, "stroke-linecap": "round",
      "stroke-linejoin": "round", "stroke-dasharray": `${7 * px} ${5 * px}`,
    }));
    return null;
  }
  const line = s("polyline", {
    points, fill: "none", stroke: SIGN_GREEN, "stroke-width": 6 * px, "stroke-linecap": "round", "stroke-linejoin": "round",
  });
  layers.routes.append(line);
  if (ctx.animate && line.getTotalLength) {
    const length = line.getTotalLength();
    if (length > 0) {
      line.style.setProperty("--len", length);
      line.classList.add("route-draw");
    }
  }
  return `M${pts.map((n) => `${n.x},${n.y}`).join(" L")}`;
}

// Icons are drawn in screen pixels around (0, 0); the group scales them to the map.
function iconGroup(x, y, px, scale = 1) {
  return s("g", { transform: `translate(${x} ${y}) scale(${px * scale})` });
}

function drawHouse(g, roof) {
  g.append(s("rect", { x: -8, y: -6, width: 16, height: 12, fill: SCENE.wall, stroke: SCENE.outline, "stroke-width": 1.2 }));
  g.append(s("polygon", { points: "-10.5,-5.5 0,-15 10.5,-5.5", fill: roof, stroke: SCENE.outline, "stroke-width": 1.2, "stroke-linejoin": "round" }));
  g.append(s("rect", { x: -2.2, y: -0.5, width: 4.4, height: 6.5, fill: SCENE.outline }));
  g.append(s("rect", { x: 3, y: -3.5, width: 3.2, height: 3, fill: SCENE.window, stroke: SCENE.outline, "stroke-width": 0.6 }));
}

function drawCity(g) {
  const blocks = [[-14, -12, 9, 18, SCENE.cityA], [-5, -21, 10, 27, SCENE.cityB], [5, -9, 9, 15, SCENE.cityA]];
  for (const [x, y, w, hgt, fill] of blocks) {
    g.append(s("rect", { x, y, width: w, height: hgt, fill, stroke: SCENE.outline, "stroke-width": 1.1 }));
    for (let wy = y + 3; wy < y + hgt - 4; wy += 5) {
      for (let wx = x + 2; wx < x + w - 2; wx += 3.6) {
        g.append(s("rect", { x: wx, y: wy, width: 1.8, height: 2.4, fill: SCENE.window }));
      }
    }
  }
}

function townIcon(c, ctx, { home = false, tint = null } = {}) {
  const p = ctx.pos.get(c.id);
  const g = iconGroup(p.x, p.y, ctx.px);
  if (tint) g.append(s("circle", { cx: 0, cy: -3, r: 19, fill: tint, stroke: "#ffffff", "stroke-width": 2 }));
  if (c.area === "urban" && !home) drawCity(g);
  else drawHouse(g, home ? SIGN_GREEN : SCENE.roof);
  if (home) {                                    // map pin above the patient's home
    g.append(s("path", { d: "M0,-17 C-6,-24 -8,-28 -8,-32 A8,8 0 1 1 8,-32 C8,-28 6,-24 0,-17 Z", fill: SIGN_GREEN, stroke: "#ffffff", "stroke-width": 1.6 }));
    g.append(s("circle", { cx: 0, cy: -32, r: 3.2, fill: "#ffffff" }));
  }
  return g;
}

function clinicIcon(clinic, ctx, { scale = 1, color = null, badge = null, ink = null } = {}) {
  const style = CLINIC_STYLE[clinic.type] || { color: INK, letter: "?", ink: "#fff" };
  const fill = color || style.color;
  const p = ctx.pos.get(clinic.id) || { x: clinic.x, y: clinic.y };
  const g = iconGroup(p.x, p.y, ctx.px, scale);
  g.append(s("rect", { x: -12, y: -11, width: 24, height: 19, fill: "#ffffff", stroke: SCENE.outline, "stroke-width": 1.2 }));
  g.append(s("polygon", { points: "-14,-10.5 0,-20 14,-10.5", fill, stroke: SCENE.outline, "stroke-width": 1.2, "stroke-linejoin": "round" }));
  g.append(s("rect", { x: -2, y: -8.5, width: 4, height: 10, fill }));
  g.append(s("rect", { x: -5, y: -5.5, width: 10, height: 4, fill }));
  g.append(s("rect", { x: -2.6, y: 3, width: 5.2, height: 5, fill: SCENE.outline }));
  g.append(s("circle", { cx: 12, cy: -16, r: 7.5, fill, stroke: "#ffffff", "stroke-width": 1.8 }));
  const t = s("text", { x: 12, y: -15.6, "font-size": 9.5, "font-weight": 800, fill: ink || style.ink, "text-anchor": "middle", "dominant-baseline": "central" });
  t.textContent = badge || style.letter;
  g.append(t);
  return g;
}

function miniIcon(draw, viewBox = "-16 -24 32 34") {
  const svg = s("svg", { width: 22, height: 22, viewBox, "aria-hidden": "true", class: "legend-icon" });
  draw(svg);
  return svg;
}

function legendClinic(type) {
  return miniIcon((svg) => svg.append(clinicIcon({ id: "legend", type, x: 0, y: 0 }, { px: 1, pos: new Map() })));
}

function legendTown(area) {
  return miniIcon((svg) => svg.append(townIcon({ id: "legend", area }, { px: 1, pos: new Map([["legend", { x: 0, y: 4 }]]) })));
}

function clinicLegendItems() {
  return Object.keys(CLINIC_STYLE).map((type) => h("li", {}, legendClinic(type), state.meta.clinic_types[type]));
}

// Places labels so they do not cover each other or the icons: each label tries a
// few positions (below, above, right, left) and takes the first free one.
function makeLabeler(ctx) {
  const boxes = [];
  const free = (b) => !boxes.some((o) => b.x1 < o.x2 && b.x2 > o.x1 && b.y1 < o.y2 && b.y2 > o.y1);
  const boxFor = (x, y, text, px, anchor) => {
    const w = text.length * px * 0.58 * ctx.px;
    const hgt = px * 1.2 * ctx.px;
    const x1 = anchor === "middle" ? x - w / 2 : anchor === "start" ? x : x - w;
    return { x1, x2: x1 + w, y1: y - hgt * 0.8, y2: y + hgt * 0.25 };
  };
  return {
    reserve(x, y, halfW, halfH = halfW) {
      boxes.push({ x1: x - halfW * ctx.px, x2: x + halfW * ctx.px, y1: y - halfH * ctx.px, y2: y + halfH * ctx.px });
    },
    place(candidates, text, opts) {
      const fits = candidates.find((c) => free(boxFor(c.x, c.y, text, opts.px, c.anchor || "middle"))) || candidates[0];
      boxes.push(boxFor(fits.x, fits.y, text, opts.px, fits.anchor || "middle"));
      ctx.layers.labels.append(label(fits.x, fits.y, text, ctx, { ...opts, anchor: fits.anchor || "middle" }));
    },
  };
}

function around(ctx, p, { up = 28, down = 22, side = 18, lift = 4 } = {}) {
  const u = ctx.px;
  return [
    { x: p.x, y: p.y + down * u },
    { x: p.x, y: p.y - up * u },
    { x: p.x + side * u, y: p.y + lift * u, anchor: "start" },
    { x: p.x - side * u, y: p.y + lift * u, anchor: "end" },
  ];
}

function reserveIcons(ctx, labeler) {
  for (const c of state.region.communities) {
    const p = ctx.pos.get(c.id);
    labeler.reserve(p.x, p.y - 4 * ctx.px, 13, 12);
  }
  for (const k of state.region.clinics) {
    const p = ctx.pos.get(k.id);
    labeler.reserve(p.x, p.y - 6 * ctx.px, 15, 14);
  }
}

function townLabels(ctx, labeler, skip = []) {
  for (const c of state.region.communities) {
    if (skip.includes(c.id)) continue;
    labeler.place(around(ctx, ctx.pos.get(c.id)), c.name, { px: 11.5, weight: 600, color: INK_2 });
  }
}

function driveCar(ctx, motionPath) {
  if (!motionPath) return;
  const outer = s("g");
  const car = s("g", { transform: `scale(${ctx.px})` });
  car.append(s("rect", { x: -10, y: -5.5, width: 20, height: 11, rx: 3.5, fill: INK, stroke: "#ffffff", "stroke-width": 1.4 }));
  car.append(s("rect", { x: -3, y: -4, width: 7, height: 8, rx: 1.5, fill: "#cfe6f5" }));
  car.append(s("rect", { x: 6, y: -4.5, width: 2.5, height: 2, fill: "#fff3bf" }));
  car.append(s("rect", { x: 6, y: 2.5, width: 2.5, height: 2, fill: "#fff3bf" }));
  outer.append(car);
  if (!ctx.animate) {
    // No animation (redraws while zooming, or reduced motion): park the car at
    // the clinic, facing along the last stretch of road.
    const pts = motionPath.split(/[ML ]+/).filter(Boolean).map((p) => p.split(",").map(Number));
    const [a, b] = [pts[pts.length - 2], pts[pts.length - 1]];
    const angle = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    outer.setAttribute("transform", `translate(${b[0]} ${b[1]}) rotate(${angle.toFixed(1)})`);
  } else {
    // animateMotion moves the group along the route itself; no transform needed.
    outer.append(s("animateMotion", { path: motionPath, dur: "2.2s", fill: "freeze", rotate: "auto", begin: "0s" }));
  }
  ctx.layers.marks.append(outer);
}

/* ============================================================= zoom and pan */
// Both picture maps can be zoomed with the + / - buttons, the mouse wheel, a
// trackpad or a two-finger pinch, and moved by dragging (or the arrow keys).
// A view is the visible window of the map: zoom 1 shows the whole region.
// Moving only changes the SVG viewBox; zooming redraws the map so icons and
// labels stay readable instead of growing with it.
const MAX_ZOOM = 6;
const ZOOM_STEP = 1.6;          // one click of + or -
const ZOOM_GROWTH = 0.2;        // icons grow as zoom^0.2: a little, so zooming still feels like zooming
const DRAG_START_PX = 4;        // a smaller movement is still a click (towns are clickable)

function newView() {
  return { zoom: 1, cx: null, cy: null, base: null, scene: null };
}

function resetView(view) {
  Object.assign(view, { zoom: 1, cx: null, cy: null, base: null, scene: null });
}

function viewWindow(view) {
  const w = view.base.w / view.zoom;
  const hgt = view.base.h / view.zoom;
  return { x: view.cx - w / 2, y: view.cy - hgt / 2, w, h: hgt };
}

function clampView(view) {
  // Keep the window inside the whole-map view, so the region never slides away.
  const { base } = view;
  const w = base.w / view.zoom;
  const hgt = base.h / view.zoom;
  const cx = view.cx === null ? base.x + base.w / 2 : view.cx;
  const cy = view.cy === null ? base.y + base.h / 2 : view.cy;
  view.cx = Math.min(Math.max(cx, base.x + w / 2), base.x + base.w - w / 2);
  view.cy = Math.min(Math.max(cy, base.y + hgt / 2), base.y + base.h - hgt / 2);
}

function setupMapZoom(svg, redraw) {
  const view = state.views[svg.id];
  const pane = svg.closest(".map-pane");
  const button = (label, text, onClick) => {
    const b = h("button", { type: "button", "aria-label": label, title: label }, text);
    b.addEventListener("click", onClick);
    return b;
  };
  const fitIcon = s("svg", { width: 16, height: 16, viewBox: "0 0 16 16", "aria-hidden": "true" });
  fitIcon.append(s("path", {
    d: "M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4", fill: "none", stroke: "currentColor",
    "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round",
  }));
  const zoomIn = button("Zoom in", "+", () => animateZoom(view.zoom * ZOOM_STEP));
  const zoomOut = button("Zoom out", "−", () => animateZoom(view.zoom / ZOOM_STEP));
  const fit = button("Show the whole map", fitIcon, () => animateZoom(1));
  const level = h("span", { class: "zoom-level", "aria-live": "polite" });
  pane.append(h("div", { class: "zoom-controls", role: "group", "aria-label": "Map zoom" }, zoomIn, level, zoomOut, fit));
  pane.append(h("p", { class: "zoom-hint" }, "Scroll or pinch to zoom, then drag to move."));
  svg.setAttribute("tabindex", "0");
  svg.setAttribute("aria-keyshortcuts", "+ - 0 ArrowUp ArrowDown ArrowLeft ArrowRight");

  let frame = 0;
  let animation = 0;

  const ready = () => Boolean(view.base) && state.region !== null;

  function sync() {
    const zoomed = view.zoom > 1.001;
    zoomIn.disabled = view.zoom >= MAX_ZOOM - 0.001;
    zoomOut.disabled = !zoomed;
    fit.disabled = !zoomed;
    level.textContent = `${Number(view.zoom.toFixed(1))}x`;
    svg.classList.toggle("pannable", zoomed);
    pane.classList.toggle("zoomed", zoomed);
    // Zoomed in, a one-finger drag moves the map; at full view it scrolls the page.
    svg.style.touchAction = zoomed ? "none" : "pan-y";
  }

  function draw(now = false) {
    tooltip.hide();
    if (now) {
      cancelAnimationFrame(frame);
      frame = 0;
      redraw();
      sync();
    } else if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        redraw();
        sync();
      });
    }
  }

  // Screen position (client pixels) to map coordinates, from the current window.
  function toMap(clientX, clientY) {
    const rect = svg.getBoundingClientRect();
    const vb = viewWindow(view);
    return { x: vb.x + ((clientX - rect.left) / rect.width) * vb.w, y: vb.y + ((clientY - rect.top) / rect.height) * vb.h };
  }

  // Zoom to `zoom`, keeping the map point `anchor` at the same spot on screen.
  function zoomAt(zoom, anchor = null, now = false) {
    if (!ready()) return;
    const target = Math.min(Math.max(zoom, 1), MAX_ZOOM);
    if (Math.abs(target - view.zoom) < 1e-6) return;
    const before = viewWindow(view);
    const a = anchor || { x: view.cx, y: view.cy };
    const fx = (a.x - before.x) / before.w;
    const fy = (a.y - before.y) / before.h;
    const w = view.base.w / target;
    const hgt = view.base.h / target;
    view.zoom = target;
    view.cx = a.x - fx * w + w / 2;
    view.cy = a.y - fy * hgt + hgt / 2;
    clampView(view);
    draw(now);
  }

  function animateZoom(target) {
    if (!ready()) return;
    cancelAnimationFrame(animation);
    const from = view.zoom;
    const to = Math.min(Math.max(target, 1), MAX_ZOOM);
    const anchor = { x: view.cx, y: view.cy };          // the middle of the view stays put
    if (REDUCED_MOTION) {
      zoomAt(to, anchor, true);
      return;
    }
    const start = performance.now();
    const step = (time) => {
      const t = Math.min(1, (time - start) / 220);
      const eased = 1 - Math.pow(1 - t, 3);
      zoomAt(Math.exp(Math.log(from) + (Math.log(to) - Math.log(from)) * eased), anchor, true);
      if (t < 1) animation = requestAnimationFrame(step);
    };
    animation = requestAnimationFrame(step);
  }

  // Move the map by a screen distance; no redraw needed, only a new viewBox.
  function panBy(dx, dy) {
    if (!ready() || view.zoom <= 1) return;
    const rect = svg.getBoundingClientRect();
    const vb = viewWindow(view);
    view.cx -= (dx / rect.width) * vb.w;
    view.cy -= (dy / rect.height) * vb.h;
    clampView(view);
    const next = viewWindow(view);
    svg.setAttribute("viewBox", `${next.x} ${next.y} ${next.w} ${next.h}`);
  }

  svg.addEventListener("wheel", (evt) => {
    if (!ready()) return;
    evt.preventDefault();
    const delta = evt.deltaMode === 1 ? evt.deltaY * 16 : evt.deltaY;
    const speed = evt.ctrlKey ? 0.01 : 0.0018;         // ctrl + wheel is a trackpad pinch
    zoomAt(view.zoom * Math.exp(-delta * speed), toMap(evt.clientX, evt.clientY));
  }, { passive: false });

  svg.addEventListener("dblclick", (evt) => {
    if (evt.target.closest(".community")) return;      // double-clicking a town only sets the home
    evt.preventDefault();
    zoomAt(view.zoom * ZOOM_STEP, toMap(evt.clientX, evt.clientY));
  });

  // Dragging and pinching, for mouse, pen and touch alike.
  const pointers = new Map();
  let drag = null;
  let pinch = null;
  let suppressClick = false;

  const pinchState = () => {
    const [a, b] = [...pointers.values()];
    return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };

  svg.addEventListener("pointerdown", (evt) => {
    if (evt.pointerType === "mouse" && evt.button !== 0) return;
    pointers.set(evt.pointerId, { x: evt.clientX, y: evt.clientY });
    if (pointers.size === 1) {
      drag = { id: evt.pointerId, x0: evt.clientX, y0: evt.clientY, x: evt.clientX, y: evt.clientY, moving: false };
    } else if (pointers.size === 2) {
      pinch = pinchState();
      drag = null;
      for (const id of pointers.keys()) {
        try { svg.setPointerCapture(id); } catch (err) { /* pointer already gone */ }
      }
    }
  });

  svg.addEventListener("pointermove", (evt) => {
    if (!pointers.has(evt.pointerId)) return;
    pointers.set(evt.pointerId, { x: evt.clientX, y: evt.clientY });
    if (pinch && pointers.size === 2) {
      const now = pinchState();
      panBy(now.x - pinch.x, now.y - pinch.y);
      zoomAt(view.zoom * (now.dist / pinch.dist), toMap(now.x, now.y));
      pinch = now;
      suppressClick = true;
      return;
    }
    if (!drag || drag.id !== evt.pointerId) return;
    if (!drag.moving) {
      if (view.zoom <= 1 || Math.hypot(evt.clientX - drag.x0, evt.clientY - drag.y0) < DRAG_START_PX) return;
      drag.moving = true;
      svg.setPointerCapture(evt.pointerId);
      svg.classList.add("dragging");
      tooltip.hide();
    }
    panBy(evt.clientX - drag.x, evt.clientY - drag.y);
    drag.x = evt.clientX;
    drag.y = evt.clientY;
  });

  const release = (evt) => {
    if (!pointers.delete(evt.pointerId)) return;
    if (drag && drag.id === evt.pointerId) {
      if (drag.moving) suppressClick = true;
      drag = null;
    }
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 0) svg.classList.remove("dragging");
    if (suppressClick) setTimeout(() => { suppressClick = false; }, 0);
  };
  svg.addEventListener("pointerup", release);
  svg.addEventListener("pointercancel", release);

  // A drag that ends over a town must not also set the patient's home.
  svg.addEventListener("click", (evt) => {
    if (!suppressClick) return;
    evt.stopPropagation();
    evt.preventDefault();
    suppressClick = false;
  }, true);

  svg.addEventListener("keydown", (evt) => {
    const step = 80;
    const actions = {
      "+": () => animateZoom(view.zoom * ZOOM_STEP),
      "=": () => animateZoom(view.zoom * ZOOM_STEP),
      "-": () => animateZoom(view.zoom / ZOOM_STEP),
      _: () => animateZoom(view.zoom / ZOOM_STEP),
      0: () => animateZoom(1),
      ArrowLeft: () => panBy(step, 0),
      ArrowRight: () => panBy(-step, 0),
      ArrowUp: () => panBy(0, step),
      ArrowDown: () => panBy(0, -step),
    };
    const action = actions[evt.key];
    if (!action || evt.altKey || evt.metaKey || evt.ctrlKey) return;
    evt.preventDefault();
    action();
  });

  sync();
  return { sync };
}

/* ============================================================ find care map */
function drawPatientMap({ animate = false } = {}) {
  const svg = $("patient-map");
  const r = state.patient.result;
  const ctx = prepareScene(svg, state.region, { animate });
  const { px, layers } = ctx;
  drawRoadNetwork(ctx, { labels: state.region.is_toy });

  const selected = r ? r.options.find((o) => o.clinic_id === state.patient.selected) : null;
  if (r && r.nearest && selected && r.nearest.clinic_id !== selected.clinic_id) pictureRoute(ctx, r.nearest.path, "nearest");
  const motion = selected ? pictureRoute(ctx, selected.path, "chosen") : null;

  const home = r ? r.home.id : $("home-select").value;
  for (const c of state.region.communities) {
    const isHome = c.id === home;
    const icon = townIcon(c, ctx, { home: isHome });
    icon.classList.add("community");
    attachTooltip(icon, () => `<strong>${esc(c.name)}</strong>${fmtInt(c.population)} people, ${c.area}` +
      `<br><span class="muted">${isHome ? "Patient's home" : "Click to make this the patient's home"}</span>`);
    icon.addEventListener("click", () => setHome(c.id));
    layers.communities.append(icon);
  }
  const highlight = [selected && selected.clinic_id, r && r.nearest && r.nearest.clinic_id];
  for (const clinic of state.region.clinics) {
    const icon = clinicIcon(clinic, ctx, { scale: highlight.includes(clinic.id) ? 1.25 : 1 });
    attachTooltip(icon, () => clinicTooltip(clinic));
    layers.clinics.append(icon);
  }
  driveCar(ctx, motion);

  const labeler = makeLabeler(ctx);
  reserveIcons(ctx, labeler);
  const homePos = ctx.pos.get(home);
  if (homePos) {
    labeler.reserve(homePos.x, homePos.y - 28 * px, 9, 10);              // the map pin
    labeler.place(around(ctx, homePos, { up: 46, down: 22, side: 16, lift: -26 }).slice(1).concat(around(ctx, homePos)[0]),
      `Home: ${state.nodes.get(home).name}`, { px: 14 });
  }
  const clinicLabel = (id, text, color) => {
    const p = ctx.pos.get(id);
    labeler.place(around(ctx, p, { up: 32, down: 24, side: 20, lift: -6 }).slice(1).concat(around(ctx, p, { down: 24 })[0]),
      text, { color, px: 14 });
  };
  if (selected) {
    const tag = selected.clinic_id === (r.recommended && r.recommended.clinic_id) ? "Cheapest" : "Selected";
    clinicLabel(selected.clinic_id, `${tag}: ${money(selected.total_cost)}`, SIGN_GREEN);
  }
  if (r && r.nearest && selected && r.nearest.clinic_id !== selected.clinic_id) {
    clinicLabel(r.nearest.clinic_id, `Nearest: ${money(r.nearest.total_cost)}`, INK);
  }
  townLabels(ctx, labeler, [home]);

  const legend = $("patient-legend");
  clear(legend);
  legend.append(h("ul", {},
    h("li", {}, h("span", { class: "legend-line", "aria-hidden": "true" }), "Route to the selected clinic"),
    h("li", {}, h("span", { class: "legend-line dashed", "aria-hidden": "true" }), "Route to the nearest clinic"),
    h("li", {}, legendTown("rural"), legendTown("urban"), "Town and city (click to set home)"),
    ...clinicLegendItems()));
}

/* ========================================================== plan new clinics */
function buildPlannerControls() {
  $("k-input").max = String(state.meta.max_k);
  $("k-input").addEventListener("input", showPlannerOutputs);
  $("threshold-input").addEventListener("input", showPlannerOutputs);
  $("planner-form").addEventListener("submit", (evt) => {
    evt.preventDefault();
    updatePlanner();
  });
  $("planner-view-toggle").querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => {
      state.planner.view = button.dataset.view;
      $("planner-view-toggle").querySelectorAll("button")
        .forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
      drawPlannerMap();
    });
  });
  showPlannerOutputs();
}

function configurePlanner() {
  const k = $("k-input");
  k.max = String(Math.min(state.meta.max_k, state.region.communities.length));
  if (state.region.preset === "toy_line") k.value = "1";
  else if (state.lastPreset === "toy_line") k.value = "3";      // back from the one-clinic toy example
  else if (Number(k.value) > Number(k.max)) k.value = k.max;
  state.lastPreset = state.region.preset;
  showPlannerOutputs();
}

function showPlannerOutputs() {
  const k = Number($("k-input").value);
  $("k-out").textContent = `${k} ${k === 1 ? "clinic" : "clinics"}`;
  $("threshold-out").textContent = `${$("threshold-input").value} minutes`;
}

async function updatePlanner() {
  if (!state.region) return;
  const requestId = ++state.planner.requestId;
  const button = $("plan-button");
  button.disabled = true;
  button.textContent = "Placing clinics...";
  $("planner-map").style.opacity = 0.6;
  try {
    const result = await api("/api/plan", {
      ...regionParams(),
      k: $("k-input").value,
      threshold: $("threshold-input").value,
    });
    if (requestId !== state.planner.requestId) return;
    state.planner.result = result;
    state.planner.stale = false;
    hideError("planner-error");
    renderPlanner();
  } catch (err) {
    showError("planner-error", err.message);
  } finally {
    button.disabled = false;
    button.textContent = "Place clinics";
    $("planner-map").style.opacity = 1;
  }
}

function renderPlanner() {
  const r = state.planner.result;
  const G = r.greedy;
  const O = r.optimal;

  const versus = $("versus");
  clear(versus);
  const verdict = r.k === 0
    ? "No new clinics: both columns show today's access."
    : r.ratio <= 1.0001
      ? "Greedy found the best possible plan."
      : `Greedy's worst trip is ${r.ratio.toFixed(2)}x the best possible (it is guaranteed to stay within 2x).`;
  versus.append(
    h("div", { class: "versus-side" },
      h("p", { class: "versus-name" }, "Greedy"),
      h("p", { class: "versus-value" }, `${mins(G.metrics.max_minutes)} min`),
      h("p", { class: "versus-note" }, `worst trip, found in ${G.runtime_ms.toFixed(2)} ms`)),
    h("div", { class: "versus-side" },
      h("p", { class: "versus-name" }, "Best possible"),
      h("p", { class: "versus-value" }, `${mins(O.metrics.max_minutes)} min`),
      h("p", { class: "versus-note" }, `brute force checked ${fmtInt(O.evaluated)} site sets in ${O.runtime_ms.toFixed(1)} ms`)),
    h("p", { class: "versus-verdict" }, verdict));

  const tbody = $("metrics-table").querySelector("tbody");
  clear(tbody);
  const B = r.before;
  const rows = [
    ["Worst-off town", (m) => `${mins(m.max_minutes)} min`, (m) => m.max_minutes, -1, (m) => m.worst_community_name],
    ["Average resident", (m) => `${mins(m.avg_minutes)} min`, (m) => m.avg_minutes, -1],
    ["Median town", (m) => `${mins(m.median_minutes)} min`, (m) => m.median_minutes, -1],
    [`Residents within ${r.threshold} min`, (m) => `${m.pct_within}%`, (m) => m.pct_within, 1],
    [`Towns over ${r.threshold} min away`, (m) => String(m.communities_beyond), (m) => m.communities_beyond, -1],
  ];
  for (const [name, show, value, better, sub] of rows) {
    const cell = (m, compare) => {
      const improved = compare && (better < 0 ? value(m) < value(B) : value(m) > value(B));
      return h("td", { class: "num" }, h("span", { class: improved ? "better" : null }, show(m)),
        sub ? h("span", { class: "sub" }, sub(m)) : null);
    };
    tbody.append(h("tr", {}, h("td", {}, name), cell(B, false), cell(G.metrics, true), cell(O.metrics, true)));
  }

  const list = $("site-list");
  clear(list);
  for (const site of G.sites) {
    list.append(h("li", {}, h("div", {}, h("strong", {}, site.name),
      h("span", {}, `Farthest town from care (${mins(site.farthest_minutes)} min); worst trip after: ${mins(site.radius_after)} min.`))));
  }
  if (!G.sites.length) list.append(h("li", {}, h("div", {}, "No new clinics.")));

  const best = $("optimal-list");
  clear(best);
  best.append(h("p", {}, O.sites.length ? O.sites.map((x) => x.name).join(", ") : "No new clinics."));
  const same = G.sites.map((x) => x.id).sort().join() === O.sites.map((x) => x.id).sort().join();
  if (O.sites.length) best.append(h("p", { class: "hint" }, same ? "The same towns greedy chose." : "A different set of towns from greedy's."));

  $("planner-notes").textContent = r.notes.join(" ");
  drawPlannerMap();
}

function rampColor(minutes) {
  if (minutes === null || minutes === undefined) return RAMP[RAMP.length - 1];
  for (let i = 0; i < RAMP_BREAKS.length; i++) if (minutes <= RAMP_BREAKS[i]) return RAMP[i];
  return RAMP[RAMP.length - 1];
}

function drawPlannerMap() {
  const r = state.planner.result;
  if (!r) return;
  const svg = $("planner-map");
  const ctx = prepareScene(svg, state.region);
  const { px, layers } = ctx;
  const view = state.planner.view;
  const plan = view === "greedy" ? r.greedy : view === "optimal" ? r.optimal : null;
  const dist = plan ? plan.distance : r.distance_before;
  const metrics = plan ? plan.metrics : r.before;
  drawRoadNetwork(ctx, { labels: state.region.is_toy });

  for (const c of state.region.communities) {
    const icon = townIcon(c, ctx, { tint: rampColor(dist[c.id]) });
    attachTooltip(icon, () => `<strong>${esc(c.name)}</strong>${fmtInt(c.population)} people, ${c.area}` +
      `<br>Nearest clinic now: ${mins(r.distance_before[c.id])} min` +
      `<br>Greedy plan: ${mins(r.greedy.distance[c.id])} min` +
      `<br>Best plan: ${mins(r.optimal.distance[c.id])} min`);
    layers.communities.append(icon);
  }
  for (const clinic of state.region.clinics) {
    const icon = clinicIcon(clinic, ctx, { scale: 0.9 });
    attachTooltip(icon, () => clinicTooltip(clinic));
    layers.clinics.append(icon);
  }
  if (plan) {
    plan.sites.forEach((site) => {
      const id = `new-${site.id}`;
      ctx.pos.set(id, slotPosition(ctx, site.id));
      const p = ctx.pos.get(id);
      const town = ctx.pos.get(site.id);
      layers.roads.append(s("line", { x1: town.x, y1: town.y, x2: p.x, y2: p.y, stroke: SIGN_GREEN, "stroke-width": 3 * px, "stroke-dasharray": `${3 * px} ${3 * px}` }));
      const icon = clinicIcon({ id, type: "community_health_center", x: p.x, y: p.y }, ctx,
        { scale: 1.15, color: SIGN_GREEN, badge: view === "greedy" ? String(site.order) : "+", ink: "#ffffff" });
      attachTooltip(icon, () => `<strong>New clinic in ${esc(site.name)}</strong>` +
        (view === "greedy" ? `Greedy's pick number ${site.order}: the town farthest from care (${mins(site.farthest_minutes)} min).`
          : "Part of the best possible set, found by brute force."));
      layers.marks.append(icon);
    });
  }

  const labeler = makeLabeler(ctx);
  reserveIcons(ctx, labeler);
  if (plan) plan.sites.forEach((site) => { const p = ctx.pos.get(`new-${site.id}`); labeler.reserve(p.x, p.y - 6 * px, 17, 16); });
  const worst = ctx.pos.get(metrics.worst_community);
  if (worst && metrics.max_minutes > 0) {
    layers.marks.append(s("circle", { cx: worst.x, cy: worst.y - 3 * px, r: 25 * px, fill: "none", stroke: INK, "stroke-width": 2.2 * px, "stroke-dasharray": `${5 * px} ${3 * px}` }));
    labeler.reserve(worst.x, worst.y - 3 * px, 26, 26);
    labeler.place(around(ctx, worst, { up: 34, down: 38, side: 30, lift: 0 }).slice(1).concat(around(ctx, worst, { down: 38 })[0]),
      `Worst-off: ${state.nodes.get(metrics.worst_community).name}, ${mins(metrics.max_minutes)} min`, { px: 14 });
  }
  townLabels(ctx, labeler);

  const legend = $("planner-legend");
  clear(legend);
  const bins = RAMP.map((color, i) => {
    const text = i === 0 ? `0-${RAMP_BREAKS[0]}` : i < RAMP_BREAKS.length ? `${RAMP_BREAKS[i - 1]}-${RAMP_BREAKS[i]}` : `${RAMP_BREAKS[RAMP_BREAKS.length - 1]}+`;
    return h("span", {}, h("i", { style: `background:${color}` }), text);
  });
  const viewName = { before: "now", greedy: "with greedy's clinics", optimal: "with the best clinics" }[view];
  legend.append(
    h("p", { class: "legend-title" }, `Minutes to the nearest clinic (${viewName})`),
    h("div", { class: "legend-ramp" }, ...bins),
    h("ul", { style: "margin-top:8px" },
      h("li", {}, miniIcon((g) => g.append(clinicIcon({ id: "legend", type: "community_health_center", x: 0, y: 0 },
        { px: 1, pos: new Map() }, { color: SIGN_GREEN, badge: "1", ink: "#ffffff" }))), "New clinic (numbers show greedy's order)"),
      h("li", {}, legendClinic("hospital_outpatient"), legendClinic("urgent_care"), legendClinic("community_health_center"), legendClinic("free_clinic"), "Existing clinics")));
}

/* ================================================================ charts */
function niceTicks(min, max, count = 5) {
  if (min === max) max = min + 1;
  const rough = (max - min) / count;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rough)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((st) => st >= rough);
  const start = Math.floor(min / step) * step;
  const ticks = [];
  for (let v = start; ; v += step) {         // always end on a tick at or above max
    ticks.push(Number(v.toFixed(10)));
    if (v >= max - 1e-9) break;
  }
  return ticks;
}

function compact(v) {
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(v % 1e6 === 0 ? 0 : 1)}M`;
  if (Math.abs(v) >= 1e4) return `${(v / 1e3).toFixed(0)}K`;
  if (Math.abs(v) >= 1000) return fmtInt(v);
  return String(Number(v.toFixed(3)));
}

function chartFrame(holder, height, margin) {
  const width = Math.max(300, Math.floor(holder.clientWidth));
  const svg = s("svg", { class: "chart", viewBox: `0 0 ${width} ${height}`, width, height });
  holder.append(svg);
  return { svg, width, height, m: margin, iw: width - margin.left - margin.right, ih: height - margin.top - margin.bottom };
}

function axisText(svg, x, y, text, attrs = {}) {
  const t = s("text", { x, y, "font-size": 12, fill: "#666666", ...attrs });
  t.textContent = text;
  svg.append(t);
  return t;
}

function lineChart(holder, { series, xLabel, yLabel, yLog = false, yMin, xTicks, xFormat = compact, yFormat = compact, valueFormat }) {
  const f = chartFrame(holder, 270, { top: 12, right: 20, bottom: 46, left: 62 });
  const { svg, m, iw, ih } = f;
  const xs = series.flatMap((sr) => sr.points.map((p) => p[0]));
  const ys = series.flatMap((sr) => sr.points.map((p) => p[1]));
  const xDom = [Math.min(...xs), Math.max(...xs)];
  let yTicks;
  if (yLog) {
    const lo = Math.floor(Math.log10(Math.min(...ys.filter((v) => v > 0))));
    const hi = Math.ceil(Math.log10(Math.max(...ys)));
    yTicks = [];
    for (let e = lo; e <= hi; e++) yTicks.push(Math.pow(10, e));
  } else {
    yTicks = niceTicks(yMin !== undefined ? yMin : Math.min(0, ...ys), Math.max(...ys), 5);
  }
  const yDom = [yTicks[0], yTicks[yTicks.length - 1]];
  const x = (v) => m.left + ((v - xDom[0]) / (xDom[1] - xDom[0] || 1)) * iw;
  const y = yLog
    ? (v) => m.top + ih - ((Math.log10(v) - Math.log10(yDom[0])) / (Math.log10(yDom[1]) - Math.log10(yDom[0]))) * ih
    : (v) => m.top + ih - ((v - yDom[0]) / (yDom[1] - yDom[0] || 1)) * ih;

  for (const t of yTicks) {
    svg.append(s("line", { x1: m.left, x2: m.left + iw, y1: y(t), y2: y(t), stroke: t === yDom[0] ? AXIS : GRID, "stroke-width": 1 }));
    axisText(svg, m.left - 8, y(t) + 4, yFormat(t), { "text-anchor": "end", "font-variant-numeric": "tabular-nums" });
  }
  const xt = xTicks || niceTicks(xDom[0], xDom[1], 6).filter((t) => t >= xDom[0] && t <= xDom[1]);
  for (const t of xt) axisText(svg, x(t), m.top + ih + 18, xFormat(t), { "text-anchor": "middle" });
  axisText(svg, m.left + iw / 2, f.height - 6, xLabel, { "text-anchor": "middle" });
  axisText(svg, 14, m.top + ih / 2, yLabel, { "text-anchor": "middle", transform: `rotate(-90 14 ${m.top + ih / 2})` });

  for (const sr of series) {
    const d = sr.points.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ");
    svg.append(s("path", { d, fill: "none", stroke: sr.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    for (const p of sr.points) {
      svg.append(s("circle", { cx: x(p[0]), cy: y(p[1]), r: 4, fill: sr.color, stroke: "#ffffff", "stroke-width": 2 }));
    }
  }

  // Hover: crosshair at the nearest x, tooltip with every series' value there.
  const uniqueX = [...new Set(xs)].sort((a, b) => a - b);
  const cross = s("line", { y1: m.top, y2: m.top + ih, stroke: INK_2, "stroke-width": 1, visibility: "hidden" });
  svg.append(cross);
  const overlay = s("rect", { x: m.left, y: m.top, width: iw, height: ih, fill: "transparent" });
  overlay.addEventListener("mousemove", (evt) => {
    const rect = svg.getBoundingClientRect();
    const px = (evt.clientX - rect.left) * (f.width / rect.width);
    const nearest = uniqueX.reduce((best, v) => (Math.abs(x(v) - px) < Math.abs(x(best) - px) ? v : best), uniqueX[0]);
    cross.setAttribute("x1", x(nearest));
    cross.setAttribute("x2", x(nearest));
    cross.setAttribute("visibility", "visible");
    const lines = series.map((sr) => {
      const p = sr.points.find((q) => q[0] === nearest);
      return p ? `${esc(sr.name)}: ${(valueFormat || yFormat)(p[1])}` : null;
    }).filter(Boolean);
    tooltip.show(evt, `<strong>${esc(xLabel)}: ${xFormat(nearest)}</strong>${lines.join("<br>")}`);
  });
  overlay.addEventListener("mouseleave", () => {
    cross.setAttribute("visibility", "hidden");
    tooltip.hide();
  });
  svg.append(overlay);
}

function barChart(holder, { bars, yLabel, xLabel, valueFormat = compact, dividerAfter }) {
  const f = chartFrame(holder, xLabel ? 276 : 260, { top: 22, right: 12, bottom: xLabel ? 56 : 40, left: 58 });
  const { svg, m, iw, ih } = f;
  if (xLabel) axisText(svg, m.left + iw / 2, f.height - 6, xLabel, { "text-anchor": "middle" });
  const values = bars.map((b) => b.value);
  const ticks = niceTicks(0, Math.max(...values), 5);
  const top = ticks[ticks.length - 1];
  const y = (v) => m.top + ih - (v / top) * ih;
  for (const t of ticks) {
    svg.append(s("line", { x1: m.left, x2: m.left + iw, y1: y(t), y2: y(t), stroke: t === 0 ? AXIS : GRID, "stroke-width": 1 }));
    axisText(svg, m.left - 8, y(t) + 4, compact(t), { "text-anchor": "end" });
  }
  axisText(svg, 14, m.top + ih / 2, yLabel, { "text-anchor": "middle", transform: `rotate(-90 14 ${m.top + ih / 2})` });
  const band = iw / bars.length;
  const width = Math.min(24, band * 0.6);
  bars.forEach((b, i) => {
    const cx = m.left + band * (i + 0.5);
    const x0 = cx - width / 2;
    const y0 = y(b.value);
    const hgt = m.top + ih - y0;
    const radius = Math.min(4, hgt, width / 2);
    const d = hgt <= 0 ? "" :
      `M${x0},${m.top + ih} V${y0 + radius} Q${x0},${y0} ${x0 + radius},${y0} H${x0 + width - radius} ` +
      `Q${x0 + width},${y0} ${x0 + width},${y0 + radius} V${m.top + ih} Z`;
    const bar = s("path", { d, fill: b.color || METHOD_COLOR.greedy });
    svg.append(bar);
    axisText(svg, cx, y0 - 6, valueFormat(b.value), { "text-anchor": "middle", fill: INK, "font-weight": 600 });
    axisText(svg, cx, m.top + ih + 18, b.label, { "text-anchor": "middle" });
    const hit = s("rect", { x: cx - band / 2, y: m.top, width: band, height: ih, fill: "transparent" });
    attachTooltip(hit, () => `<strong>${esc(b.label)}</strong>${esc(yLabel)}: ${valueFormat(b.value)}`);
    svg.append(hit);
    if (dividerAfter !== undefined && i === dividerAfter) {
      const xd = m.left + band * (i + 1);
      svg.append(s("line", { x1: xd, x2: xd, y1: m.top, y2: m.top + ih, stroke: AXIS, "stroke-width": 1 }));
    }
  });
}

function legendList(items) {
  return h("ul", { class: "chart-legend" },
    ...items.map((it) => h("li", {}, h("i", { style: `background:${it.color}` }), it.name)));
}

function tableToggle(headers, rows) {
  return h("details", { class: "table-toggle" },
    h("summary", {}, "Show data table"),
    h("div", { class: "table-wrap" }, h("table", { class: "data-table" },
      h("thead", {}, h("tr", {}, ...headers.map((t, i) => h("th", { class: i ? "num" : null }, t)))),
      h("tbody", {}, ...rows.map((row) => h("tr", {}, ...row.map((c, i) => h("td", { class: i ? "num" : null }, String(c)))))))));
}

function chartCard(grid, { title, takeaway, legend, build, table, extra }) {
  const card = h("article", { class: "chart-card" }, h("h3", {}, title), h("p", { class: "takeaway" }, takeaway));
  if (extra) card.append(extra);
  if (legend) card.append(legendList(legend));
  const holder = h("div");
  card.append(holder);
  grid.append(card);              // in the DOM before drawing, so the width can be measured
  if (build) build(holder);
  if (table) card.append(tableToggle(table.headers, table.rows));
}

/* ============================================================== experiments */
async function loadExperiments() {
  try {
    if (!state.experiments) state.experiments = await api("/api/experiments");
    renderExperiments();
  } catch (err) {
    $("experiments-intro").textContent = err.message;
  }
}

function renderExperiments() {
  const data = state.experiments;
  const grid = $("chart-grid");
  clear(grid);
  if (!data.available) {
    $("experiments-intro").textContent = data.message;
    return;
  }
  const A = data.sim_a;
  const groups = Object.fromEntries(A.groups.map((g) => [g.group, g]));
  const all = groups["All patients"];
  const curve = data.sim_b.k_curve;
  const ratios = data.sim_b.ratios;
  const BF = data.sim_c.bruteforce;
  const D = data.sim_d;
  const kNew = data.settings.new_clinics;
  const atK = (k) => curve.find((row) => row.k === k) || curve[curve.length - 1];
  const k3 = atK(3);

  $("experiments-intro").textContent =
    `Results from experiments/run_experiments.py (run ${data.generated.replace("T", " ")}). ` +
    `The region has ${data.region.communities} towns, ${data.region.clinics} clinics and ` +
    `${fmtInt(data.region.population)} residents. ${fmtInt(all.patients)} simulated patients value travel at ` +
    `$${data.settings.time_value.toFixed(2)} per minute. Hover over a chart for exact values, or open its data table.`;

  const groupOrder = [["private", "Private"], ["medicaid", "Medicaid"], ["medicare", "Medicare"],
    ["uninsured", "Uninsured"], ["urban", "Urban"], ["rural", "Rural"]];
  const GREEDY = METHOD_COLOR.greedy;
  const OPTIMAL = METHOD_COLOR.optimal;

  chartCard(grid, {
    title: "How often the nearest clinic is not the cheapest",
    takeaway: `${all.pct_differ}% of all patients, and ${groups.uninsured.pct_differ}% of uninsured patients, ` +
      `pay less overall by going somewhere other than the nearest clinic.`,
    build: (el) => barChart(el, {
      bars: groupOrder.map(([key, name]) => ({ label: name, value: groups[key].pct_differ })),
      yLabel: "% of patients", valueFormat: (v) => `${Math.round(v)}%`, dividerAfter: 3,
    }),
    table: { headers: ["Group", "Patients", "% differ"], rows: groupOrder.map(([key, name]) => [name, groups[key].patients, groups[key].pct_differ]) },
  });

  chartCard(grid, {
    title: "What choosing the cheapest clinic saves",
    takeaway: `When the two differ, uninsured patients save ${money0(groups.uninsured.mean_savings_when_differ)} per visit ` +
      `on average, but drive ${groups.uninsured.mean_extra_minutes_when_differ} more minutes each way to do it.`,
    build: (el) => barChart(el, {
      bars: groupOrder.map(([key, name]) => ({ label: name, value: groups[key].mean_savings_when_differ })),
      yLabel: "$ saved per visit", valueFormat: (v) => money0(v), dividerAfter: 3,
    }),
    table: {
      headers: ["Group", "Mean saving ($)", "Median saving ($)", "Extra minutes"],
      rows: groupOrder.map(([key, name]) => [name, groups[key].mean_savings_when_differ,
        groups[key].median_savings_when_differ, groups[key].mean_extra_minutes_when_differ]),
    },
  });

  const sens = A.sensitivity;
  chartCard(grid, {
    title: "The answer depends on what travel time is worth",
    takeaway: `If time were free, ${sens[0].pct_differ_all}% of patients would skip the nearest clinic; ` +
      `at $${sens[sens.length - 1].time_value.toFixed(2)} a minute only ${sens[sens.length - 1].pct_differ_all}% would.`,
    legend: [{ name: "Urban patients", color: GREEDY }, { name: "Rural patients", color: OPTIMAL }],
    build: (el) => lineChart(el, {
      series: [
        { name: "Urban", color: GREEDY, points: sens.map((x) => [x.time_value, x.pct_differ_urban]) },
        { name: "Rural", color: OPTIMAL, points: sens.map((x) => [x.time_value, x.pct_differ_rural]) },
      ],
      xLabel: "value of travel time ($ per minute)", yLabel: "% choosing a farther clinic",
      xFormat: (v) => `$${Number(v).toFixed(2)}`, yFormat: (v) => `${v}%`,
    }),
    table: { headers: ["$ per minute", "All %", "Urban %", "Rural %"], rows: sens.map((x) => [x.time_value, x.pct_differ_all, x.pct_differ_urban, x.pct_differ_rural]) },
  });

  const methodLegend = [{ name: "Greedy k-center", color: GREEDY }, { name: "Brute-force optimum", color: OPTIMAL }];
  const curveSeries = (suffix) => [
    { name: "Greedy", color: GREEDY, points: curve.map((x) => [x.k, x[`greedy_${suffix}`]]) },
    { name: "Optimal", color: OPTIMAL, points: curve.map((x) => [x.k, x[`optimal_${suffix}`]]) },
  ];
  chartCard(grid, {
    title: "The worst-off town as clinics are added",
    takeaway: `Both methods cut the longest trip from ${curve[0].greedy_max} minutes. With 3 clinics greedy reaches ` +
      `${k3.greedy_max} minutes and the true optimum ${k3.optimal_max}.`,
    legend: methodLegend,
    build: (el) => lineChart(el, { series: curveSeries("max"), xLabel: "new clinics (k)", yLabel: "minutes", xTicks: curve.map((x) => x.k), yMin: 0 }),
    table: { headers: ["k", "greedy", "optimal", "ratio"], rows: curve.map((x) => [x.k, x.greedy_max, x.optimal_max, x.ratio]) },
  });

  chartCard(grid, {
    title: "Greedy compared with the true optimum",
    takeaway: `On ${ratios.instances} random regions of 10 to 20 towns, greedy averaged ${ratios.mean_ratio}x the ` +
      `optimal worst trip and never exceeded ${ratios.max_ratio}x, inside the proven 2x bound.`,
    extra: h("div", { class: "stat-row" },
      h("div", { class: "stat" }, h("div", { class: "value" }, `${ratios.mean_ratio}x`), h("div", { class: "label" }, "mean ratio")),
      h("div", { class: "stat" }, h("div", { class: "value" }, `${ratios.max_ratio}x`), h("div", { class: "label" }, "worst ratio")),
      h("div", { class: "stat" }, h("div", { class: "value" }, `${ratios.pct_optimal}%`), h("div", { class: "label" }, "exactly optimal"))),
    build: (el) => barChart(el, {
      bars: ratios.histogram.map((b) => ({ label: b.bin.startsWith("optimal") ? "1.0" : b.bin.split("-")[1], value: b.count })),
      yLabel: "instances", xLabel: "greedy / optimal (each bar counts ratios up to its label)",
      valueFormat: (v) => (v ? String(v) : ""),
    }),
    table: { headers: ["Ratio bin", "Instances"], rows: ratios.histogram.map((b) => [b.bin, b.count]) },
  });

  const last = BF[BF.length - 1];
  chartCard(grid, {
    title: "Brute force slows down quickly as k grows",
    takeaway: `For k = ${last.k} on ${last.towns} towns, brute force checked ${fmtInt(last.site_sets)} site sets in ` +
      `${last.brute_force_ms} ms; greedy took ${last.greedy_ms} ms.`,
    legend: [{ name: "Brute force", color: OPTIMAL }, { name: "Greedy", color: GREEDY }],
    build: (el) => lineChart(el, {
      series: [
        { name: "Brute force", color: OPTIMAL, points: BF.map((x) => [x.k, x.brute_force_ms]) },
        { name: "Greedy", color: GREEDY, points: BF.map((x) => [x.k, x.greedy_ms]) },
      ],
      xLabel: "new clinics (k)", yLabel: "ms (log scale)", yLog: true, xTicks: BF.map((x) => x.k), valueFormat: (v) => `${v} ms`,
    }),
    table: {
      headers: ["k", "site sets", "brute force ms", "greedy ms", "optimal min", "greedy min"],
      rows: BF.map((x) => [x.k, fmtInt(x.site_sets), x.brute_force_ms, x.greedy_ms, x.optimal_radius, x.greedy_radius]),
    },
  });

  chartCard(grid, {
    title: `Opening ${kNew} community health centers`,
    takeaway: `At the optimal sites the worst trip falls from ${D[0].worst_minutes} to ${D[2].worst_minutes} minutes and ` +
      `rural patients' cheapest care from ${money0(D[0].rural_mean_cost)} to ${money0(D[2].rural_mean_cost)}. ` +
      `Greedy's sites reach more residents within 30 minutes (${D[1].pct_residents_within_30}%).`,
    legend: [{ name: "Current", color: NEUTRAL }, { name: `+${kNew} at greedy sites`, color: GREEDY }, { name: `+${kNew} at optimal sites`, color: OPTIMAL }],
    build: (el) => barChart(el, {
      bars: [
        { label: "Current", value: D[0].rural_mean_cost, color: NEUTRAL },
        { label: "Greedy", value: D[1].rural_mean_cost, color: GREEDY },
        { label: "Optimal", value: D[2].rural_mean_cost, color: OPTIMAL },
      ],
      yLabel: "rural patient's best total ($)", valueFormat: (v) => money0(v),
    }),
    table: {
      headers: ["Scenario", "Worst min", "Avg min", "% within 30", "Rural $", "Rural min", "Uninsured $"],
      rows: D.map((x) => [x.scenario, x.worst_minutes, x.avg_minutes, x.pct_residents_within_30, x.rural_mean_cost, x.rural_mean_minutes, x.uninsured_mean_cost]),
    },
  });
}

/* ============================================================= verification */
async function loadVerify() {
  try {
    if (!state.verify) {
      const [result, toy1, toy2] = await Promise.all([
        api("/api/verify"), api("/api/region", { preset: "toy_patient" }), api("/api/region", { preset: "toy_line" }),
      ]);
      state.verify = { result, toy1, toy2 };
    }
    renderVerify();
  } catch (err) {
    $("verify-verdict").textContent = err.message;
  }
}

function formatValue(v) {
  if (v === null) return "infinity";
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "object") return Object.entries(v).map(([k, x]) => `${k} ${formatValue(x)}`).join(", ");
  if (typeof v === "number") return String(Math.round(v * 1000) / 1000);
  if (typeof v === "boolean") return v ? "yes" : "no";
  return String(v);
}

function renderChecks(listId, checks) {
  const list = $(listId);
  clear(list);
  for (const c of checks) {
    list.append(h("li", {},
      h("span", { class: `status ${c.passed ? "pass" : "fail"}` }, c.passed ? "✓ Pass" : "✗ Fail"),
      h("span", {}, h("strong", {}, c.name), ": expected ", formatValue(c.expected), ", got ", formatValue(c.actual))));
  }
}

function drawToyMap(svg, region, { route = [], dashed = [], diamonds = [], rings = [] } = {}) {
  const saved = { nodes: state.nodes, maxPop: state.maxPop };
  state.nodes = new Map();
  region.communities.forEach((c) => state.nodes.set(c.id, { ...c, kind: "community" }));
  region.clinics.forEach((k) => state.nodes.set(k.id, { ...k, kind: "clinic" }));
  state.maxPop = Math.max(...region.communities.map((c) => c.population));

  const ctx = prepareMap(svg, region, 0.1);
  const { unit, layers } = ctx;
  drawRoads(ctx, { labels: true });
  if (dashed.length) drawRoute(ctx, dashed, "nearest");
  if (route.length) drawRoute(ctx, route, "chosen");
  const nodeR = 7 * ctx.px;
  for (const c of region.communities) {
    layers.communities.append(s("circle", { cx: c.x, cy: c.y, r: nodeR, fill: "#ffffff", stroke: INK, "stroke-width": 2 * ctx.px }));
    layers.labels.append(label(c.x, c.y - nodeR - 7 * ctx.px, c.id, ctx, { px: 15 }));
  }
  for (const k of region.clinics) {
    layers.clinics.append(clinicMarker(k, ctx, 1.1));
    layers.labels.append(label(k.x - clinicSize(ctx, 1.1) / 2 - 6 * ctx.px, k.y + 5 * ctx.px, k.id, ctx, { px: 15, anchor: "end" }));
  }
  for (const id of rings) {
    const n = state.nodes.get(id);
    layers.marks.append(s("circle", { cx: n.x, cy: n.y, r: nodeR + 5 * ctx.px, fill: "none", stroke: INK, "stroke-width": 2.5 * ctx.px }));
  }
  for (const id of diamonds) {
    const n = state.nodes.get(id);
    const size = 13 * ctx.px;
    layers.marks.append(s("rect", {
      x: n.x - size / 2, y: n.y - size / 2, width: size, height: size, rx: 2 * ctx.px,
      transform: `rotate(45 ${n.x} ${n.y})`, fill: SIGN_GREEN, stroke: "#fff", "stroke-width": 2 * ctx.px,
    }));
  }
  state.nodes = saved.nodes;
  state.maxPop = saved.maxPop;
}

function renderVerify() {
  const { result, toy1, toy2 } = state.verify;
  const total = result.patient.checks.length + result.placement.checks.length;
  const passed = [...result.patient.checks, ...result.placement.checks].filter((c) => c.passed).length;
  $("verify-verdict").textContent = result.all_passed
    ? `All ${total} checks pass: the code reproduces every hand-computed answer.`
    : `${passed} of ${total} checks pass. The failing ones are marked below.`;

  // Example 1
  const p = result.patient;
  const cheapest = p.options[0];
  const nearest = [...p.options].sort((a, b) => a.minutes - b.minutes)[0];
  drawToyMap($("toy1-map"), toy1, { route: cheapest.path, dashed: nearest.path });
  const trace = $("toy1-trace").querySelector("tbody");
  clear(trace);
  for (const step of p.trace) {
    const improved = step.relaxed.map((r) => `${r.node}: ${r.old === null ? "∞" : r.old} → ${r.new}`).join(", ");
    trace.append(h("tr", {}, h("td", { class: "num" }, String(step.step)), h("td", {}, step.node),
      h("td", { class: "num" }, String(step.distance)), h("td", {}, improved || "none")));
  }
  const costs = $("toy1-costs").querySelector("tbody");
  clear(costs);
  for (const o of p.options) {
    costs.append(h("tr", { class: o.rank === 1 ? "is-selected" : null },
      h("td", {}, `${o.clinic_name}${o.rank === 1 ? " (cheapest)" : ""}`), h("td", { class: "num" }, `${o.minutes} min`),
      h("td", { class: "num" }, money(o.fee)), h("td", { class: "num" }, money(o.travel_cost)),
      h("td", { class: "num" }, h("strong", {}, money(o.total_cost)))));
  }
  renderChecks("toy1-checks", p.checks);

  // Example 2
  const q = result.placement;
  drawToyMap($("toy2-map"), toy2, { diamonds: q.optimal_sites, rings: q.greedy_steps.map((st) => st.site) });
  const brute = $("toy2-brute").querySelector("tbody");
  clear(brute);
  for (const row of q.brute_force_table) {
    const best = row.radius === q.optimal_radius;
    brute.append(h("tr", { class: best ? "is-selected" : null },
      h("td", {}, `${row.site}${best ? " (optimal)" : ""}`), h("td", { class: "num" }, `${row.radius} min`), h("td", {}, row.worst)));
  }
  const st = q.greedy_steps[0];
  $("toy2-greedy").textContent = st
    ? `Greedy opens the clinic in ${st.site}, the town farthest from care (${st.farthest_distance} min). ` +
      `Its worst trip is then ${q.greedy_radius} min, against the optimum of ${q.optimal_radius} min in ` +
      `${q.optimal_sites.join(", ")}: a ratio of ${q.ratio.toFixed(2)}, inside the guaranteed 2. ` +
      `On the map, the ring marks greedy's choice and the green diamond the optimal site.`
    : "Greedy placed no clinic.";
  renderChecks("toy2-checks", q.checks);
}
