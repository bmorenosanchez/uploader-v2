// Fleet registry — supports both Phase 1 (Balance Manager scope) and Phase 2
// (app-wide scope). The "all" sentinel preserves the existing network view;
// scope: "local" fleets swap the region grid for a fleet-operations dashboard.
//
// Customer IDs match the procedurally-generated `customerId` in customer-data.js
// (shortName = letters-only, uppercase, 7-char prefix).

export const DEFAULT_KPI_THRESHOLDS = {
  utilizationPct: 70,
  deadheadPct: 15,
  onTimePct: 90,
};

// Day keys mirror network-data.js → data.days[i].key so weekly KPI series
// can be joined positionally to the day strip the rest of the app renders.
const DAY_KEYS = ["20260420","20260421","20260422","20260423","20260424","20260425","20260426"];

const week = (entries) => entries.map((e, i) => ({ dayKey: DAY_KEYS[i], ...e }));

export const FLEETS = [
  {
    id: "all",
    name: "All fleets (network)",
    scope: "national",
    type: "mixed",
    customerIds: null,
    regionIds: null,
  },
  {
    id: "national-asset",
    name: "National Asset",
    scope: "national",
    type: "asset",
    customerIds: null,
    regionIds: null,
    drivers: 820,
    tractors: 790,
  },
  {
    id: "national-brokerage",
    name: "National Brokerage",
    scope: "national",
    type: "brokerage",
    customerIds: null,
    regionIds: null,
    drivers: 0,
    tractors: 0,
  },
  {
    id: "midwest-ded",
    name: "Midwest Dedicated",
    scope: "local",
    type: "dedicated",
    regionId: "OH",
    // customer-data.js uses {SHORTNAME}_1A; load-data.js uses its own short codes.
    // Listing both keeps the cross-tab filter consistent across the demo's
    // two parallel customer ID schemes.
    customerIds: ["GENERAL_1A", "GEMILLS_1A"],
    primaryCustomerLabel: "General Mills",
    drivers: 64,
    tractors: 58,
    weekly: week([
      { loads: 38, miles: 405, utilizationPct: 78, deadheadPct: 12, onTimePct: 96, revenue: 28400 },
      { loads: 22, miles: 268, utilizationPct: 51, deadheadPct: 22, onTimePct: 88, revenue: 16200 },
      { loads: 36, miles: 392, utilizationPct: 75, deadheadPct: 13, onTimePct: 94, revenue: 27100 },
      { loads: 41, miles: 421, utilizationPct: 81, deadheadPct: 11, onTimePct: 97, revenue: 30600 },
      { loads: 39, miles: 412, utilizationPct: 79, deadheadPct: 12, onTimePct: 95, revenue: 29200 },
      { loads: 28, miles: 318, utilizationPct: 62, deadheadPct: 17, onTimePct: 92, revenue: 21100 },
      { loads: 18, miles: 220, utilizationPct: 44, deadheadPct: 26, onTimePct: 89, revenue: 13400 },
    ]),
    notes: {
      "20260420": "Strong Monday — all routes covered, 2 spot loads added late afternoon.",
      "20260421": "Tuesday dip: 3 drivers in HOS reset + 2 tractors in unscheduled maintenance. Net loss of ~16 loads vs Monday; deadhead jumped because remaining trucks ran longer empty legs to cover lanes.",
      "20260422": "Recovery. Maintenance trucks back online by mid-day; HOS resets cleared.",
      "20260423": "Best day of the week. Full driver roster active and weather cooperating.",
      "20260424": "Strong close to the work week. On-time held above 95%.",
      "20260425": "Saturday taper as expected for the dedicated profile.",
      "20260426": "Sunday lows. Deadhead climbed (26%) as the few active drivers covered scattered loads.",
    },
  },
  {
    id: "se-asset-local",
    name: "Southeast Asset",
    scope: "local",
    type: "asset",
    regionId: "GA-N",
    customerIds: ["TYSONFO_1A", "TYSONSE_1A", "HDNSE_1A"],
    primaryCustomerLabel: "Tyson Foods",
    drivers: 88,
    tractors: 82,
    weekly: week([
      { loads: 52, miles: 438, utilizationPct: 82, deadheadPct: 10, onTimePct: 94, revenue: 38600 },
      { loads: 49, miles: 421, utilizationPct: 79, deadheadPct: 11, onTimePct: 93, revenue: 36400 },
      { loads: 51, miles: 432, utilizationPct: 81, deadheadPct: 11, onTimePct: 95, revenue: 37900 },
      { loads: 47, miles: 401, utilizationPct: 76, deadheadPct: 14, onTimePct: 91, revenue: 34800 },
      { loads: 44, miles: 388, utilizationPct: 73, deadheadPct: 16, onTimePct: 87, revenue: 32500 },
      { loads: 38, miles: 352, utilizationPct: 68, deadheadPct: 18, onTimePct: 90, revenue: 27800 },
      { loads: 24, miles: 282, utilizationPct: 52, deadheadPct: 22, onTimePct: 91, revenue: 17600 },
    ]),
    notes: {
      "20260420": "Strong start. Tyson lanes ran clean — full asset utilization.",
      "20260421": "Steady Tuesday. No incidents reported.",
      "20260422": "Mid-week peak. Hit weekly best on miles/day.",
      "20260423": "On-time slipped slightly — afternoon thunderstorms in Atlanta delayed 4 deliveries.",
      "20260424": "On-time dropped to 87% — weather continued through Friday morning. Deadhead crept up as drivers re-routed.",
      "20260425": "Recovery. Weather cleared.",
      "20260426": "Light Sunday volume.",
    },
  },
  {
    id: "tx-local",
    name: "Texas Local",
    scope: "local",
    type: "asset",
    regionId: "TX-N",
    customerIds: ["PROCTER_1A", "P_GAMB_1A"],
    primaryCustomerLabel: "Procter & Gamble",
    drivers: 42,
    tractors: 40,
    weekly: week([
      { loads: 26, miles: 372, utilizationPct: 71, deadheadPct: 14, onTimePct: 92, revenue: 19800 },
      { loads: 28, miles: 388, utilizationPct: 74, deadheadPct: 13, onTimePct: 94, revenue: 21300 },
      { loads: 25, miles: 364, utilizationPct: 69, deadheadPct: 15, onTimePct: 91, revenue: 19000 },
      { loads: 27, miles: 376, utilizationPct: 72, deadheadPct: 14, onTimePct: 93, revenue: 20500 },
      { loads: 24, miles: 348, utilizationPct: 67, deadheadPct: 16, onTimePct: 90, revenue: 18200 },
      { loads: 18, miles: 286, utilizationPct: 54, deadheadPct: 19, onTimePct: 92, revenue: 13700 },
      { loads: 12, miles: 218, utilizationPct: 38, deadheadPct: 24, onTimePct: 93, revenue: 9100 },
    ]),
    notes: {
      "20260420": "Solid Monday. P&G shuttle loops ran on schedule.",
      "20260421": "Mid-week best. Added 2 spot loads from a backhaul lane.",
      "20260422": "Steady. No incidents.",
      "20260423": "On-plan.",
      "20260424": "Friday ran a touch lighter — utilization dipped under the 70% threshold for the first time this week.",
      "20260425": "Saturday taper.",
      "20260426": "Sunday lows. Most drivers off; deadhead ran high on the few remaining moves.",
    },
  },
];

export const fleetById = (id) => FLEETS.find((f) => f.id === id);

export const localFleets = () => FLEETS.filter((f) => f.scope === "local");

// True when the "all" sentinel is selected — every cross-tab filter is a no-op.
export const isAllFleets = (fleet) => !fleet || fleet.id === "all";

// True when a load/contract/customer belongs to the active fleet. Returns true
// for "all" (no scoping) and for national fleets (no per-load attribution exists
// in the demo data yet — Phase 1 of national-fleet attribution would tag loads
// with `fleetId` upstream). For local fleets, matches by customerId OR by
// origin region.
export function matchesFleet(fleet, { customerId, regionId } = {}) {
  if (isAllFleets(fleet)) return true;
  if (fleet.scope !== "local") return true;
  if (customerId && fleet.customerIds && fleet.customerIds.includes(customerId)) return true;
  if (regionId && fleet.regionId && fleet.regionId === regionId) return true;
  return false;
}

// Average a numeric field over the 7-day series.
const avg = (arr, key) => arr.reduce((s, e) => s + e[key], 0) / arr.length;

// Sum a numeric field over the 7-day series.
const sum = (arr, key) => arr.reduce((s, e) => s + e[key], 0);

// Week-totals for the KPI cards. Loads/miles/revenue average per day; the
// percentage KPIs average to a percentage; revenue also rolls up to a week sum
// so the header strip can show it both ways.
export function computeWeekTotals(fleet) {
  if (!fleet?.weekly) return null;
  const w = fleet.weekly;
  return {
    loadsPerDay: avg(w, "loads"),
    milesPerDay: avg(w, "miles"),
    utilizationPct: avg(w, "utilizationPct"),
    deadheadPct: avg(w, "deadheadPct"),
    onTimePct: avg(w, "onTimePct"),
    revenuePerDay: avg(w, "revenue"),
    revenueWeek: sum(w, "revenue"),
    loadsWeek: sum(w, "loads"),
  };
}

// Synthetic week-over-week deltas. Seeded by fleet.id so they're stable
// across renders and look plausible without backing data. Returns percent
// change for each KPI. Negative = down vs prior week.
export function computeDeltas(fleet) {
  if (!fleet?.id) return {};
  const seed = fleet.id.split("").reduce((s, c) => s + c.charCodeAt(0), 0);
  const r = (n) => (((seed * (n + 1) * 9301 + 49297) % 233280) / 233280);
  return {
    loadsPerDay: Math.round((r(1) - 0.5) * 30),
    milesPerDay: Math.round((r(2) - 0.5) * 20),
    utilizationPct: Math.round((r(3) - 0.5) * 12),
    deadheadPct: Math.round((r(4) - 0.5) * 16),
    onTimePct: Math.round((r(5) - 0.5) * 8),
    revenuePerDay: Math.round((r(6) - 0.5) * 24),
  };
}
