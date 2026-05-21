// Driver-timeline (Gantt) synthesis for the local-fleet view.
// Pure & deterministic: same (fleet.id, day.key) always produces the same
// pattern so the chart never flickers between renders.
//
// The fleet model is aggregate (count of drivers + daily KPI totals); there
// are no real per-driver-per-load records. This module synthesizes a faithful
// plan at two granularities:
//
//   - **Week view**: each (driver, dayIdx) cell carries a status
//     ("none" | "covered" | "deficit") so the user can see at a glance which
//     days need attention. Status is derived from the per-load synthesis
//     below.
//
//   - **Day view**: each (driver, dayIdx) carries a list of 2–6 loads with
//     pickup/delivery hours, origin/destination cities, customer, kind. Local
//     drivers do multiple short legs per day so the timeline reflects that.
//
// Per-load kind ratios (booked / forecasted-committed / to-procure) match
// the regional cell math used elsewhere in the app, so the Gantt and the
// network-grid view tell the same story.

import { bookingSplit } from "../components/explainer.jsx";

const KIND_BOOKED = "booked";
const KIND_FORECASTED = "forecasted";
const KIND_PROCURE = "procure";

// Region → small pool of representative origin/destination cities for the
// day-view tooltips. Deterministic pick; purely cosmetic.
const REGION_CITIES = {
  "OH":   ["Columbus, OH", "Cleveland, OH", "Cincinnati, OH", "Toledo, OH", "Dayton, OH", "Akron, OH"],
  "GA-N": ["Atlanta, GA", "Macon, GA", "Augusta, GA", "Athens, GA", "Savannah, GA", "Columbus, GA"],
  "TX-N": ["Dallas, TX", "Fort Worth, TX", "Plano, TX", "Arlington, TX", "Irving, TX", "Garland, TX"],
};
const FALLBACK_CITIES = ["Hub A", "Hub B", "Hub C", "Hub D", "Hub E", "Hub F"];

function hash32(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function mulberry32(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickKind(rng, ratios) {
  const r = rng();
  if (r < ratios.booked) return KIND_BOOKED;
  if (r < ratios.booked + ratios.forecasted) return KIND_FORECASTED;
  return KIND_PROCURE;
}

function dayCellStatus(loads) {
  if (!loads.length) return "none";
  if (loads.some((l) => l.kind === KIND_PROCURE)) return "deficit";
  return "covered";
}

export function synthesizeFleetWeek(fleet, days, regionCells) {
  const empty = {
    rows: [],
    dayTotals: [],
    planTotals: { booked: 0, forecasted: 0, procure: 0, total: 0 },
  };
  if (!fleet || !fleet.weekly || !fleet.drivers || !days || !regionCells) {
    return empty;
  }

  const N = Math.max(1, fleet.drivers);
  const region = { id: fleet.regionId };
  const cities = REGION_CITIES[fleet.regionId] || FALLBACK_CITIES;
  const customer = fleet.primaryCustomerLabel || "Customer";

  const rows = Array.from({ length: N }, (_, i) => ({
    rowId: `row-${i}`,
    days: days.map(() => ({ status: "none", loads: [] })),
  }));

  const dayTotals = days.map(() => ({ booked: 0, forecasted: 0, procure: 0 }));

  days.forEach((day, dayIdx) => {
    const cell = regionCells?.[fleet.regionId]?.[dayIdx];
    if (!cell) return;

    // Kind ratios from regional cell math — same source of truth as the
    // network grid's "to procure" computation.
    const incoming = cell.customerLoadsIncoming || 0;
    const split = bookingSplit(region, day, "all", incoming);
    const regionalProcure = Math.max(0, (cell.target || 0) - (cell.balance || 0) - incoming);
    const totalRegional = split.booked + split.forecasted + regionalProcure;
    const ratios =
      totalRegional > 0
        ? {
            booked: split.booked / totalRegional,
            forecasted: split.forecasted / totalRegional,
            procure: regionalProcure / totalRegional,
          }
        : { booked: 1, forecasted: 0, procure: 0 };

    rows.forEach((row, driverIdx) => {
      const seed = hash32((fleet.id || "") + (day.key || "") + ":" + driverIdx);
      const rng = mulberry32(seed);

      // 2–6 loads per driver. Local fleets do multi-stop short-haul.
      // Sundays/Saturdays trim the count to feel realistic.
      const isWeekend = day.label === "Sat" || day.label === "Sun";
      const baseK = 2 + Math.floor(rng() * 5); // 2..6
      const K = isWeekend ? Math.max(0, baseK - 2 + Math.floor(rng() * 2)) : baseK;

      const loads = [];
      // Start between 5:00 and 7:00 AM
      let cursor = 5 + rng() * 2;
      for (let i = 0; i < K; i++) {
        const dur = 1.25 + rng() * 2.25; // 1.25–3.5h per load
        const start = cursor;
        const end = start + dur;
        if (end > 21) break; // no loads scheduled past 9pm

        const kind = pickKind(rng, ratios);
        const oIdx = Math.floor(rng() * cities.length);
        let dIdx = Math.floor(rng() * cities.length);
        if (dIdx === oIdx) dIdx = (dIdx + 1) % cities.length;

        loads.push({
          id: `L-${seed.toString(36)}-${i}`,
          start,
          end,
          dur,
          kind,
          origin: cities[oIdx],
          destination: cities[dIdx],
          customer,
          miles: Math.round(dur * 48 + rng() * 24), // rough mileage
        });
        dayTotals[dayIdx][kind]++;
        // 20–55 min gap between loads
        cursor = end + 0.33 + rng() * 0.6;
      }

      row.days[dayIdx] = { status: dayCellStatus(loads), loads };
    });
  });

  const planTotals = dayTotals.reduce(
    (acc, d) => ({
      booked: acc.booked + d.booked,
      forecasted: acc.forecasted + d.forecasted,
      procure: acc.procure + d.procure,
      total: acc.total + d.booked + d.forecasted + d.procure,
    }),
    { booked: 0, forecasted: 0, procure: 0, total: 0 }
  );

  return { rows, dayTotals, planTotals };
}

export const GANTT_KINDS = {
  BOOKED: KIND_BOOKED,
  FORECASTED: KIND_FORECASTED,
  PROCURE: KIND_PROCURE,
};
