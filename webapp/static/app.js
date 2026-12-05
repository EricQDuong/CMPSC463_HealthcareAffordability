"use strict";
/*
 * CareAccess front end: plain JavaScript, no libraries.
 *
 * The page talks to the Python server through four JSON endpoints:
 *   /api/region     the map (communities, clinics, roads)
 *   /api/recommend  "Find care": Dijkstra + fee model + QuickSort ranking
 *   /api/plan       "Plan new clinics": greedy k-center, k-median, brute force, random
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
const METHOD_COLOR = { kcenter: "#257de0", kmedian: "#f47230", random: "#00b894" };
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
  planner: { result: null, view: "after", requestId: 0, stale: true },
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
      drawPatientMap();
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
  drawPatientMap();
}

/* ====================================================================== maps */
function prepareMap(svg, region, padFraction = 0.05) {
  clear(svg);
  const b = region.bounds;
  const width = Math.max(b.max_x - b.min_x, 1);
  const height = Math.max(b.max_y - b.min_y, 1);
  const span = Math.max(width, height);
  const pad = span * padFraction + 3;
  svg.setAttribute("viewBox", `${b.min_x - pad} ${b.min_y - pad} ${width + 2 * pad} ${height + 2 * pad}`);
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  const unit = span / 100;
  // px = map units per screen pixel, so labels and markers keep a readable size.
  const rect = svg.getBoundingClientRect();
  const vbW = width + 2 * pad;
  const vbH = height + 2 * pad;
  const scale = rect.width > 0 && rect.height > 0 ? Math.min(rect.width / vbW, rect.height / vbH) : 8 / unit;
  const px = 1 / scale;
  const layers = {};
  for (const name of ["roads", "routes", "communities", "clinics", "marks", "labels"]) {
    layers[name] = s("g", { class: name });
    svg.append(layers[name]);
  }
  return { svg, region, unit, px, layers };
}

function radiusFor(population, unit) {
  return (0.55 + 1.15 * Math.sqrt(population / state.maxPop)) * unit;
}

function drawRoads(ctx, { labels = false } = {}) {
  const { unit, layers } = ctx;
  for (const road of ctx.region.roads) {
    const a = state.nodes.get(road.u);
    const b = state.nodes.get(road.v);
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
  const points = path.map((id) => state.nodes.get(id)).map((n) => `${n.x},${n.y}`).join(" ");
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

function drawClinics(ctx, { scale = 1, highlight = [] } = {}) {
  for (const clinic of ctx.region.clinics) {
    const marker = clinicMarker(clinic, ctx, highlight.includes(clinic.id) ? scale * 1.3 : scale);
    attachTooltip(marker, () => clinicTooltip(clinic));
    ctx.layers.clinics.append(marker);
  }
}

function legendSwatch(type) {
  const style = CLINIC_STYLE[type];
  return h("span", { class: "type-dot", style: `background:${style.color};color:${style.ink};margin:0`, "aria-hidden": "true" }, style.letter);
}

function clinicLegendItems() {
  return Object.keys(CLINIC_STYLE).map((type) => h("li", {}, legendSwatch(type), state.meta.clinic_types[type]));
}

function drawPatientMap() {
  const svg = $("patient-map");
  const r = state.patient.result;
  const ctx = prepareMap(svg, state.region);
  const { unit, layers } = ctx;
  drawRoads(ctx, { labels: state.region.is_toy });

  const selected = r ? r.options.find((o) => o.clinic_id === state.patient.selected) : null;
  if (r && r.nearest && selected && r.nearest.clinic_id !== selected.clinic_id) drawRoute(ctx, r.nearest.path, "nearest");
  if (selected) drawRoute(ctx, selected.path, "chosen");

  const home = r ? r.home.id : $("home-select").value;
  const minutesFromHome = new Map();
  if (r) for (const o of r.options) minutesFromHome.set(o.clinic_id, o.minutes);

  for (const c of state.region.communities) {
    const isHome = c.id === home;
    const radius = radiusFor(c.population, unit) * (isHome ? 1.5 : 1);
    const dot = s("circle", {
      cx: c.x, cy: c.y, r: radius, class: "community",
      fill: isHome ? SIGN_GREEN : "#ffffff", stroke: isHome ? "#ffffff" : INK_2,
      "stroke-width": (isHome ? 0.45 : 0.2) * unit,
    });
    attachTooltip(dot, () => `<strong>${esc(c.name)}</strong>${fmtInt(c.population)} people, ${c.area}` +
      `<br><span class="muted">${isHome ? "Patient's home" : "Click to make this the patient's home"}</span>`);
    dot.addEventListener("click", () => setHome(c.id));
    layers.communities.append(dot);
  }
  drawClinics(ctx, { highlight: [selected && selected.clinic_id, r && r.nearest && r.nearest.clinic_id] });

  // Labels go on the side away from the home town so they do not collide.
  const homeNode = state.nodes.get(home);
  const markerHalf = clinicSize(ctx, 1.3) / 2;
  const clinicLabel = (id, text, color) => {
    const n = state.nodes.get(id);
    const above = homeNode && n.y < homeNode.y;
    const y = above ? n.y - markerHalf - 7 * ctx.px : n.y + markerHalf + 16 * ctx.px;
    layers.labels.append(label(n.x, y, text, ctx, { color, px: 14 }));
  };
  if (homeNode) {
    const selNode = selected ? state.nodes.get(selected.clinic_id) : null;
    const homeR = radiusFor(homeNode.population, unit) * 1.5;
    const labelBelow = selNode && selNode.y < homeNode.y;
    const y = labelBelow ? homeNode.y + homeR + 17 * ctx.px : homeNode.y - homeR - 8 * ctx.px;
    layers.labels.append(label(homeNode.x, y, `Home: ${homeNode.name}`, ctx, { px: 14 }));
  }
  if (selected) {
    const tag = selected.clinic_id === (r.recommended && r.recommended.clinic_id) ? "Cheapest" : "Selected";
    clinicLabel(selected.clinic_id, `${tag}: ${money(selected.total_cost)}`, SIGN_GREEN);
  }
  if (r && r.nearest && selected && r.nearest.clinic_id !== selected.clinic_id) {
    clinicLabel(r.nearest.clinic_id, `Nearest: ${money(r.nearest.total_cost)}`, INK);
  }

  const legend = $("patient-legend");
  clear(legend);
  legend.append(h("ul", {},
    h("li", {}, h("span", { class: "legend-line", "aria-hidden": "true" }), "Route to the selected clinic"),
    h("li", {}, h("span", { class: "legend-line dashed", "aria-hidden": "true" }), "Route to the nearest clinic"),
    ...clinicLegendItems()));
}

/* ========================================================== plan new clinics */
function buildPlannerControls() {
  const method = $("method-select");
  for (const [id, text] of Object.entries(state.meta.methods)) method.append(h("option", { value: id }, text));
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
  k.max = String(Math.min(10, state.region.communities.length));
  if (state.region.preset === "toy_line") {
    k.value = "1";
    $("method-select").value = "greedy_kcenter";
  } else if (Number(k.value) > Number(k.max)) {
    k.value = k.max;
  }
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
      method: $("method-select").value,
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
  const tbody = $("metrics-table").querySelector("tbody");
  clear(tbody);
  const rows = [
    ["Worst-off town", `${r.before.max_minutes} min`, `${r.after.max_minutes} min`, r.after.max_minutes < r.before.max_minutes,
      `${r.before.worst_community_name}`, `${r.after.worst_community_name}`],
    ["Average resident", `${r.before.avg_minutes} min`, `${r.after.avg_minutes} min`, r.after.avg_minutes < r.before.avg_minutes],
    ["Median town", `${r.before.median_minutes} min`, `${r.after.median_minutes} min`, r.after.median_minutes < r.before.median_minutes],
    [`Residents within ${r.threshold} min`, `${r.before.pct_within}%`, `${r.after.pct_within}%`, r.after.pct_within > r.before.pct_within],
    [`Towns over ${r.threshold} min away`, String(r.before.communities_beyond), String(r.after.communities_beyond),
      r.after.communities_beyond < r.before.communities_beyond],
  ];
  for (const [name, before, after, improved, beforeSub, afterSub] of rows) {
    tbody.append(h("tr", {},
      h("td", {}, name),
      h("td", { class: "num" }, before, beforeSub ? h("span", { class: "sub" }, beforeSub) : null),
      h("td", { class: "num" }, h("span", { class: improved ? "better" : null }, after),
        afterSub ? h("span", { class: "sub" }, afterSub) : null)));
  }

  const list = $("site-list");
  clear(list);
  for (const site of r.sites) {
    let why = "";
    if (site.farthest_minutes !== null && site.farthest_minutes !== undefined) {
      why = `It was the town farthest from care (${mins(site.farthest_minutes)} min); worst trip after: ${mins(site.radius_after)} min.`;
    } else if (site.weighted_avg_after !== null && site.weighted_avg_after !== undefined) {
      why = `Average trip after opening it: ${mins(site.weighted_avg_after)} min.`;
    }
    list.append(h("li", {}, h("div", {}, h("strong", {}, site.name), why ? h("span", {}, why) : null)));
  }
  if (!r.sites.length) list.append(h("li", {}, h("div", {}, "No new clinics (k = 0).")));

  const notes = [`${r.method_label}: ${r.runtime_ms.toFixed(2)} ms.`, ...r.notes];
  $("planner-notes").textContent = notes.join(" ");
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
  const ctx = prepareMap(svg, state.region);
  const { unit, layers } = ctx;
  const after = state.planner.view === "after";
  const dist = after ? r.distance_after : r.distance_before;
  const metrics = after ? r.after : r.before;
  drawRoads(ctx, { labels: state.region.is_toy });

  for (const c of state.region.communities) {
    const minutes = dist[c.id];
    const dot = s("circle", {
      cx: c.x, cy: c.y, r: radiusFor(c.population, unit) * 1.15,
      fill: rampColor(minutes), stroke: INK_2, "stroke-width": 0.15 * unit,
    });
    attachTooltip(dot, () => `<strong>${esc(c.name)}</strong>${fmtInt(c.population)} people, ${c.area}` +
      `<br>Nearest clinic now: ${mins(r.distance_before[c.id])} min` +
      `<br>With new clinics: ${mins(r.distance_after[c.id])} min`);
    layers.communities.append(dot);
  }
  drawClinics(ctx, { scale: 0.8 });

  if (after) {
    r.sites.forEach((site) => {
      const n = state.nodes.get(site.id);
      const size = Math.max(3.4 * unit, 20 * ctx.px);
      const g = s("g", { transform: `translate(${n.x} ${n.y})` });
      g.append(s("rect", {
        x: -size / 2, y: -size / 2, width: size, height: size, rx: 0.4 * unit, transform: "rotate(45)",
        fill: SIGN_GREEN, stroke: "#ffffff", "stroke-width": 2 * ctx.px,
      }));
      const t = s("text", { "font-size": size * 0.6, "font-weight": 800, fill: "#fff", "text-anchor": "middle", "dominant-baseline": "central" });
      t.textContent = String(site.order);
      g.append(t);
      attachTooltip(g, () => `<strong>New clinic ${site.order}: ${esc(site.name)}</strong>` +
        (site.farthest_minutes !== null && site.farthest_minutes !== undefined
          ? `Chosen because it was ${mins(site.farthest_minutes)} min from care.` : ""));
      layers.marks.append(g);
    });
  }

  const worst = state.nodes.get(metrics.worst_community);
  if (worst && metrics.max_minutes > 0) {
    layers.marks.append(s("circle", {
      cx: worst.x, cy: worst.y, r: radiusFor(worst.population, unit) * 1.15 + 1.2 * unit,
      fill: "none", stroke: INK, "stroke-width": 0.35 * unit,
    }));
    layers.labels.append(label(worst.x, worst.y - radiusFor(worst.population, unit) * 1.15 - 1.2 * unit - 9 * ctx.px,
      `Worst-off: ${worst.name}, ${mins(metrics.max_minutes)} min`, ctx, { px: 14 }));
  }

  const legend = $("planner-legend");
  clear(legend);
  const bins = RAMP.map((color, i) => {
    const text = i === 0 ? `0-${RAMP_BREAKS[0]}` : i < RAMP_BREAKS.length ? `${RAMP_BREAKS[i - 1]}-${RAMP_BREAKS[i]}` : `${RAMP_BREAKS[RAMP_BREAKS.length - 1]}+`;
    return h("span", {}, h("i", { style: `background:${color}` }), text);
  });
  legend.append(
    h("p", { class: "legend-title" }, `Minutes to the nearest clinic (${after ? "with new clinics" : "now"})`),
    h("div", { class: "legend-ramp" }, ...bins),
    h("ul", { style: "margin-top:8px" },
      h("li", {}, h("span", { class: "type-dot", style: `background:${SIGN_GREEN};transform:rotate(45deg) scale(0.8)`, "aria-hidden": "true" }), "New clinic, numbered in the order chosen"),
      h("li", {}, legendSwatch("hospital_outpatient"), legendSwatch("urgent_care"), legendSwatch("community_health_center"), legendSwatch("free_clinic"), "Existing clinics")));
}

/* ================================================================ charts */
function niceTicks(min, max, count = 5) {
  if (min === max) max = min + 1;
  const rough = (max - min) / count;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rough)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((st) => st >= rough);
  const start = Math.floor(min / step) * step;
  const ticks = [];
  for (let v = start; v <= max + step * 0.5; v += step) ticks.push(Number(v.toFixed(10)));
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
    const bar = s("path", { d, fill: b.color || METHOD_COLOR.kcenter });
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
  const C = data.sim_c;
  const D = data.sim_d;
  const k5 = curve.find((row) => row.k === 5) || curve[curve.length - 1];
  const k0 = curve[0];

  $("experiments-intro").textContent =
    `Results from experiments/run_experiments.py (run ${data.generated.replace("T", " ")}, ` +
    `${data.runtime_seconds} s). The default region has ${data.region.communities} towns, ` +
    `${data.region.clinics} clinics and ${fmtInt(data.region.population)} residents. ` +
    `${fmtInt(all.patients)} simulated patients value travel at $${data.settings.time_value.toFixed(2)} per minute. ` +
    `Hover over a chart for exact values, or open its data table.`;

  const groupOrder = [["private", "Private"], ["medicaid", "Medicaid"], ["medicare", "Medicare"],
    ["uninsured", "Uninsured"], ["urban", "Urban"], ["rural", "Rural"]];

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
    takeaway: `When the two differ, patients save ${money0(all.mean_savings_when_differ)} per visit on average, ` +
      `for ${all.mean_extra_minutes_when_differ} extra minutes each way.`,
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
    legend: [{ name: "Urban patients", color: METHOD_COLOR.kcenter }, { name: "Rural patients", color: METHOD_COLOR.kmedian }],
    build: (el) => lineChart(el, {
      series: [
        { name: "Urban", color: METHOD_COLOR.kcenter, points: sens.map((x) => [x.time_value, x.pct_differ_urban]) },
        { name: "Rural", color: METHOD_COLOR.kmedian, points: sens.map((x) => [x.time_value, x.pct_differ_rural]) },
      ],
      xLabel: "value of travel time ($ per minute)", yLabel: "% choosing a farther clinic",
      xFormat: (v) => `$${Number(v).toFixed(2)}`, yFormat: (v) => `${v}%`,
    }),
    table: { headers: ["$ per minute", "All %", "Urban %", "Rural %"], rows: sens.map((x) => [x.time_value, x.pct_differ_all, x.pct_differ_urban, x.pct_differ_rural]) },
  });

  const methodLegend = [
    { name: "Greedy k-center", color: METHOD_COLOR.kcenter },
    { name: "Greedy k-median", color: METHOD_COLOR.kmedian },
    { name: "Random sites (mean)", color: METHOD_COLOR.random },
  ];
  const curveSeries = (suffix) => [
    { name: "Greedy k-center", color: METHOD_COLOR.kcenter, points: curve.map((x) => [x.k, x[`kcenter_${suffix}`]]) },
    { name: "Greedy k-median", color: METHOD_COLOR.kmedian, points: curve.map((x) => [x.k, x[`kmedian_${suffix}`]]) },
    { name: "Random (mean)", color: METHOD_COLOR.random, points: curve.map((x) => [x.k, x[`random_${suffix}`]]) },
  ];
  chartCard(grid, {
    title: "The worst-off town as clinics are added",
    takeaway: `With 5 new clinics, greedy k-center cuts the longest trip from ${k0.kcenter_max} to ${k5.kcenter_max} minutes; ` +
      `k-median leaves it at ${k5.kmedian_max}.`,
    legend: methodLegend,
    build: (el) => lineChart(el, { series: curveSeries("max"), xLabel: "new clinics (k)", yLabel: "minutes", xTicks: curve.map((x) => x.k), yMin: 0 }),
    table: { headers: ["k", "k-center", "k-median", "random"], rows: curve.map((x) => [x.k, x.kcenter_max, x.kmedian_max, x.random_max]) },
  });

  chartCard(grid, {
    title: `Residents within ${data.settings.threshold} minutes of a clinic`,
    takeaway: `With 5 new clinics, k-median covers ${k5.kmedian_within}% of residents, k-center ${k5.kcenter_within}% ` +
      `and random sites ${k5.random_within}%. Each objective wins on its own measure.`,
    legend: methodLegend,
    build: (el) => lineChart(el, { series: curveSeries("within"), xLabel: "new clinics (k)", yLabel: "% of residents", xTicks: curve.map((x) => x.k), yFormat: (v) => `${v}%` }),
    table: { headers: ["k", "k-center %", "k-median %", "random %"], rows: curve.map((x) => [x.k, x.kcenter_within, x.kmedian_within, x.random_within]) },
  });

  chartCard(grid, {
    title: "Greedy compared with the true optimum",
    takeaway: `On ${ratios.instances} small instances solved exactly by brute force, greedy averaged ` +
      `${ratios.mean_ratio}x the optimal worst-case trip and never exceeded ${ratios.max_ratio}x, within the proven 2x bound.`,
    extra: h("div", { class: "stat-row" },
      h("div", { class: "stat" }, h("div", { class: "value" }, `${ratios.mean_ratio}x`), h("div", { class: "label" }, "greedy, mean ratio")),
      h("div", { class: "stat" }, h("div", { class: "value" }, `${ratios.max_ratio}x`), h("div", { class: "label" }, "greedy, worst ratio")),
      h("div", { class: "stat" }, h("div", { class: "value" }, `${ratios.pct_optimal}%`), h("div", { class: "label" }, "greedy exactly optimal")),
      h("div", { class: "stat" }, h("div", { class: "value" }, `${ratios.mean_random_ratio}x`), h("div", { class: "label" }, "random sites, mean ratio"))),
    build: (el) => barChart(el, {
      bars: ratios.histogram.map((b) => ({ label: b.bin.startsWith("optimal") ? "1.0" : b.bin.split("-")[1], value: b.count })),
      yLabel: "instances", xLabel: "greedy / optimal (each bar counts ratios up to its label)",
      valueFormat: (v) => (v ? String(v) : ""),
    }),
    table: { headers: ["Ratio bin", "Instances"], rows: ratios.histogram.map((b) => [b.bin, b.count]) },
  });

  const last = C.dijkstra[C.dijkstra.length - 1];
  chartCard(grid, {
    title: "Dijkstra grows almost linearly with the road network",
    takeaway: `${last.dijkstra_ms} ms per run on ${fmtInt(last.vertices)} vertices and ${fmtInt(last.edges)} roads. ` +
      `Time divided by (V+E) log V stays between ${Math.min(...C.dijkstra.map((x) => x.ns_per_unit))} and ` +
      `${Math.max(...C.dijkstra.map((x) => x.ns_per_unit))} ns, as O((V+E) log V) predicts.`,
    build: (el) => lineChart(el, {
      series: [{ name: "Dijkstra", color: METHOD_COLOR.kcenter, points: C.dijkstra.map((x) => [x.vertices + x.edges, x.dijkstra_ms]) }],
      xLabel: "graph size V + E", yLabel: "ms per run", yMin: 0, valueFormat: (v) => `${v} ms`,
    }),
    table: { headers: ["Towns", "V", "E", "ms per run", "ns per (V+E)logV"], rows: C.dijkstra.map((x) => [x.communities, x.vertices, x.edges, x.dijkstra_ms, x.ns_per_unit]) },
  });

  const ap = C.allpairs[C.allpairs.length - 1];
  chartCard(grid, {
    title: "All-pairs travel times: Floyd-Warshall vs repeated Dijkstra",
    takeaway: `At ${ap.vertices} vertices Floyd-Warshall took ${fmtInt(ap.floyd_warshall_ms)} ms, ` +
      `${(ap.floyd_warshall_ms / ap.repeated_dijkstra_ms).toFixed(1)}x longer than running Dijkstra from every vertex. ` +
      `On sparse road networks, V Dijkstra runs beat O(V^3).`,
    legend: [{ name: "Floyd-Warshall", color: METHOD_COLOR.kmedian }, { name: "Dijkstra from every vertex", color: METHOD_COLOR.kcenter }],
    build: (el) => lineChart(el, {
      series: [
        { name: "Floyd-Warshall", color: METHOD_COLOR.kmedian, points: C.allpairs.map((x) => [x.vertices, x.floyd_warshall_ms]) },
        { name: "Repeated Dijkstra", color: METHOD_COLOR.kcenter, points: C.allpairs.map((x) => [x.vertices, x.repeated_dijkstra_ms]) },
      ],
      xLabel: "vertices V", yLabel: "ms (log scale)", yLog: true, valueFormat: (v) => `${v} ms`,
    }),
    table: { headers: ["V", "E", "Floyd-Warshall ms", "Dijkstra x V ms"], rows: C.allpairs.map((x) => [x.vertices, x.edges, x.floyd_warshall_ms, x.repeated_dijkstra_ms]) },
  });

  const bf = C.bruteforce[C.bruteforce.length - 1];
  chartCard(grid, {
    title: "Exact placement explodes as k grows",
    takeaway: `For k = ${bf.k} on ${bf.towns} towns, brute force checked ${fmtInt(bf.site_sets)} site sets in ` +
      `${fmtInt(bf.brute_force_ms)} ms; greedy took ${bf.greedy_ms} ms and was within ${(bf.greedy_radius / bf.optimal_radius).toFixed(2)}x of optimal.`,
    legend: [{ name: "Brute force", color: METHOD_COLOR.kmedian }, { name: "Greedy", color: METHOD_COLOR.kcenter }],
    build: (el) => lineChart(el, {
      series: [
        { name: "Brute force", color: METHOD_COLOR.kmedian, points: C.bruteforce.map((x) => [x.k, x.brute_force_ms]) },
        { name: "Greedy", color: METHOD_COLOR.kcenter, points: C.bruteforce.map((x) => [x.k, x.greedy_ms]) },
      ],
      xLabel: "new clinics (k)", yLabel: "ms (log scale)", yLog: true, xTicks: C.bruteforce.map((x) => x.k), valueFormat: (v) => `${v} ms`,
    }),
    table: {
      headers: ["k", "site sets", "brute force ms", "greedy ms", "optimal min", "greedy min"],
      rows: C.bruteforce.map((x) => [x.k, fmtInt(x.site_sets), x.brute_force_ms, x.greedy_ms, x.optimal_radius, x.greedy_radius]),
    },
  });

  chartCard(grid, {
    title: "Opening 5 community health centers",
    takeaway: `At the k-center sites, rural patients' cheapest care drops from ${money0(D[0].rural_mean_cost)} to ` +
      `${money0(D[1].rural_mean_cost)} and their trip from ${D[0].rural_mean_minutes} to ${D[1].rural_mean_minutes} minutes. ` +
      `The k-median sites help the average resident more (${D[2].avg_minutes} min) but leave the worst-off town at ${D[2].worst_minutes} min.`,
    legend: [{ name: "Current", color: NEUTRAL }, { name: "+5 at k-center sites", color: METHOD_COLOR.kcenter }, { name: "+5 at k-median sites", color: METHOD_COLOR.kmedian }],
    build: (el) => barChart(el, {
      bars: [
        { label: "Current", value: D[0].rural_mean_cost, color: NEUTRAL },
        { label: "k-center", value: D[1].rural_mean_cost, color: METHOD_COLOR.kcenter },
        { label: "k-median", value: D[2].rural_mean_cost, color: METHOD_COLOR.kmedian },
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
