// Deterministic detector for implicit commitments — clusters of repeating
// loads from a single customer on the same lane at a consistent rate that
// aren't yet logged as a contract. Pure function, no LLM.
//
// Strict thresholds (per product spec):
//   • ≥ MIN_LOADS in trailing WINDOW_DAYS
//   • rate-per-mile coefficient of variation ≤ MAX_RATE_CV
//   • no existing contract for that customerId already has a lane on the
//     same origin→dest market pair

const MIN_LOADS = 4;
const WINDOW_DAYS = 90;
const MAX_RATE_CV = 0.05;

function laneOriginMatches(laneOrigin, load) {
  if (!laneOrigin) return false;
  const s = String(laneOrigin).trim().toLowerCase();
  if (!s) return false;
  const candidates = [
    load.origin?.market,
    load.origin?.city,
    `${load.origin?.city || ""}, ${load.origin?.state || ""}`,
  ].filter(Boolean).map(v => String(v).trim().toLowerCase());
  return candidates.some(c => c === s);
}

function laneDestMatches(laneDest, load) {
  if (!laneDest) return false;
  const s = String(laneDest).trim().toLowerCase();
  if (!s) return false;
  const candidates = [
    load.dest?.market,
    load.dest?.city,
    `${load.dest?.city || ""}, ${load.dest?.state || ""}`,
  ].filter(Boolean).map(v => String(v).trim().toLowerCase());
  return candidates.some(c => c === s);
}

function hasCoveringContract(load, contracts) {
  const customerId = load.customer?.id;
  if (!customerId) return false;
  for (const c of contracts) {
    if (c.customerId !== customerId) continue;
    for (const lane of (c.lanes || [])) {
      if (laneOriginMatches(lane.origin, load) && laneDestMatches(lane.dest, load)) {
        return true;
      }
    }
  }
  return false;
}

function stableHash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  // Encode as unsigned hex for a stable, URL-safe id segment.
  return (h >>> 0).toString(36);
}

function mean(values) {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function coefficientOfVariation(values) {
  if (values.length < 2) return 0;
  const m = mean(values);
  if (m === 0) return Infinity;
  const variance = values.reduce((acc, v) => acc + (v - m) ** 2, 0) / values.length;
  return Math.sqrt(variance) / Math.abs(m);
}

export function detectImplicitCommitments(loads, contracts, options = {}) {
  const minLoads = options.minLoads ?? MIN_LOADS;
  const windowDays = options.windowDays ?? WINDOW_DAYS;
  const maxRateCV = options.maxRateCV ?? MAX_RATE_CV;
  if (!Array.isArray(loads) || loads.length === 0) return [];

  // Trailing window: anchor on the latest pickup date present in the dataset
  // (so detection still works against the seeded demo data, which is not
  // anchored to "now"). Fall back to gating off if no dates are present.
  const pickupTimes = loads
    .map(l => l.pickupDay instanceof Date ? l.pickupDay.getTime() : null)
    .filter(t => typeof t === "number" && !Number.isNaN(t));
  const anchor = pickupTimes.length ? Math.max(...pickupTimes) : null;
  const windowFloor = anchor != null ? anchor - windowDays * 24 * 60 * 60 * 1000 : null;

  const groups = new Map();
  for (const load of loads) {
    const customerId = load.customer?.id;
    if (!customerId) continue;
    const origMarket = load.origin?.market;
    const destMarket = load.dest?.market;
    if (!origMarket || !destMarket) continue;
    if (windowFloor != null) {
      const t = load.pickupDay instanceof Date ? load.pickupDay.getTime() : null;
      if (t == null || t < windowFloor) continue;
    }
    if (typeof load.rate !== "number" || !Number.isFinite(load.rate)) continue;
    if (typeof load.miles !== "number" || !Number.isFinite(load.miles) || load.miles <= 0) continue;

    const key = `${customerId}|${origMarket}→${destMarket}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        customerId,
        customerName: load.customer.name || customerId,
        origin: origMarket,
        destination: destMarket,
        originRegion: load.origin?.region || null,
        destinationRegion: load.dest?.region || null,
        originCity: load.origin?.city || null,
        originState: load.origin?.state || null,
        destCity: load.dest?.city || null,
        destState: load.dest?.state || null,
        loads: [],
      };
      groups.set(key, group);
    }
    group.loads.push(load);
  }

  const candidates = [];
  for (const group of groups.values()) {
    if (group.loads.length < minLoads) continue;
    const sampleLoad = group.loads[0];
    if (hasCoveringContract(sampleLoad, contracts)) continue;

    const ratesPerMile = group.loads.map(l => l.rate);
    const cv = coefficientOfVariation(ratesPerMile);
    if (cv > maxRateCV) continue;

    const avgRatePerMile = mean(ratesPerMile);
    const totalRevenue = group.loads.reduce((a, l) => a + (l.revenue || 0), 0);
    const totalMiles = group.loads.reduce((a, l) => a + (l.miles || 0), 0);
    const pickupMs = group.loads
      .map(l => l.pickupDay instanceof Date ? l.pickupDay.getTime() : null)
      .filter(t => typeof t === "number");
    const firstSeen = pickupMs.length ? new Date(Math.min(...pickupMs)).toISOString() : null;
    const lastSeen = pickupMs.length ? new Date(Math.max(...pickupMs)).toISOString() : null;
    const sampleLoadIds = group.loads.slice(0, 6).map(l => l.id);

    // Confidence: more loads + tighter rate = higher confidence. Caps at 95
    // so a deterministic detector never looks more sure than a human review.
    const loadCountScore = Math.min(1, (group.loads.length - minLoads) / 8); // 0..1
    const tightnessScore = 1 - (cv / maxRateCV);                              // 0..1
    const confidence = Math.round(60 + 35 * (0.5 * loadCountScore + 0.5 * tightnessScore));

    candidates.push({
      id: `cand-${stableHash(`${group.customerId}|${group.origin}|${group.destination}`)}`,
      customerId: group.customerId,
      customerName: group.customerName,
      origin: group.origin,
      destination: group.destination,
      originRegion: group.originRegion,
      destinationRegion: group.destinationRegion,
      originCity: group.originCity,
      originState: group.originState,
      destCity: group.destCity,
      destState: group.destState,
      loadCount: group.loads.length,
      avgRatePerMile,
      ratePerMileCV: cv,
      totalRevenue,
      totalMiles,
      firstSeen,
      lastSeen,
      sampleLoadIds,
      confidence,
    });
  }

  candidates.sort((a, b) => b.totalRevenue - a.totalRevenue);
  return candidates;
}

export const DETECTION_DEFAULTS = { MIN_LOADS, WINDOW_DAYS, MAX_RATE_CV };
