// Hand-seeded demo loads that surface as "implicit commitments" — repeating
// customer + lane + rate clusters the detector flags for review. Kept in a
// dedicated file so they can be tuned (or removed) without touching the
// recommendation-feed pipeline in load-data.js.
//
// Each cluster meets the strict detector thresholds:
//   ≥4 loads · rate-per-mile CV ≤ 0.05 · within trailing 90 days · no
//   matching customer-id contract in commitment-data.js (different id-space).

import { lookupMarket } from "./markets.js";

// Anchor on the latest pickup date present in the seed recommendation feed
// (~2026-05-13). The detector uses the dataset's latest pickup as its
// "now" reference, so pickups are placed within the trailing 90 days of
// that anchor.
const ANCHOR = new Date("2026-05-13T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

const CUSTOMERS = {
  WMT:   { id: "WMT_1A",     name: "Walmart",     contract: "WMT_0001",     committed: true },
  TYSON: { id: "TYSONSE_1A", name: "Tyson SE",    contract: "TYSONSE_0001", committed: true },
  PG:    { id: "P_GAMB_1A",  name: "P. Gamble",   contract: "P_GAMB_0001",  committed: true },
  HDNSE: { id: "HDNSE_1A",   name: "HDNSE",       contract: "HDNSE_0001",   committed: true },
};

// Each row: customer, origin market, dest market, miles (~stable per lane),
// $/mi (tight cluster), days-ago from the anchor. 4–6 rows per lane.
//
// Customers WMT and TYSON intentionally appear on multiple lanes — the demo
// story is "this customer is behaving like a multi-lane committed account;
// bundle these into one commitment with multiple lanes." Single-lane customers
// (HDNSE, PG) cover the simpler one-shot approve flow.
const CLUSTERS = [
  // ── Walmart · 3 lanes (multi-lane bundle candidate) ──────────────────
  // ATL → CHA · 5 loads at ~$2.85/mi
  ["WMT",   "ATL", "CHA", 245, 2.85,  3],
  ["WMT",   "ATL", "CHA", 245, 2.88, 10],
  ["WMT",   "ATL", "CHA", 248, 2.83, 18],
  ["WMT",   "ATL", "CHA", 245, 2.86, 25],
  ["WMT",   "ATL", "CHA", 247, 2.85, 35],

  // DAL → HOU · 4 loads at ~$2.55/mi (intra-Texas short-haul)
  ["WMT",   "DAL", "HOU", 240, 2.55,  5],
  ["WMT",   "DAL", "HOU", 240, 2.57, 12],
  ["WMT",   "DAL", "HOU", 242, 2.53, 22],
  ["WMT",   "DAL", "HOU", 240, 2.56, 31],

  // ATL → JAX · 5 loads at ~$2.30/mi (southeast distribution)
  ["WMT",   "ATL", "JAX", 345, 2.30,  4],
  ["WMT",   "ATL", "JAX", 345, 2.32, 11],
  ["WMT",   "ATL", "JAX", 348, 2.28, 19],
  ["WMT",   "ATL", "JAX", 345, 2.31, 27],
  ["WMT",   "ATL", "JAX", 347, 2.30, 41],

  // ── Tyson SE · 2 lanes (smaller multi-lane example) ──────────────────
  // KC → DAL · 4 loads at ~$2.10/mi
  ["TYSON", "KC",  "DAL", 540, 2.10,  4],
  ["TYSON", "KC",  "DAL", 540, 2.12, 15],
  ["TYSON", "KC",  "DAL", 542, 2.08, 28],
  ["TYSON", "KC",  "DAL", 540, 2.11, 42],

  // DAL → JAX · 4 loads at ~$2.40/mi (Tyson's southeast outbound)
  ["TYSON", "DAL", "JAX", 980, 2.40,  7],
  ["TYSON", "DAL", "JAX", 980, 2.42, 18],
  ["TYSON", "DAL", "JAX", 982, 2.38, 33],
  ["TYSON", "DAL", "JAX", 980, 2.41, 48],

  // ── P. Gamble · 1 lane (single-lane simple case) ─────────────────────
  // CIN → COL · 6 loads at ~$3.40/mi
  ["PG",    "CIN", "COL", 110, 3.40,  2],
  ["PG",    "CIN", "COL", 110, 3.42,  9],
  ["PG",    "CIN", "COL", 112, 3.38, 16],
  ["PG",    "CIN", "COL", 110, 3.41, 23],
  ["PG",    "CIN", "COL", 110, 3.40, 38],
  ["PG",    "CIN", "COL", 111, 3.39, 52],

  // ── HDNSE · 1 lane (single-lane long-haul case) ──────────────────────
  // LAX → AZ · 4 loads at ~$2.45/mi
  ["HDNSE", "LAX", "AZ",  380, 2.45,  6],
  ["HDNSE", "LAX", "AZ",  380, 2.48, 20],
  ["HDNSE", "LAX", "AZ",  382, 2.44, 36],
  ["HDNSE", "LAX", "AZ",  380, 2.46, 55],
];

function buildLoad(idx, [custKey, origMkt, destMkt, miles, rate, daysAgo]) {
  const customer = CUSTOMERS[custKey];
  const o = { ...lookupMarket(origMkt), market: origMkt };
  const d = { ...lookupMarket(destMkt), market: destMkt };
  const revenue = Math.round(miles * rate);
  const brokerCost = Math.round(revenue * 0.85);
  const assetCost = Math.round(revenue * 0.78);
  const pickupDay = new Date(ANCHOR.getTime() - daysAgo * DAY_MS);
  const seq = String(idx + 1).padStart(2, "0");
  return {
    id: `LID-DEMO-${custKey}-${seq}`,
    customer,
    origin: o,
    dest: d,
    miles,
    pickupWindow: "—",
    pickupDay,
    dropWindow: "—",
    pickType: "Live Load",
    dropType: "Live Unload",
    revenue,
    rate,
    brokerCost,
    assetCost,
    currentTMS: "asset",
    recommendation: { action: "keep-asset", label: "Keep on Asset", currentTMS: "asset" },
    rescheduleTarget: null,
    reasons: [],
    ctx: {
      customer: customer.name,
      customerContract: customer.contract,
      origMarket: origMkt,
      destMarket: destMkt,
      lane: `${origMkt} → ${destMkt}`,
      rate,
      assetCost,
      brokerCost,
    },
    impact: { marginDelta: 0, onTimeLift: 0, deadheadMilesDelta: 0, networkFit: "neutral" },
    confidence: 78,
    accepted: false,
    _type: "NO_ACTION",
    _idx: 10_000 + idx,
  };
}

export const DEMO_IMPLICIT_LOADS = CLUSTERS.map((cfg, i) => buildLoad(i, cfg));
