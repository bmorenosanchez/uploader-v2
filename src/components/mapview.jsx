import React from "react";
import * as d3 from "d3";
import * as topojson from "topojson-client";
import { Icon, Spinner, cellStatus, cellPrimary } from "./icons.jsx";
import { decompose, emptyRepositionOrigins, emptyRepositionDestinations, bookingSplit } from "./explainer.jsx";

// ──────────────────────────────────────────────────────────────
// Map view — real US map (d3 albersUsa, us-atlas TopoJSON),
// auto-fit on load, pan + zoom controls, same hover tooltip.
// ──────────────────────────────────────────────────────────────

// Region centroids (lat/lon). Projected at render time via d3.geoAlbersUsa().
const REGION_COORDS = {
  "NE-C":           { lat: 41.2,  lon: -99.0  },
  "NE-E":           { lat: 41.1,  lon: -96.2  },
  "CHICAGO":        { lat: 41.88, lon: -87.63 },
  "PA-C":           { lat: 40.8,  lon: -77.8  },
  "WEST":           { lat: 39.5,  lon: -116.0 },
  "NJ-S/PA-SE/DE":  { lat: 39.75, lon: -75.3  },
  "FL":             { lat: 28.3,  lon: -82.0  },
  "GA-N":           { lat: 34.0,  lon: -84.0  },
  "TX-N":           { lat: 32.9,  lon: -97.1  },
  "OH":             { lat: 40.0,  lon: -82.9  },
  "IN":             { lat: 39.9,  lon: -86.2  },
  "TN/AL-N/MS-N":   { lat: 34.8,  lon: -87.5  },
};

// us-atlas states-albers-10m is pre-projected into a 975×610 viewBox.
const VB = { w: 975, h: 610 };
const ATLAS_URL = "https://cdn.jsdelivr.net/npm/us-atlas@3/states-albers-10m.json";
const COUNTIES_URL = "https://cdn.jsdelivr.net/npm/us-atlas@3/counties-albers-10m.json";

// ── Region → geography mapping (choropleth mode) ──────────────────
// Two-tier resolution: a county-level override wins, otherwise fall
// back to its 2-digit state FIPS. Counties that match neither stay
// neutral (rendered as the default basemap fill).
const STATE_REGION = {
  "17": "CHICAGO",          // IL
  "39": "OH",
  "18": "IN",
  "12": "FL",
  "47": "TN/AL-N/MS-N",     // whole TN
  "34": "NJ-S/PA-SE/DE",    // whole NJ
  "10": "NJ-S/PA-SE/DE",    // whole DE
  "31": "NE-C",             // NE default — eastern NE counties override → NE-E
  "42": "PA-C",             // PA default — southeast PA counties override → NJ-S/PA-SE/DE
  // WEST: CA, NV, AZ, UT, OR, WA, ID, MT, WY, CO
  "06": "WEST", "32": "WEST", "04": "WEST", "49": "WEST", "41": "WEST",
  "53": "WEST", "16": "WEST", "30": "WEST", "56": "WEST", "08": "WEST",
};

// County overrides grouped by region for readability. Flattened into
// a flat fips→region map below. 5-digit FIPS = state(2) + county(3).
const COUNTY_OVERRIDES_BY_REGION = {
  // Eastern Nebraska — Omaha + the eastern third of the state.
  "NE-E": [
    "31055","31153","31109","31025","31131","31127","31147","31133",
    "31097","31067","31095","31151","31155","31177","31021","31053",
    "31173","31043","31039","31167","31119","31179","31139","31027",
    "31107","31003","31011","31141","31037","31023","31143","31159",
    "31185","31059","31169","31129",
  ],
  // Northern Georgia — Atlanta metro + Appalachian foothills.
  "GA-N": [
    "13121","13089","13135","13067","13057","13117","13139","13015",
    "13223","13097","13045","13143","13233","13115","13055","13295",
    "13047","13313","13213","13123","13227","13085","13187","13311",
    "13137","13257","13011","13157","13195","13147","13119","13281",
    "13291","13111","13241","13063","13151","13247","13217","13013",
    "13297","13219","13059","13113","13077","13255","13231","13171",
  ],
  // North Texas — DFW + Panhandle + far-north tier.
  "TX-N": [
    // DFW + tier
    "48113","48439","48085","48121","48397","48257","48139","48251",
    "48367","48221","48497","48485","48181","48097","48337","48077",
    "48009","48487","48197","48277","48147","48387","48037","48155",
    "48101","48345","48269","48275","48207","48433","48447","48503","48237","48023",
    // Panhandle
    "48375","48381","48303","48189","48233","48341","48065","48211",
    "48483","48117","48069","48437","48075","48191","48129","48087",
    "48045","48153","48107","48125","48421","48195","48357","48295",
    "48111","48205","48359","48393","48179","48011","48369","48065",
  ],
  // TN-AL-N-MS-N composite — whole TN handled via STATE_REGION;
  // northern Alabama counties + northern Mississippi counties listed here.
  "TN/AL-N/MS-N": [
    // North AL
    "01083","01089","01071","01077","01033","01079","01103","01095",
    "01049","01019","01043","01055","01009","01115","01015","01029",
    "01121","01027","01111","01127","01133","01093","01075","01057",
    "01125","01107","01073","01117","01007",
    // North MS
    "28033","28137","28143","28139","28003","28141","28117","28081",
    "28057","28115","28145","28009","28093","28071","28107","28119",
    "28027","28011","28133","28135","28161","28013","28017","28095",
    "28025","28087","28105","28155","28019","28097","28015","28043",
    "28083","28151","28051","28053",
  ],
  // Southeast PA — Philadelphia + 4 collar counties.
  "NJ-S/PA-SE/DE": [
    "42101","42017","42091","42045","42029",
  ],
};

const COUNTY_OVERRIDES = Object.fromEntries(
  Object.entries(COUNTY_OVERRIDES_BY_REGION).flatMap(
    ([region, counties]) => counties.map(c => [c, region])
  )
);

const regionForFips = (fips) => {
  const f = String(fips).padStart(5, "0");
  return COUNTY_OVERRIDES[f] || STATE_REGION[f.slice(0, 2)] || null;
};

// d3.geoAlbersUsa().scale(1300).translate([487.5, 305]) matches the atlas
function makeProjection() {
  return d3.geoAlbersUsa().scale(1300).translate([VB.w / 2, VB.h / 2]);
}

function MapView({
  data,
  selectedDay,
  setSelectedDay,
  isLaunched,
  actionableCell,
  launchAgent,
  launchDay,
  onCellEnter,
  onCellLeave,
  selectedCell,
  setSelectedCell,
  setExpandedRegion,
  expandedRegion,
  tweaks,
  updateTweak,
  addCustomRegion,
  overrideMap: overrideMapProp,
  setOverrideMap: setOverrideMapProp,
}) {
  const wrapRef = React.useRef(null);
  const svgRef = React.useRef(null);
  const [atlas, setAtlas] = React.useState(null);
  const [atlasErr, setAtlasErr] = React.useState(null);
  const [counties, setCounties] = React.useState(null);
  // Raw counties topojson — needed to compute the region-boundary mesh,
  // which uses topojson.mesh() with a predicate that filters arcs to those
  // separating two different regions.
  const [countiesTopo, setCountiesTopo] = React.useState(null);
  const isChoropleth = tweaks.mapVisualization === "choropleth";
  const isBuild = tweaks.mapVisualization === "build";
  // Both modes need the county polygons.
  const needsCounties = isChoropleth || isBuild;
  // Build mode: session-local edits to the region geography. Each entry is
  // `fips → regionId | null` (null = explicit "unassigned"; missing key
  // means fall back to the hardcoded default mapping).
  // Lifted-state pattern: when the parent supplies overrideMap +
  // setOverrideMap as props, use those (so paint persists across tab
  // switches). Otherwise fall back to local state (component still works
  // standalone).
  const [localOverrideMap, setLocalOverrideMap] = React.useState({});
  const overrideMap = overrideMapProp ?? localOverrideMap;
  const setOverrideMap = setOverrideMapProp ?? setLocalOverrideMap;
  // Currently-active "paint brush" — clicking a county assigns this region.
  // null means eraser (unassigns the county).
  const [activeRegion, setActiveRegion] = React.useState(null);
  const [exportToast, setExportToast] = React.useState(null);

  const resolveRegion = (fips) => {
    const f = String(fips).padStart(5, "0");
    if (Object.prototype.hasOwnProperty.call(overrideMap, f)) {
      return overrideMap[f]; // may be null = explicit unassigned
    }
    return regionForFips(f);
  };

  const paintCounty = (fips, shiftKey) => {
    const f = String(fips).padStart(5, "0");
    setOverrideMap(prev => {
      const next = { ...prev };
      const apply = (cf) => {
        if (activeRegion === null) {
          // Eraser: explicit null overrides the default mapping.
          next[cf] = null;
        } else {
          next[cf] = activeRegion;
        }
      };
      if (shiftKey && counties) {
        const stateFips = f.slice(0, 2);
        counties.forEach(c => { if (c.id.slice(0, 2) === stateFips) apply(c.id); });
      } else {
        apply(f);
      }
      return next;
    });
  };

  const exportRegionMap = () => {
    if (!counties) return;
    // Group every assigned county by region so the result can be pasted back
    // into mapview.jsx as the new COUNTY_OVERRIDES_BY_REGION constant.
    const byRegion = {};
    counties.forEach(c => {
      const rid = resolveRegion(c.id);
      if (!rid) return;
      (byRegion[rid] = byRegion[rid] || []).push(c.id);
    });
    Object.values(byRegion).forEach(arr => arr.sort());
    const json = JSON.stringify(byRegion, null, 2);
    navigator.clipboard.writeText(json).then(
      () => {
        const total = Object.values(byRegion).reduce((s, a) => s + a.length, 0);
        setExportToast(`Copied ${total} counties across ${Object.keys(byRegion).length} regions to clipboard`);
        setTimeout(() => setExportToast(null), 2400);
      },
      () => setExportToast("Copy failed — clipboard blocked")
    );
  };

  const resetOverrides = () => setOverrideMap({});

  // Shift+A drag-paint: hold Shift AND the "A" key, then mousedown + drag to
  // smear the active region across every county the cursor enters. Releasing
  // either key (or the mouse) ends the drag. Lets the user paint a region
  // boundary by sweeping instead of clicking each county.
  const paintDragRef = React.useRef({ active: false, lastFips: null });
  // Whether the modifier keys are currently held. Updated by window-level
  // keydown/keyup so the check is independent of any specific event source.
  const keysHeldRef = React.useRef({ shift: false, a: false });
  // When mousedown initiates a drag-paint, the subsequent click event would
  // otherwise also fire (with shiftKey true) and paint the whole state on top
  // of the drag. This flag tells the click handler to skip that one event.
  const suppressClickRef = React.useRef(false);

  React.useEffect(() => {
    const endDrag = () => {
      paintDragRef.current.active = false;
      paintDragRef.current.lastFips = null;
    };
    const onMouseUp = () => {
      endDrag();
      // The click event (if any) fires synchronously right after this mouseup
      // and needs to see suppressClickRef to bail. Defer the reset so the
      // flag survives long enough for the click handler, then clears for
      // future independent clicks.
      setTimeout(() => { suppressClickRef.current = false; }, 0);
    };
    const onKeyDown = (e) => {
      if (e.key === "Shift") keysHeldRef.current.shift = true;
      else if (e.key === "a" || e.key === "A") keysHeldRef.current.a = true;
    };
    const onKeyUp = (e) => {
      if (e.key === "Shift") keysHeldRef.current.shift = false;
      else if (e.key === "a" || e.key === "A") keysHeldRef.current.a = false;
      // If a required modifier was lifted mid-drag, stop painting now.
      if (paintDragRef.current.active &&
          (!keysHeldRef.current.shift || !keysHeldRef.current.a)) {
        endDrag();
      }
    };
    // If the window loses focus mid-drag the OS swallows the keyup, leaving
    // the ref stuck "held". Reset everything on blur as a safety net.
    const onBlur = () => {
      keysHeldRef.current.shift = false;
      keysHeldRef.current.a = false;
      endDrag();
    };
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  // Region-boundary mesh — a single path that traces every arc where two
  // adjacent counties belong to different regions (or where one is
  // unassigned). Drawn over the state mesh in choropleth/build modes so the
  // visual edge of each region reads as a continuous heavier outline.
  // Recomputed only when the counties topology or the user's override map
  // changes; the underlying topojson.mesh walk is fast (~few ms for ~3000
  // counties).
  const regionMeshD = React.useMemo(() => {
    if (!countiesTopo) return null;
    const obj = countiesTopo.objects.counties;
    const path = d3.geoPath();
    const meshFeature = topojson.mesh(countiesTopo, obj, (a, b) => {
      const fa = String(a.id).padStart(5, "0");
      const fb = String(b.id).padStart(5, "0");
      const ra = Object.prototype.hasOwnProperty.call(overrideMap, fa)
        ? overrideMap[fa] : regionForFips(fa);
      const rb = Object.prototype.hasOwnProperty.call(overrideMap, fb)
        ? overrideMap[fb] : regionForFips(fb);
      return ra !== rb;
    });
    return path(meshFeature);
  }, [countiesTopo, overrideMap]);

  // Geometric center of each region's currently-assigned counties. Used as
  // the anchor for pill / circle markers in all three modes so the label
  // sits inside the actual shape and follows it when the user paints in
  // build mode. Counties are pre-projected (Albers USA in a 975×610 viewBox),
  // so d3.geoPath() with identity returns planar pixel centroids — same
  // coordinate space as everything else in the SVG.
  const regionCenters = React.useMemo(() => {
    if (!countiesTopo) return {};
    const geoms = countiesTopo.objects.counties.geometries;
    const byRegion = {};
    geoms.forEach(g => {
      const fips = String(g.id).padStart(5, "0");
      const rid = Object.prototype.hasOwnProperty.call(overrideMap, fips)
        ? overrideMap[fips]
        : regionForFips(fips);
      if (!rid) return;
      (byRegion[rid] = byRegion[rid] || []).push(g);
    });
    const path = d3.geoPath();
    const out = {};
    Object.entries(byRegion).forEach(([rid, gs]) => {
      const merged = topojson.merge(countiesTopo, gs);
      const c = path.centroid(merged);
      if (Number.isFinite(c[0]) && Number.isFinite(c[1])) {
        out[rid] = { x: c[0], y: c[1] };
      }
    });
    return out;
  }, [countiesTopo, overrideMap]);
  // Initial zoom sits at 72% (28% out for breathing room). Scaling is about
  // origin (0,0) of the <g>, so at k < 1 we seed x/y to keep the viewBox
  // center fixed — otherwise the shrunk map drifts into the top-left corner.
  // Y gets a small upward nudge (INITIAL_Y_OFFSET) so the US outline sits
  // slightly higher in the viewport, leaving room under for the legend.
  const INITIAL_K = 0.72;
  const INITIAL_Y_OFFSET = -40; // negative = map shifts up
  const centeredTransform = (k, yOffset = 0) => ({
    k,
    x: (1 - k) * VB.w / 2,
    y: (1 - k) * VB.h / 2 + yOffset,
  });
  const [transform, setTransform] = React.useState(() => centeredTransform(INITIAL_K, INITIAL_Y_OFFSET));
  // Hovered arc — populated on mouseover of an arc's invisible hit-target so
  // the user gets a tooltip explaining the lane (origin → dest, schedule, kind).
  const [hoverArc, setHoverArc] = React.useState(null);

  // Load the TopoJSON once
  React.useEffect(() => {
    let cancelled = false;
    fetch(ATLAS_URL)
      .then(r => r.json())
      .then(j => {
        if (cancelled) return;
        try {
          const states = topojson.feature(j, j.objects.states);
          const nation = topojson.feature(j, j.objects.nation);
          const mesh   = topojson.mesh(j, j.objects.states, (a, b) => a !== b);
          const path = d3.geoPath();
          setAtlas({
            statePaths: states.features.map(f => ({ id: f.id, name: f.properties.name, d: path(f) })),
            nationPath: path(nation),
            meshPath: path(mesh),
          });
        } catch (e) {
          setAtlasErr(String(e));
        }
      })
      .catch(e => { if (!cancelled) setAtlasErr(String(e)); });
    return () => { cancelled = true; };
  }, []);

  // Lazy-load county polygons the first time the user enters choropleth mode.
  // Counties are large (~1MB) so we only fetch them on demand. Both atlases
  // share the same Albers USA projection + 975×610 viewBox so they composite
  // without re-projection.
  React.useEffect(() => {
    // Load unconditionally on mount: regionCenters needs the topology even
    // in Circles mode so pill/circle positions match across the toggle.
    if (counties) return;
    let cancelled = false;
    fetch(COUNTIES_URL)
      .then(r => r.json())
      .then(j => {
        if (cancelled) return;
        try {
          const feats = topojson.feature(j, j.objects.counties);
          const path = d3.geoPath();
          setCounties(feats.features.map(f => ({ id: String(f.id).padStart(5, "0"), d: path(f) })));
          setCountiesTopo(j);
        } catch (e) {
          // non-fatal — choropleth falls back to the state basemap
          console.error("counties atlas failed:", e);
        }
      })
      .catch(e => console.error("counties fetch failed:", e));
    return () => { cancelled = true; };
  }, [counties]);

  // Project region points once
  const projected = React.useMemo(() => {
    const proj = makeProjection();
    const out = {};
    Object.entries(REGION_COORDS).forEach(([id, {lat, lon}]) => {
      const p = proj([lon, lat]);
      out[id] = p ? { x: p[0], y: p[1] } : null;
    });
    return out;
  }, []);

  const d = data.days[selectedDay];

  // Screen-constant scale factor: the inner <g> gets `scale(transform.k)`
  // applied, so every viewBox unit counter-scales by 1/k to stay the same
  // size on screen. We bake this into the sizing math so simulation and
  // render agree — otherwise the render draws bigger circles than collision
  // detection thought were colliding.
  const cs = 1 / transform.k;

  // Node sizing — fixed mapping so the same value always produces the same
  // circle (value of 3 looks the same whether the day's max is 5 or 15).
  // Radius scales with sqrt(value) so area is linear in value — perceptually
  // the "right" encoding for a count. On-plan cells use a flat default.
  const R_PER_SQRT = 11;      // pre-cs radius per unit of sqrt(value)
  const MAX_R = 56;           // safety cap so a freak value can't swamp the map
  const ON_PLAN_R = 30;       // fits the "✓ On plan" label at fontSize 11
  const sizingValue = (cell, primary) => {
    if (primary.kind === "pill") return 0;          // "On plan" pill → default
    if (primary.color === "ok") return 0;           // "N on plan" → default
    const n = Math.abs(parseInt(String(primary.value).replace(/^\+/, ""), 10));
    return Number.isFinite(n) ? n : 0;
  };
  const valueByRegion = {};
  data.regions.forEach(r => {
    valueByRegion[r.id] = sizingValue(
      data.cells[r.id][selectedDay],
      cellPrimary(data.cells[r.id][selectedDay], tweaks.primaryMetric)
    );
  });
  const rFor = (v) => {
    const base = v <= 0 ? ON_PLAN_R : Math.min(MAX_R, R_PER_SQRT * Math.sqrt(v));
    return base * cs;
  };

  const rawNodes = data.regions.map(r => {
    const c = data.cells[r.id][selectedDay];
    // Prefer the live geometric center of the assigned counties; fall back
    // to the hardcoded projected centroid before the counties topojson has
    // arrived (or for a region with zero assigned counties).
    const p = regionCenters[r.id] || projected[r.id];
    if (!p) return null;
    const status = cellStatus(c);
    const dec = decompose(c);
    const shortCount = Math.max(0, c.target - c.balance);
    const committedShort = Math.min(c.customerLoadsIncoming, shortCount);
    const toProcure = Math.max(0, shortCount - committedShort);
    return {
      r, c, status, dec, toProcure, shortCount,
      x: p.x, y: p.y,          // simulated position
      ox: p.x, oy: p.y,        // anchor (true projected centroid)
      radius: rFor(valueByRegion[r.id]),
    };
  }).filter(Boolean);

  // De-overlap pass — relax nodes apart using a small iterative simulation,
  // weakly tethered to their true centroid so they don't wander far.
  // Deterministic: same inputs → same output, so render is stable.
  //   PADDING larger → more gap between circles.
  //   TETHER lower  → more willingness to drift from centroid to clear space.
  //   ITER higher   → more likely to settle before rendering.
  // PADDING is in viewBox units (already pre-cs-scaled via the same factor
  // baked into radii), so the visual gap on screen stays ~7px regardless of
  // zoom.
  const PADDING = 6 * cs;
  const TETHER = 0.04;
  // Skip the simulation in choropleth mode — circles aren't rendered, so
  // node positions stay at their true centroids (used only for label/arc anchors).
  // Skip the simulation in choropleth/build modes — circles aren't rendered.
  const ITER = (isChoropleth || isBuild) ? 0 : 160;
  for (let iter = 0; iter < ITER; iter++) {
    // repulsion: resolve pairwise overlaps
    for (let i = 0; i < rawNodes.length; i++) {
      for (let j = i + 1; j < rawNodes.length; j++) {
        const a = rawNodes[i], b = rawNodes[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        let dist = Math.sqrt(dx*dx + dy*dy);
        const minDist = a.radius + b.radius + PADDING;
        if (dist < minDist && dist > 0.0001) {
          const overlap = (minDist - dist) / 2;
          const ux = dx / dist, uy = dy / dist;
          a.x -= ux * overlap;
          a.y -= uy * overlap;
          b.x += ux * overlap;
          b.y += uy * overlap;
        } else if (dist <= 0.0001) {
          // exact overlap — nudge deterministically by index
          a.x -= 0.5; b.x += 0.5;
        }
      }
    }
    // tether: pull back toward true centroid
    for (const n of rawNodes) {
      n.x += (n.ox - n.x) * TETHER;
      n.y += (n.oy - n.y) * TETHER;
    }
  }
  const nodes = rawNodes;

  // Node lookup so focused inflow/outflow arcs connect the displaced circle
  // centers (after the anti-overlap relax) rather than the raw centroids.
  const nodeById = {};
  nodes.forEach(n => { nodeById[n.r.id] = n; });

  // Per-region status + graduated intensity for choropleth mode.
  // Hue encodes status (red/blue/green via fillFor); opacity scales with
  // valueByRegion so regions with bigger gaps read deeper. On-plan and
  // zero-value cells get a flat low intensity so they're still visible
  // but don't compete with the actionable areas.
  const dayMaxVal = Math.max(0, ...data.regions.map(r => valueByRegion[r.id] || 0));
  const regionViz = {};
  nodes.forEach(n => {
    const kind = n.status.kind === "deficit" && n.toProcure === 0 ? "balanced" : n.status.kind;
    const v = valueByRegion[n.r.id] || 0;
    const opacity = (v <= 0 || dayMaxVal <= 0) ? 0.30 : 0.35 + 0.50 * (v / dayMaxVal);
    regionViz[n.r.id] = { kind, value: v, opacity };
  });

  // When a region is clicked, compute all of its inflow/outflow lanes around
  // the selected day — including CROSS-DAY flows, because a driver dispatched
  // on Tue typically arrives at the next region on Wed (or even Thu for long
  // lanes). We model two cross-day links per direction:
  //   Outflow: dispatched D → arrives D+1 (primary) and D+2 (long-haul).
  //   Inflow:  arrives D  ← dispatched D-1 (primary) and D-2 (long-haul).
  // Reciprocal pairs render on opposite perpendicular offsets so A↔B stays
  // readable.
  const focusedRegion = selectedCell && selectedCell.day === selectedDay
    ? data.regions.find(r => r.id === selectedCell.regionId)
    : null;
  const focusedFlows = (() => {
    if (!focusedRegion) return null;
    const fid = focusedRegion.id;
    const out = [];
    const inn = [];
    // Walk ±1 and ±2 day transit offsets. ±1 is primary (full amt), ±2 is
    // long-haul (partial amt — roughly 35% of the lane volume).
    const transitOffsets = [
      { delta: 1, share: 1.0, kind: "primary" },
      { delta: 2, share: 0.35, kind: "long" },
    ];
    transitOffsets.forEach(({ delta, share, kind }) => {
      // Outflow: drivers dispatched on selectedDay arriving on selectedDay+delta.
      // The outLanes data is a per-day list; we use THIS day's outLanes and
      // stamp the arrival day as selectedDay + delta.
      if (delta === 1) {
        // Primary 1-day transit uses the real outLanes amt.
        const flow = data.flows[fid] && data.flows[fid][selectedDay];
        (flow?.outLanes || []).forEach(l => {
          if (l.region !== fid && nodeById[l.region]) {
            out.push({ from: fid, to: l.region, amt: l.amt, sourceDay: selectedDay, destDay: selectedDay + delta, kind });
          }
        });
      } else {
        // Long-haul (+2): skim a share of the amt so the user still sees
        // something arriving two days out without double-counting.
        const flow = data.flows[fid] && data.flows[fid][selectedDay];
        (flow?.outLanes || [])
          .filter(l => l.amt >= 3)          // only surface for lanes with volume
          .slice(0, 2)                       // cap so the map doesn't get noisy
          .forEach(l => {
            if (l.region !== fid && nodeById[l.region]) {
              const amt = Math.max(1, Math.round(l.amt * share));
              out.push({ from: fid, to: l.region, amt, sourceDay: selectedDay, destDay: selectedDay + delta, kind });
            }
          });
      }
      // Inflow mirrors — source dispatched delta days before selectedDay.
      const srcDay = selectedDay - delta;
      if (srcDay < 0) return;
      data.regions.forEach(r => {
        if (r.id === fid) return;
        const f = data.flows[r.id] && data.flows[r.id][srcDay];
        (f?.outLanes || []).forEach(l => {
          if (l.region !== fid) return;
          if (delta === 1) {
            inn.push({ from: r.id, to: fid, amt: l.amt, sourceDay: srcDay, destDay: selectedDay, kind });
          } else if (l.amt >= 3) {
            const amt = Math.max(1, Math.round(l.amt * share));
            inn.push({ from: r.id, to: fid, amt, sourceDay: srcDay, destDay: selectedDay, kind });
          }
        });
      });
    });
    // Empty repositioning — split into two Sankey-aligned movement types:
    //   inbound empties  → "Empty movements" (purple) — drivers arriving
    //                      without a load (covering this region's gaps).
    //   outbound empties → "Driver events"   (red)    — drivers leaving
    //                      this region without a load to cover elsewhere.
    const empty = [];        // inbound empty movements
    const driverEvents = []; // outbound driver events
    const focusedCell = data.cells[fid][selectedDay];
    if (focusedCell.empties > 0) {
      const focusedFlow = data.flows[fid] && data.flows[fid][selectedDay];
      const origins = emptyRepositionOrigins(focusedRegion, data.days[selectedDay], focusedCell.empties, focusedFlow);
      const srcDay = Math.max(0, selectedDay - 1);
      origins.forEach(o => {
        if (!nodeById[o.region]) return; // origin not in top-12; skip arc
        empty.push({ from: o.region, to: fid, amt: o.amt, sourceDay: srcDay, destDay: selectedDay, kind: "empty" });
      });
      // Outbound driver-event repositions — same total empties count, drawn
      // as outflow arcs to the destinations the focused region's empties go
      // to. The destination day is one day after dispatch.
      const destinations = emptyRepositionDestinations(focusedRegion, data.days[selectedDay], focusedCell.empties, focusedFlow);
      const destDay = Math.min(data.days.length - 1, selectedDay + 1);
      destinations.forEach(o => {
        if (!nodeById[o.region]) return;
        driverEvents.push({ from: fid, to: o.region, amt: o.amt, sourceDay: selectedDay, destDay, kind: "driverEvent" });
      });
    }
    // Collapse to a single arc per (from→to) corridor. Primary + long-haul
    // are an artificial split of the same lane, so we sum amounts and keep
    // the primary's destDay/kind. When a load arc and an empty/driver-event
    // arc share the same (from→to), the load arc wins — a directional pair
    // should render as ONE line.
    const mergePair = (arcs) => {
      const map = new Map();
      arcs.forEach(a => {
        const k = `${a.from}|${a.to}`;
        const prev = map.get(k);
        if (!prev) {
          map.set(k, { ...a });
        } else {
          prev.amt += a.amt;
          // Prefer the primary kind/destDay so the label reads "+1 day".
          if (a.kind === "primary") {
            prev.kind = a.kind;
            prev.destDay = a.destDay;
          }
        }
      });
      return Array.from(map.values());
    };
    const dedOut = mergePair(out);
    const dedInn = mergePair(inn);
    const outPairs = new Set(dedOut.map(a => `${a.from}|${a.to}`));
    const innPairs = new Set(dedInn.map(a => `${a.from}|${a.to}`));
    const dedDriver = driverEvents.filter(a => !outPairs.has(`${a.from}|${a.to}`));
    const dedEmpty = empty.filter(a => !innPairs.has(`${a.from}|${a.to}`));
    return { out: dedOut, inn: dedInn, empty: dedEmpty, driverEvents: dedDriver };
  })();

  const deficitCountForDay = (dayIdx) =>
    data.regions.filter(rg => actionableCell(rg.id, dayIdx) && !isLaunched(rg.id, dayIdx)).length;

  const fillFor = (kind, colorMode) => {
    if (kind === "deficit") return colorMode === "singleAccent" ? "var(--primary)" : "var(--danger)";
    if (kind === "surplus") return "var(--primary)";
    return "var(--success)";
  };
  const softFor = (kind, colorMode) => {
    if (kind === "deficit") return colorMode === "singleAccent" ? "var(--primary-soft)" : "var(--danger-soft)";
    if (kind === "surplus") return "var(--primary-soft)";
    return "var(--success-soft)";
  };

  const counts = {
    deficit: nodes.filter(n => n.status.kind === "deficit" && n.toProcure > 0).length,
    onPlan:  nodes.filter(n => n.status.kind === "balanced" || (n.status.kind==="deficit" && n.toProcure===0)).length,
    surplus: nodes.filter(n => n.status.kind === "surplus").length,
  };

  const selected = selectedCell && selectedCell.day === selectedDay
    ? nodes.find(n => n.r.id === selectedCell.regionId) : null;

  // ——— Pan/Zoom ———
  // transform: k=scale, x/y=translate (applied to inner <g>)
  // Mouse wheel: zoom around cursor. Drag: pan.
  const MIN_K = 0.6, MAX_K = 6;
  const clampK = (k) => Math.max(MIN_K, Math.min(MAX_K, k));

  const applyZoom = (k, x, y) => {
    // Clamp translation relative to the centered position at the given zoom
    // — this keeps the map on-screen while allowing reasonable panning at
    // any k. Range is wider than half a viewBox so the user can nudge the
    // map around without hitting invisible walls.
    const cx = (1 - k) * VB.w / 2;
    const cy = (1 - k) * VB.h / 2;
    const rangeX = VB.w * 0.55;
    const rangeY = VB.h * 0.55;
    return {
      k,
      x: Math.max(cx - rangeX, Math.min(cx + rangeX, x)),
      y: Math.max(cy - rangeY, Math.min(cy + rangeY, y)),
    };
  };

  const onWheel = (e) => {
    e.preventDefault();
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    // mouse position in viewBox coords
    const mx = ((e.clientX - rect.left) / rect.width) * VB.w;
    const my = ((e.clientY - rect.top) / rect.height) * VB.h;
    const delta = -e.deltaY;
    const factor = Math.exp(delta * 0.0015);
    const newK = clampK(transform.k * factor);
    // keep point under cursor stable: (mx - x) / k == (mx - x') / k'
    const nx = mx - (mx - transform.x) * (newK / transform.k);
    const ny = my - (my - transform.y) * (newK / transform.k);
    setTransform(applyZoom(newK, nx, ny));
  };

  const dragState = React.useRef({ on: false, sx: 0, sy: 0, ox: 0, oy: 0 });
  const onMouseDown = (e) => {
    if (e.button !== 0) return;
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    dragState.current = {
      on: true,
      sx: e.clientX, sy: e.clientY,
      ox: transform.x, oy: transform.y,
      scaleX: VB.w / rect.width,
      scaleY: VB.h / rect.height,
    };
  };
  const onMouseMove = (e) => {
    const s = dragState.current;
    if (!s.on) return;
    const dx = (e.clientX - s.sx) * s.scaleX;
    const dy = (e.clientY - s.sy) * s.scaleY;
    setTransform(t => applyZoom(t.k, s.ox + dx, s.oy + dy));
  };
  const onMouseUp = () => { dragState.current.on = false; };

  React.useEffect(() => {
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, []);

  // React's onWheel is registered as a passive listener, so e.preventDefault()
  // is ignored and the page scrolls behind the map. Attach the wheel handler
  // natively with passive:false to keep the wheel/pinch contained to zoom.
  React.useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [transform]);

  const zoomIn = () => {
    const newK = clampK(transform.k * 1.4);
    const cx = VB.w / 2, cy = VB.h / 2;
    const nx = cx - (cx - transform.x) * (newK / transform.k);
    const ny = cy - (cy - transform.y) * (newK / transform.k);
    setTransform(applyZoom(newK, nx, ny));
  };
  const zoomOut = () => {
    const newK = clampK(transform.k / 1.4);
    const cx = VB.w / 2, cy = VB.h / 2;
    const nx = cx - (cx - transform.x) * (newK / transform.k);
    const ny = cy - (cy - transform.y) * (newK / transform.k);
    setTransform(applyZoom(newK, nx, ny));
  };
  const reset = () => setTransform(centeredTransform(INITIAL_K, INITIAL_Y_OFFSET));
  // `cs` (counter-scale) is defined earlier alongside the sizing math so
  // simulation radii and render radii use the same factor.

  return (
    <div className="map-view">
      {/* Day strip */}
      <div className="map-day-strip">
        {data.days.map((dd, i) => {
          const need = deficitCountForDay(i);
          const total = data.regions.filter(rg => actionableCell(rg.id, i)).length;
          const allDone = total > 0 && need === 0;
          const active = i === selectedDay;
          return (
            <button
              key={i}
              className={"map-day-chip" + (active ? " active" : "")}
              onClick={() => setSelectedDay(i)}
            >
              <span className="lbl">{dd.label}</span>
              <span className="dt">{dd.date}</span>
              {total > 0 && (
                <span className={"pip" + (allDone ? " done" : need > 0 ? " warn" : "")}>
                  {allDone ? <Spinner/> : need}
                </span>
              )}
            </button>
          );
        })}
        <div style={{flex:1}}/>
        <div className="view-toggle" role="tablist" aria-label="Map visualization">
          <button
            className={"view-toggle-btn" + (!isChoropleth && !isBuild ? " on" : "")}
            onClick={() => updateTweak && updateTweak("mapVisualization", "circles")}
            role="tab"
            aria-selected={!isChoropleth && !isBuild}
          >
            Circles
          </button>
          <button
            className={"view-toggle-btn" + (isChoropleth ? " on" : "")}
            onClick={() => updateTweak && updateTweak("mapVisualization", "choropleth")}
            role="tab"
            aria-selected={isChoropleth}
          >
            Choropleth
          </button>
          <button
            className={"view-toggle-btn" + (isBuild ? " on" : "")}
            onClick={() => updateTweak && updateTweak("mapVisualization", "build")}
            role="tab"
            aria-selected={isBuild}
          >
            Build
          </button>
        </div>
        <button
          className="btn btn-primary btn-sm"
          onClick={(e)=>launchDay(selectedDay, e)}
          disabled={deficitCountForDay(selectedDay)===0}
        >
          <Icon.target/> Launch {deficitCountForDay(selectedDay)} for {d.label}
        </button>
      </div>

      <div className="map-canvas-wrap" ref={wrapRef}>
        <svg
          ref={svgRef}
          className="map-svg"
          viewBox={`0 0 ${VB.w} ${VB.h}`}
          preserveAspectRatio="xMidYMid meet"
          onMouseDown={onMouseDown}
          style={{cursor: dragState.current.on ? "grabbing" : "grab"}}
        >
          <defs>
            <pattern id="mapGrid" width="32" height="32" patternUnits="userSpaceOnUse">
              <path d="M 32 0 L 0 0 0 32" fill="none" stroke="var(--border)" strokeWidth="0.5"/>
            </pattern>
            <filter id="nodeShadow" x="-50%" y="-50%" width="200%" height="200%">
              <feDropShadow dx="0" dy="2" stdDeviation="3" floodOpacity="0.12"/>
            </filter>
            {/* Arrow heads keyed to the Sankey movement types so the map
                and the deep-dive Sankey tell the same color story:
                booked = green, expected committed = blue, driver event = red. */}
            <marker id="arrow-booked" viewBox="0 0 10 10" refX="9" refY="5"
                    markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--success)"/>
            </marker>
            <marker id="arrow-expected" viewBox="0 0 10 10" refX="9" refY="5"
                    markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--primary)"/>
            </marker>
            <marker id="arrow-driver-event" viewBox="0 0 10 10" refX="9" refY="5"
                    markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--danger)"/>
            </marker>
            <marker id="arrow-empty-movement" viewBox="0 0 10 10" refX="9" refY="5"
                    markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--purple)"/>
            </marker>
          </defs>

          {/* Background grid */}
          <rect width={VB.w} height={VB.h} fill="url(#mapGrid)" opacity="0.5"/>

          <g transform={`translate(${transform.x} ${transform.y}) scale(${transform.k})`}>
            {/* Basemap */}
            {atlas ? (
              <g className="basemap">
                <path d={atlas.nationPath} fill="var(--bg-soft)" stroke="none"/>
                {/* Default neutral fill — covers all states. In choropleth
                    mode the colored county polygons render on top of this,
                    leaving regionless states (NY, NM, ...) at the neutral fill. */}
                {atlas.statePaths.map(s => (
                  <path key={s.id} d={s.d} fill="var(--surface)" stroke="var(--border)" strokeWidth={0.6 * cs} opacity="0.95"/>
                ))}
                {/* Choropleth fill: county polygons colored by their region's
                    status (hue) and toProcure value (opacity). State borders
                    stay visible because the state mesh draws on top below.
                    In build mode all counties are clickable (paint a region)
                    even if currently unassigned, so we render every county
                    with at least an invisible hit target. */}
                {needsCounties && counties && counties.map(cty => {
                  const rid = resolveRegion(cty.id);
                  const v = rid ? regionViz[rid] : null;
                  const fill = v ? fillFor(v.kind, tweaks.colorMode) : "var(--text)";
                  const fillOpacity = v ? v.opacity : (isBuild ? 0.001 : 0);
                  if (!isBuild && !v) return null;
                  return (
                    <path
                      key={cty.id}
                      className={isBuild ? "build-county" : undefined}
                      d={cty.d}
                      fill={fill}
                      fillOpacity={fillOpacity}
                      stroke="none"
                      pointerEvents={isBuild ? "all" : "none"}
                      onMouseDown={isBuild ? (e) => {
                        // Shift+A drag-paint: only fires while both Shift and
                        // the "A" key are physically held. Paints this county
                        // and arms the drag so subsequent county-enters paint
                        // too. We stopPropagation + preventDefault so the SVG
                        // pan handler doesn't also fire, and flag
                        // suppressClick so the trailing click event (which
                        // still has shiftKey=true) doesn't run the whole-state
                        // paint on top of the drag.
                        if (e.shiftKey && keysHeldRef.current.a) {
                          e.stopPropagation();
                          e.preventDefault();
                          paintCounty(cty.id, false);
                          paintDragRef.current.active = true;
                          paintDragRef.current.lastFips = cty.id;
                          suppressClickRef.current = true;
                        }
                      } : undefined}
                      onMouseEnter={isBuild ? () => {
                        if (!paintDragRef.current.active) return;
                        if (paintDragRef.current.lastFips === cty.id) return;
                        paintDragRef.current.lastFips = cty.id;
                        paintCounty(cty.id, false);
                      } : undefined}
                      onClick={isBuild ? (e) => {
                        if (suppressClickRef.current) {
                          suppressClickRef.current = false;
                          return;
                        }
                        e.stopPropagation();
                        paintCounty(cty.id, e.shiftKey);
                      } : undefined}
                      style={isBuild ? {cursor: "crosshair"} : undefined}
                    />
                  );
                })}
                <path d={atlas.meshPath} fill="none" stroke="var(--border-strong)" strokeWidth={0.75 * cs} strokeLinejoin="round"/>
                <path d={atlas.nationPath} fill="none" stroke="var(--text-mute)" strokeWidth={1.0 * cs} strokeLinejoin="round"/>
                {/* Region boundary — heavier outline drawn last so it wins
                    over state borders where the two coincide (e.g. FL,
                    OH, IN borders ARE region borders). */}
                {needsCounties && regionMeshD && (
                  <path
                    d={regionMeshD}
                    fill="none"
                    stroke="var(--text)"
                    strokeWidth={1.8 * cs}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    pointerEvents="none"
                  />
                )}
              </g>
            ) : (
              <g>
                <rect x={VB.w*0.1} y={VB.h*0.2} width={VB.w*0.8} height={VB.h*0.55} fill="var(--bg-subtle)" rx="12"/>
                <text x={VB.w/2} y={VB.h/2} textAnchor="middle" fill="var(--text-mute)" fontSize="16" fontFamily="IBM Plex Sans, sans-serif">
                  {atlasErr ? "Map failed to load" : "Loading map…"}
                </text>
              </g>
            )}

            {/* Arcs — only rendered when a region is focused. Ambient
                network-wide top arcs were removed; click a region to see its
                inflow / outflow / empty-reposition lanes. */}
            <g className="map-arcs">
              {/* Focused inflow / outflow / empty-reposition. Perpendicular
                  offset in opposite directions so reciprocal A↔B pairs stay
                  visually distinct (outflow arcs one side, inflow the other,
                  empty-repos further out still). Each arc is labeled with the
                  day transition so the user sees the time dimension
                  (e.g. "5 · Tue→Wed"). */}
              {focusedRegion && focusedFlows && (() => {
                // Tag each arc with `dir`, then assign a within-group index so
                // we can stack labels perpendicular to avoid clustering when
                // multiple arcs share the focused region (e.g. Chicago).
                const allArcs = [
                  ...focusedFlows.out.map(a => ({ ...a, dir: "out" })),
                  ...focusedFlows.inn.map(a => ({ ...a, dir: "in" })),
                  ...(focusedFlows.empty || []).map(a => ({ ...a, dir: "empty" })),
                  ...(focusedFlows.driverEvents || []).map(a => ({ ...a, dir: "driverEvent" })),
                ];
                // Group by direction, sort each group by partner so order is
                // deterministic and short arcs get lower stack offsets.
                const byDir = { out: [], in: [], empty: [], driverEvent: [] };
                allArcs.forEach(a => byDir[a.dir].push(a));
                Object.values(byDir).forEach(g => g.sort((a, b) => {
                  const an = (a.dir === "out" || a.dir === "driverEvent") ? a.to : a.from;
                  const bn = (b.dir === "out" || b.dir === "driverEvent") ? b.to : b.from;
                  return an.localeCompare(bn);
                }));
                const indexed = [];
                ["out", "in", "empty", "driverEvent"].forEach(dir => {
                  byDir[dir].forEach((a, i) => indexed.push({ ...a, _stack: i }));
                });
                // Reciprocal grouping — when the same two regions have an
                // outflow AND an inflow (or empty), the arcs share the same
                // corridor and their labels can collide. Group every arc by
                // the unordered region pair so a hover on any arc surfaces
                // ALL flows on that corridor in the tooltip.
                const codeOf = (rid) => data.regions.find(r => r.id === rid)?.code || rid;
                const pairKey = (a) => {
                  const x = a.from, y = a.to;
                  return x < y ? `${x}|${y}` : `${y}|${x}`;
                };
                // Classify every arc by Sankey movement type:
                //   booked         — green   (lane is mostly tendered)
                //   expected       — blue    (lane is mostly forecasted)
                //   emptyMovement  — purple  (inbound empty, driver arriving)
                //   driverEvent    — red     (outbound empty, driver leaving)
                // "Active loads need to procure" (orange) is a region-level
                // state, not a per-lane flow — it's the count of loads that
                // need to be sourced from the market. Surfaced on the focused
                // node as an orange badge, not on individual arcs.
                const classify = (a) => {
                  if (a.dir === "empty") return { movementType: "emptyMovement", split: { booked: 0, forecasted: 0 } };
                  if (a.dir === "driverEvent") return { movementType: "driverEvent", split: { booked: 0, forecasted: 0 } };
                  const fromRegion = data.regions.find(r => r.id === a.from);
                  const s = bookingSplit(fromRegion, data.days[a.sourceDay], a.to, a.amt);
                  return {
                    movementType: s.booked >= s.forecasted ? "booked" : "expected",
                    split: s,
                  };
                };
                const arcsByPair = {};
                indexed.forEach(a => {
                  const k = pairKey(a);
                  const c = classify(a);
                  (arcsByPair[k] = arcsByPair[k] || []).push({
                    dir: a.dir,
                    kind: a.kind,
                    movementType: c.movementType,
                    split: c.split,
                    fromCode: codeOf(a.from),
                    toCode: codeOf(a.to),
                    amt: a.amt,
                    sourceDay: a.sourceDay,
                    destDay: a.destDay,
                  });
                });
                // Stable order within a pair: booked → expected → procure →
                // empty → driver event (matches Sankey row order).
                const mvRank = { booked: 0, expected: 1, needToProcure: 2, emptyMovement: 3, driverEvent: 4 };
                Object.values(arcsByPair).forEach(list => list.sort((a, b) =>
                  (mvRank[a.movementType] - mvRank[b.movementType])
                ));
                return indexed.map((a, i) => {
                const p1 = nodeById[a.from];
                const p2 = nodeById[a.to];
                if (!p1 || !p2) return null;
                const dx = p2.x - p1.x, dy = p2.y - p1.y;
                const dist = Math.hypot(dx, dy);
                if (dist < 1) return null;
                const perpX = -dy / dist;
                const perpY = dx / dist;
                // Curve amount — empty reposition + long-haul transit get
                // pushed further out so they don't overlap primary flows.
                const baseCurve = Math.min(90, dist * 0.22);
                const curveMult = a.kind === "long" ? 1.8 : a.dir === "empty" ? 1.5 : 1.0;
                const curve = baseCurve * curveMult;
                // Outflow arcs to one side (+perp), inflow and empty to the
                // other (-perp) so everything coming INTO the focus sits on
                // the same side.
                const sign = a.dir === "out" ? 1 : -1;
                const mx = (p1.x + p2.x) / 2 + perpX * curve * sign;
                const my = (p1.y + p2.y) / 2 + perpY * curve * sign;
                // Trim endpoints so the arrowhead sits outside the target
                // circle rather than inside it.
                const endR = (p2?.radius || 20) + 2 * cs;
                const angleAtEnd = Math.atan2(p2.y - my, p2.x - mx);
                const ex = p2.x - Math.cos(angleAtEnd) * endR;
                const ey = p2.y - Math.sin(angleAtEnd) * endR;
                const angleAtStart = Math.atan2(my - p1.y, mx - p1.x);
                const startR = (p1?.radius || 20) + 2 * cs;
                const sx = p1.x + Math.cos(angleAtStart) * startR;
                const sy = p1.y + Math.sin(angleAtStart) * startR;
                const sw = Math.min(5, 1.4 + a.amt * 0.45) * cs;
                // Use the same classifier as arcsByPair so the rendered arc
                // and the tooltip rows always agree on movement type.
                const cls = classify(a);
                const split = cls.split;
                const movementType = cls.movementType;
                const color = movementType === "booked" ? "var(--success)"
                  : movementType === "expected" ? "var(--primary)"
                  : movementType === "emptyMovement" ? "var(--purple)"
                  : "var(--danger)"; // driverEvent
                const markerId = movementType === "booked" ? "arrow-booked"
                  : movementType === "expected" ? "arrow-expected"
                  : movementType === "emptyMovement" ? "arrow-empty-movement"
                  : "arrow-driver-event";
                // Transit time (1-day vs 2-day) no longer drives stroke style —
                // only movement type does. Empty / driver-event arcs are dashed
                // (no load on the truck); booked and expected stay solid.
                const dash = movementType === "emptyMovement" ? `${4*cs} ${4*cs}`
                  : movementType === "driverEvent" ? `${4*cs} ${4*cs}`
                  : undefined;
                const srcDayLbl = data.days[a.sourceDay]?.label || "?";
                const destDayLbl = data.days[a.destDay]?.label || "next";
                const isCrossDay = a.sourceDay !== a.destDay;
                // True midpoint of the quadratic Bezier P(0.5) = (P0 + 2·P1 + P2)/4.
                // (mx, my) is the control point P1; sx/sy and ex/ey are the
                // trimmed endpoints. Anchoring the label here keeps it on the
                // curve at every zoom level, instead of drifting toward the
                // control point as the user zooms in.
                const lx = (sx + 2 * mx + ex) / 4;
                const ly = (sy + 2 * my + ey) / 4;
                // Push the label outward along the same perpendicular as the
                // curve, plus a tiny stack offset per same-direction arc so
                // clustered labels don't overlap. cs-scaled so screen-constant.
                const labelOffset = (10 + a._stack * 6) * cs * sign;
                const labelX = lx + perpX * labelOffset;
                const labelY = ly + perpY * labelOffset;
                // Pill background sized to the rendered text. tabular-nums
                // means we can approximate width from string length. When
                // both booked and forecasted exist the pill shows "Bb·Ff" so
                // the Sankey breakdown is visible inline.
                const isEmptyKind = movementType === "driverEvent" || movementType === "emptyMovement";
                const amtStr = isEmptyKind
                  ? `${a.amt} ∅`
                  : split.forecasted > 0 && split.booked > 0
                    ? `${split.booked}b·${split.forecasted}f`
                    : `${a.amt}`;
                const pillW = (amtStr.length * 6.4 + 10) * cs;
                const pillH = (isCrossDay ? 22 : 14) * cs;
                // Sankey-aligned labels — the map and the deep-dive Sankey
                // now use one taxonomy, so a glance from one to the other
                // reads the same.
                const dirLabel = movementType === "booked" ? "Booked freight"
                  : movementType === "expected" ? "Expected committed"
                  : movementType === "emptyMovement" ? "Empty movement"
                  : "Driver event";
                const kindLabel = movementType === "driverEvent" ? "Outbound driver dispatch (no load)"
                  : movementType === "emptyMovement" ? "Inbound empty truck (no load)"
                  : "Load-carrying lane";
                const arcKey = `${a.dir}-${a.from}-${a.to}-${a.kind || "p"}-${i}`;
                const pk = pairKey(a);
                const onArcEnter = (e) => {
                  // Surface every arc on this corridor — when both Chicago→NE-E
                  // and NE-E→Chicago exist, hovering either shows both rows
                  // so the user sees the full O↔D picture at once.
                  const corridorArcs = arcsByPair[pk] || [];
                  const focusFromCode = codeOf(focusedRegion.id);
                  setHoverArc({
                    key: arcKey,
                    pairKey: pk,
                    pairCodes: pk.split("|").map(codeOf),
                    activeDir: a.dir,
                    activeKind: a.kind,
                    activeMovement: movementType,
                    focusFromCode,
                    arcs: corridorArcs.map(ca => {
                      const isCross = ca.sourceDay !== ca.destDay;
                      return {
                        dir: ca.dir,
                        kind: ca.kind,
                        movementType: ca.movementType,
                        split: ca.split,
                        fromCode: ca.fromCode,
                        toCode: ca.toCode,
                        amt: ca.amt,
                        // Direction word — for the route line in the tooltip.
                        dirWord: ca.dir === "out" ? "Outflow"
                          : ca.dir === "in" ? "Inflow"
                          : ca.dir === "driverEvent" ? "Outbound empty"
                          : "Inbound empty",
                        // Movement type label matches the Sankey row labels.
                        movementLabel: ca.movementType === "booked" ? "Booked freight"
                          : ca.movementType === "expected" ? "Expected committed"
                          : ca.movementType === "needToProcure" ? "Active loads to procure"
                          : ca.movementType === "emptyMovement" ? "Empty movement"
                          : "Driver event",
                        kindLabel: ca.movementType === "driverEvent" ? "Driver leaving without load"
                          : ca.movementType === "emptyMovement" ? "Driver arriving without load"
                          : ca.movementType === "needToProcure" ? "Sourcing active on this lane"
                          : "Load-carrying lane",
                        color: ca.movementType === "booked" ? "var(--success)"
                          : ca.movementType === "expected" ? "var(--primary)"
                          : ca.movementType === "needToProcure" ? "var(--warning)"
                          : ca.movementType === "emptyMovement" ? "var(--purple)"
                          : "var(--danger)",
                        schedule: isCross
                          ? `${data.days[ca.sourceDay]?.label || "?"} → ${data.days[ca.destDay]?.label || "next"}`
                          : `${data.days[ca.sourceDay]?.label || "?"} (same-day)`,
                      };
                    }),
                    clientX: e.clientX,
                    clientY: e.clientY,
                  });
                };
                const onArcMove = (e) => {
                  setHoverArc(h => h && h.key === arcKey ? { ...h, clientX: e.clientX, clientY: e.clientY } : h);
                };
                const onArcLeave = () => setHoverArc(null);
                return (
                  <g
                    key={arcKey}
                    onMouseEnter={onArcEnter}
                    onMouseMove={onArcMove}
                    onMouseLeave={onArcLeave}
                  >
                    {/* Invisible thick hit-target — gives the thin arc a
                        comfortable hover region without changing visuals. */}
                    <path
                      d={`M ${sx} ${sy} Q ${mx} ${my} ${ex} ${ey}`}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={Math.max(14, sw + 10) * cs}
                      style={{ pointerEvents: "stroke", cursor: "help" }}
                    />
                    <path
                      d={`M ${sx} ${sy} Q ${mx} ${my} ${ex} ${ey}`}
                      fill="none"
                      stroke={color}
                      strokeWidth={sw}
                      strokeOpacity={a.kind === "long" ? 0.5 : 0.85}
                      strokeDasharray={dash}
                      markerEnd={`url(#${markerId})`}
                      strokeLinecap="round"
                      style={{ pointerEvents: "none" }}
                    />
                    {/* Pill background tinted with the arc color so the
                        number reads against state borders and quickly maps
                        back to its arc. */}
                    <rect
                      x={labelX - pillW / 2}
                      y={labelY - pillH / 2}
                      width={pillW}
                      height={pillH}
                      rx={4 * cs}
                      ry={4 * cs}
                      fill="var(--surface)"
                      stroke={color}
                      strokeOpacity={0.45}
                      strokeWidth={1 * cs}
                      style={{ pointerEvents: "none" }}
                    />
                    {/* Amount + day transition label on the true curve midpoint. */}
                    <text
                      x={labelX}
                      y={labelY - (isCrossDay ? 4 * cs : 0)}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={11 * cs}
                      fontWeight="600"
                      fill={color}
                      style={{
                        fontFamily:"IBM Plex Sans, sans-serif",
                        fontVariantNumeric:"tabular-nums",
                        pointerEvents: "none",
                      }}
                    >
                      {amtStr}
                    </text>
                    {isCrossDay && (
                      <text
                        x={labelX}
                        y={labelY + 6 * cs}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fontSize={8 * cs}
                        fontWeight="500"
                        fill="var(--text-mute)"
                        style={{
                          fontFamily:"IBM Plex Sans, sans-serif",
                          pointerEvents: "none",
                        }}
                      >
                        {srcDayLbl}→{destDayLbl}
                      </text>
                    )}
                  </g>
                );
              });
              })()}
            </g>

            {/* Nodes */}
            <g className="map-nodes">
              {nodes.map(n => {
                const kind = n.status.kind === "deficit" && n.toProcure === 0 ? "balanced" : n.status.kind;
                const fill = fillFor(kind, tweaks.colorMode);
                const soft = softFor(kind, tweaks.colorMode);
                const isSel = selected && selected.r.id === n.r.id;
                const launched = isLaunched(n.r.id, selectedDay);
                // Primary label uses the same helper as the grid so a given
                // region/day reads the same number in both views.
                const primary = cellPrimary(n.c, tweaks.primaryMetric);
                // Strip the " loads" noun from the unit to fit node typography
                // (grid has horizontal room; map nodes don't).
                const shortUnit = (u) => (u || "").replace(/^load[s]? /, "").replace(/^loads? /, "");
                const label = primary.kind === "number" ? primary.value : null;
                const sub = primary.kind === "number" ? shortUnit(primary.unit) : null;
                // Visual radius counter-scaled so nodes stay the same screen size
                // radius already cs-baked — don't re-multiply
                const rr = n.radius;

                // Choropleth mode: the colored county polygons already encode
                // status + volume, so each region just gets a compact label
                // pill at its centroid showing the primary value + region
                // code. Same hover/click semantics as the circle node.
                if (isChoropleth || isBuild) {
                  const lr = 16 * cs; // hit radius for hover bbox
                  const pillH = 18 * cs;
                  // In build mode show region code instead of value, since the
                  // user is mapping geography to region tags — value is irrelevant.
                  const labelStr = isBuild
                    ? n.r.code
                    : (primary.kind === "pill" ? `✓ ${primary.label}` : String(label ?? ""));
                  const pillW = Math.max(28 * cs, (labelStr.length * 7 + 14) * cs);
                  return (
                    <g
                      key={n.r.id}
                      className={"map-node" + (isSel ? " selected" : "") + (launched ? " launched" : "")}
                      transform={`translate(${n.x} ${n.y})`}
                      onMouseEnter={isBuild ? undefined : (e) => {
                        const svg = svgRef.current;
                        if (!svg) return;
                        const pt = svg.createSVGPoint();
                        pt.x = n.x * transform.k + transform.x;
                        pt.y = n.y * transform.k + transform.y;
                        const screen = pt.matrixTransform(svg.getScreenCTM());
                        const fakeTarget = {
                          getBoundingClientRect: () => ({
                            right: screen.x + lr, left: screen.x - lr,
                            top: screen.y - lr, bottom: screen.y + lr,
                          })
                        };
                        onCellEnter(n.r.id, selectedDay, { currentTarget: fakeTarget });
                      }}
                      onMouseLeave={isBuild ? undefined : onCellLeave}
                      onClick={isBuild ? undefined : (e) => {
                        e.stopPropagation();
                        if (expandedRegion === n.r.id && selectedCell && selectedCell.day === selectedDay) {
                          setExpandedRegion(null);
                          setSelectedCell(null);
                        } else {
                          setExpandedRegion(n.r.id);
                          setSelectedCell({ regionId: n.r.id, day: selectedDay });
                        }
                      }}
                      style={isBuild ? {pointerEvents: "none"} : {cursor:"pointer"}}
                    >
                      {/* Launched-agent pulse — same expanding-dashed-ring
                          animation used by the circle nodes, sized around the
                          pill so it reads as the same "agent running" cue
                          across visualizations. Only shown in choropleth mode
                          (build mode is geography editing, agent state is
                          irrelevant there). */}
                      {launched && isChoropleth && (() => {
                        const baseR = pillW / 2 + 4 * cs;
                        const innerR = pillW / 2 + 1 * cs;
                        const outerR = pillW / 2 + 9 * cs;
                        return (
                          <circle
                            r={baseR}
                            fill="none"
                            stroke={fill}
                            strokeWidth={1.5 * cs}
                            strokeDasharray={`${3 * cs} ${3 * cs}`}
                            opacity="0.55"
                          >
                            <animate attributeName="r" values={`${innerR};${outerR};${innerR}`} dur="2.4s" repeatCount="indefinite"/>
                            <animate attributeName="opacity" values="0.7;0.1;0.7" dur="2.4s" repeatCount="indefinite"/>
                          </circle>
                        );
                      })()}
                      {isSel && !isBuild && (
                        <rect
                          x={-pillW/2 - 3*cs} y={-pillH/2 - 3*cs}
                          width={pillW + 6*cs} height={pillH + 6*cs}
                          rx={(pillH/2) + 3*cs} ry={(pillH/2) + 3*cs}
                          fill="none" stroke={fill} strokeWidth={2*cs} opacity="0.85"
                        />
                      )}
                      <rect
                        x={-pillW/2} y={-pillH/2}
                        width={pillW} height={pillH}
                        rx={pillH/2} ry={pillH/2}
                        fill="var(--surface)"
                        stroke={isBuild ? "var(--border-strong)" : fill}
                        strokeWidth={1.25*cs}
                        filter="url(#nodeShadow)"
                      />
                      <text
                        y={3.5 * cs}
                        textAnchor="middle"
                        fontSize={11 * cs}
                        fontWeight="600"
                        fill={isBuild ? "var(--text)" : fill}
                        style={{fontFamily:"IBM Plex Sans, sans-serif", fontVariantNumeric:"tabular-nums"}}
                      >
                        {labelStr}
                      </text>
                      {!isBuild && (
                        <text
                          y={pillH/2 + 11 * cs}
                          textAnchor="middle"
                          fontSize={10 * cs}
                          fill="var(--text-dim)"
                          style={{fontFamily:"IBM Plex Sans, sans-serif", fontWeight:500}}
                        >
                          {n.r.code.length > 9 ? n.r.code.slice(0,8)+"…" : n.r.code}
                        </text>
                      )}
                    </g>
                  );
                }

                return (
                  <g
                    key={n.r.id}
                    className={"map-node" + (isSel ? " selected" : "") + (launched ? " launched" : "")}
                    transform={`translate(${n.x} ${n.y})`}
                    onMouseEnter={(e) => {
                      const svg = svgRef.current;
                      if (!svg) return;
                      const pt = svg.createSVGPoint();
                      pt.x = n.x; pt.y = n.y;
                      // apply zoom transform
                      pt.x = n.x * transform.k + transform.x;
                      pt.y = n.y * transform.k + transform.y;
                      const screenCTM = svg.getScreenCTM();
                      const screen = pt.matrixTransform(screenCTM);
                      const fakeTarget = {
                        getBoundingClientRect: () => ({
                          right: screen.x + n.radius,
                          left: screen.x - n.radius,
                          top: screen.y - n.radius,
                          bottom: screen.y + n.radius,
                        })
                      };
                      onCellEnter(n.r.id, selectedDay, { currentTarget: fakeTarget });
                    }}
                    onMouseLeave={onCellLeave}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (expandedRegion === n.r.id && selectedCell && selectedCell.day === selectedDay) {
                        setExpandedRegion(null);
                        setSelectedCell(null);
                      } else {
                        setExpandedRegion(n.r.id);
                        setSelectedCell({ regionId: n.r.id, day: selectedDay });
                      }
                    }}
                    style={{cursor:"pointer"}}
                  >
                    {launched && (
                      <circle r={rr + 8*cs} fill="none" stroke={fill} strokeWidth={1.5*cs} strokeDasharray={`${3*cs} ${3*cs}`} opacity="0.55">
                        <animate attributeName="r" values={`${rr+4*cs};${rr+12*cs};${rr+4*cs}`} dur="2.4s" repeatCount="indefinite"/>
                        <animate attributeName="opacity" values="0.7;0.1;0.7" dur="2.4s" repeatCount="indefinite"/>
                      </circle>
                    )}
                    {isSel && (
                      <circle r={rr + 5*cs} fill="none" stroke={fill} strokeWidth={2*cs} opacity="0.85"/>
                    )}
                    {/* "Active loads to procure" — region-level state shown
                        as an orange ring on the focused node when there are
                        loads to source from market that aren't tied to a
                        specific outflow lane. Mirrors the orange "to procure"
                        rows in the Sankey. */}
                    {isSel && n.dec.coverable > 0 && (
                      <circle
                        r={rr + 9*cs}
                        fill="none"
                        stroke="var(--warning)"
                        strokeWidth={2*cs}
                        strokeDasharray={`${5*cs} ${3*cs}`}
                        opacity="0.85"
                      />
                    )}
                    <circle r={rr} fill={soft} stroke={fill} strokeWidth={2*cs} filter="url(#nodeShadow)"/>
                    {primary.kind === "pill" ? (
                      <text
                        y={3 * cs}
                        textAnchor="middle"
                        fontSize={11 * cs}
                        fontWeight="500"
                        fill={fill}
                        style={{fontFamily:"IBM Plex Sans, sans-serif"}}
                      >
                        ✓ {primary.label}
                      </text>
                    ) : (
                      <>
                        <text
                          y={rr < 20*cs ? cs : -2*cs}
                          textAnchor="middle"
                          fontSize={13 * cs}
                          fontWeight="600"
                          fill={fill}
                          style={{fontFamily:"IBM Plex Sans, sans-serif", fontVariantNumeric:"tabular-nums"}}
                        >
                          {label}
                        </text>
                        <text
                          y={10 * cs}
                          textAnchor="middle"
                          fontSize={9 * cs}
                          fill="var(--text-mute)"
                          style={{fontFamily:"IBM Plex Sans, sans-serif"}}
                        >
                          {sub}
                        </text>
                      </>
                    )}
                    <text
                      y={rr + 14 * cs}
                      textAnchor="middle"
                      fontSize={10.5 * cs}
                      fill="var(--text-dim)"
                      style={{fontFamily:"IBM Plex Sans, sans-serif", fontWeight:500}}
                    >
                      {n.r.code.length > 9 ? n.r.code.slice(0,8)+"…" : n.r.code}
                    </text>
                  </g>
                );
              })}
            </g>
          </g>
        </svg>

        {/* Zoom controls */}
        <div className="map-zoom-controls">
          <button onClick={zoomIn} title="Zoom in">+</button>
          <button onClick={zoomOut} title="Zoom out">−</button>
          <button onClick={reset} title="Reset view" style={{fontSize:11}}>⦿</button>
          <div className="map-zoom-level">{Math.round(transform.k * 100)}%</div>
        </div>

        {/* Arc hover tooltip — appears on hover of any focused-region arc.
            Positioned in screen coords near the cursor; pointer-events:none so
            the tooltip itself doesn't trigger mouseleave on the arc. */}
        {hoverArc && (() => {
          const wrap = wrapRef.current?.getBoundingClientRect();
          const wx = wrap ? hoverArc.clientX - wrap.left : hoverArc.clientX;
          const wy = wrap ? hoverArc.clientY - wrap.top : hoverArc.clientY;
          // Tooltip height grows with the number of corridor arcs (one row
          // per direction). Approx: 56px head + 48px per arc.
          const W = 260;
          const H = 56 + hoverArc.arcs.length * 50;
          const PAD = 14;
          const flipX = wrap ? wx + W + PAD > wrap.width : false;
          const flipY = wrap ? wy + H + PAD > wrap.height : false;
          const left = flipX ? Math.max(8, wx - W - PAD) : wx + PAD;
          const top = flipY ? Math.max(8, wy - H - PAD) : wy + PAD;
          // Pair head — when both directions exist, show "A ↔ B" with the
          // focused region first so the reader sees its perspective. When all
          // arcs travel the same way, show that actual direction.
          const isReciprocal = hoverArc.arcs.some(x => x.dir === "out") &&
            hoverArc.arcs.some(x => x.dir === "in");
          const headFrom = isReciprocal
            ? hoverArc.focusFromCode
            : hoverArc.arcs[0].fromCode;
          const headTo = isReciprocal
            ? hoverArc.pairCodes.find(c => c !== hoverArc.focusFromCode) || hoverArc.pairCodes[1]
            : hoverArc.arcs[0].toCode;
          return (
            <div className="map-arc-tooltip" style={{ left, top, width: W }}>
              <div className="map-arc-tooltip-pair-head">
                <span className="from">{headFrom}</span>
                <span className="arrow">{isReciprocal ? "↔" : "→"}</span>
                <span className="to">{headTo}</span>
                {hoverArc.arcs.length > 1 && (
                  <span className="badge">{hoverArc.arcs.length} flows</span>
                )}
              </div>
              {hoverArc.arcs.map((arc, idx) => {
                const isActive = arc.dir === hoverArc.activeDir && arc.kind === hoverArc.activeKind;
                const hasSplit = arc.split.booked > 0 && arc.split.forecasted > 0;
                return (
                  <div
                    key={idx}
                    className={"map-arc-tooltip-arc" + (isActive ? " active" : "")}
                    style={{ borderLeftColor: arc.color }}
                  >
                    <div className="map-arc-tooltip-arc-head">
                      <span className="dir" style={{ color: arc.color }}>{arc.movementLabel}</span>
                      <span className="route">
                        <span className="from">{arc.fromCode}</span>
                        <span className="arrow">→</span>
                        <span className="to">{arc.toCode}</span>
                      </span>
                      <span className="amt" style={{ color: arc.color }}>
                        {(arc.movementType === "driverEvent" || arc.movementType === "emptyMovement")
                          ? `${arc.amt} ∅`
                          : `${arc.amt} loads`}
                      </span>
                    </div>
                    {hasSplit && (
                      <div className="map-arc-tooltip-arc-split">
                        <span className="seg booked">
                          <span className="dot" style={{ background: "var(--success)" }}/>
                          {arc.split.booked} booked
                        </span>
                        <span className="seg expected">
                          <span className="dot" style={{ background: "var(--primary)" }}/>
                          {arc.split.forecasted} expected committed
                        </span>
                      </div>
                    )}
                    <div className="map-arc-tooltip-arc-meta">
                      <span>{arc.dirWord}</span>
                      <span className="dot">·</span>
                      <span>{arc.schedule}</span>
                      <span className="dot">·</span>
                      <span>{arc.kindLabel}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })()}

        {/* Legend (display modes) — replaced by the region-builder panel
            in build mode. */}
        {!isBuild && (
        <div className="map-legend">
          <div className="map-legend-title">{d.full}</div>
          <div className="map-legend-row">
            <span className="sw" style={{background:"var(--danger-soft)", borderColor:"var(--danger)"}}/>
            <span className="lbl">Needs procurement</span>
            <span className="val">{counts.deficit}</span>
          </div>
          <div className="map-legend-row">
            <span className="sw" style={{background:"var(--primary-soft)", borderColor:"var(--primary)"}}/>
            <span className="lbl">Over-positioned</span>
            <span className="val">{counts.surplus}</span>
          </div>
          <div className="map-legend-row">
            <span className="sw" style={{background:"var(--success-soft)", borderColor:"var(--success)"}}/>
            <span className="lbl">On plan</span>
            <span className="val">{counts.onPlan}</span>
          </div>
          {isChoropleth && (
            <div className="map-legend-hint" style={{paddingTop:6}}>
              opacity = volume to procure
            </div>
          )}
          {focusedRegion && (
            <>
              <div className="map-legend-divider"/>
              <div className="map-legend-title">Movement type</div>
              <div className="map-legend-arc-row">
                <svg width="22" height="6" viewBox="0 0 22 6">
                  <line x1="1" y1="3" x2="21" y2="3" stroke="var(--success)" strokeWidth="2.4" strokeLinecap="round"/>
                </svg>
                <span className="lbl">Booked freight</span>
                <span className="hint">tendered</span>
              </div>
              <div className="map-legend-arc-row">
                <svg width="22" height="6" viewBox="0 0 22 6">
                  <line x1="1" y1="3" x2="21" y2="3" stroke="var(--primary)" strokeWidth="2.4" strokeLinecap="round"/>
                </svg>
                <span className="lbl">Expected committed</span>
                <span className="hint">forecast</span>
              </div>
              <div className="map-legend-arc-row">
                <svg width="22" height="14" viewBox="0 0 22 14">
                  <circle cx="11" cy="7" r="5" fill="none" stroke="var(--warning)" strokeWidth="1.5" strokeDasharray="2.5 1.8"/>
                </svg>
                <span className="lbl">Active loads to procure</span>
                <span className="hint">node ring</span>
              </div>
              <div className="map-legend-arc-row">
                <svg width="22" height="6" viewBox="0 0 22 6">
                  <line x1="1" y1="3" x2="21" y2="3" stroke="var(--purple)" strokeWidth="2.4" strokeDasharray="4 4" strokeLinecap="round"/>
                </svg>
                <span className="lbl">Empty movement</span>
                <span className="hint">truck inbound</span>
              </div>
              <div className="map-legend-arc-row">
                <svg width="22" height="6" viewBox="0 0 22 6">
                  <line x1="1" y1="3" x2="21" y2="3" stroke="var(--danger)" strokeWidth="2.4" strokeDasharray="4 4" strokeLinecap="round"/>
                </svg>
                <span className="lbl">Driver event</span>
                <span className="hint">truck outbound</span>
              </div>
              <div className="map-legend-arc-row">
                <svg width="22" height="10" viewBox="0 0 22 10">
                  <line x1="1" y1="5" x2="21" y2="5" stroke="var(--text-mute)" strokeWidth="1.2" strokeLinecap="round"/>
                  <line x1="1" y1="5" x2="21" y2="5" stroke="var(--text-mute)" strokeWidth="3.5" strokeLinecap="round" strokeOpacity="0.4"/>
                </svg>
                <span className="lbl">Stroke width</span>
                <span className="hint">= volume</span>
              </div>
            </>
          )}
          <div className="map-legend-divider"/>
          <div className="map-legend-hint">
            {focusedRegion
              ? "Hover any arc for full details · scroll to zoom · drag to pan"
              : "Click a region to see its lanes · scroll to zoom · drag to pan"}
          </div>
        </div>
        )}

        {/* Region builder side panel (build mode) */}
        {isBuild && (() => {
          // Per-region county count, including the eraser bucket for
          // counties the user has explicitly unassigned.
          const counts = {};
          let total = 0;
          if (counties) {
            counties.forEach(c => {
              const r = resolveRegion(c.id);
              if (r) {
                counts[r] = (counts[r] || 0) + 1;
                total++;
              }
            });
          }
          const editCount = Object.keys(overrideMap).length;
          return (
            <div className="map-legend map-build-panel">
              <div className="map-legend-title">
                Region Builder
                <span className="map-build-count">{total} assigned · {editCount} edits</span>
              </div>
              <div className="map-legend-hint" style={{paddingBottom:6}}>
                {activeRegion === null
                  ? "Eraser active · click counties to unassign"
                  : `Painting · click counties to assign to ${activeRegion}`}
                <br/>Shift+click paints the whole state.
                <br/>Hold Shift+A and drag to smear across counties.
              </div>
              {/* New-region form — type a name + Add to spawn a fresh
                  region. The new region appears in the list below, can be
                  selected as the paint target, and shows up in the table grid
                  + map markers since app.jsx merges customRegions into the
                  effective dataset passed to those views. */}
              {addCustomRegion && (
                <form
                  className="map-build-add"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const input = e.currentTarget.querySelector("input");
                    const v = input.value;
                    if (v.trim()) {
                      addCustomRegion(v);
                      input.value = "";
                    }
                  }}
                >
                  <input
                    type="text"
                    placeholder="New region name…"
                    maxLength={32}
                    aria-label="New region name"
                  />
                  <button type="submit" className="btn btn-primary btn-sm">Add</button>
                </form>
              )}
              <button
                type="button"
                className={"map-build-region" + (activeRegion === null ? " active" : "")}
                onClick={() => setActiveRegion(null)}
                title="Eraser — clears the region tag from clicked counties"
              >
                <span className="sw eraser"/>
                <span className="lbl">Eraser / unassign</span>
              </button>
              <div className="map-legend-divider"/>
              {data.regions.map(r => {
                const isActive = activeRegion === r.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    className={"map-build-region" + (isActive ? " active" : "") + (r.custom ? " custom" : "")}
                    onClick={() => setActiveRegion(r.id)}
                    title={r.custom ? `${r.name} (custom region)` : r.name}
                  >
                    <span
                      className="sw"
                      style={{background:"var(--primary-soft)", borderColor:"var(--primary)"}}
                    />
                    <span className="lbl">{r.code}{r.custom && <span className="custom-tag"> · custom</span>}</span>
                    <span className="val">{counts[r.id] || 0}</span>
                  </button>
                );
              })}
              <div className="map-legend-divider"/>
              <div className="map-build-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={exportRegionMap}
                  disabled={!counties}
                >
                  Export JSON
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={resetOverrides}
                  disabled={editCount === 0}
                >
                  Reset edits
                </button>
              </div>
              {exportToast && (
                <div className="map-build-toast">{exportToast}</div>
              )}
            </div>
          );
        })()}
      </div>

    </div>
  );
}

export { MapView };
