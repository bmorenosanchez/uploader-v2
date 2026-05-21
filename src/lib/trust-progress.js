// Trust Progress — pure logic for the gamified delegation ladder.
//
// The user climbs a 5-tier ladder where each tier maps to a real decision
// scope already in the app: accept one load → accept tenders → launch a
// region-day agent → launch a full day → launch the full-week sweep.
//
// This module owns: tier definitions, the state shape, the count-to-tier
// promotion logic, and a swappable storage adapter (localStorage today,
// backend later).

export const SCHEMA_VERSION = 1;
export const STORAGE_KEY = "nm.trustProgress.v1";

// Signal kinds map 1:1 to the call sites that fire them in the app.
// Keep this list aligned with the call sites — adding a new signal here is
// inert until something in the UI calls recordAction with that kind.
export const SIGNALS = {
  loadAccept: "loadAccept",
  tenderAccept: "tenderAccept",
  cellLaunch: "cellLaunch",
  dayLaunch: "dayLaunch",
  weekLaunch: "weekLaunch",
};

// The 5-tier ladder. Each tier:
//   - is *unlocked by* doing `threshold` of `signal`
//   - then enables a `scope` of delegation
//   - exposes `cta` — the next thing the user should try in the new tier
//
// Higher-scope signals retro-credit lower tiers (see PROMOTION_BY_SIGNAL).
export const TIERS = [
  {
    id: 1,
    title: "Reviewer",
    scope: "Accept individual loads",
    signal: SIGNALS.loadAccept,
    threshold: 3,
    cta: { label: "Accept a load", tab: "loads", anchor: "L1" },
  },
  {
    id: 2,
    title: "Allocator",
    scope: "Accept customer tenders",
    signal: SIGNALS.tenderAccept,
    threshold: 2,
    cta: { label: "Accept a customer tender", tab: "customer", anchor: "L2" },
  },
  {
    id: 3,
    title: "Cell Operator",
    scope: "Launch an agent for a single region-day",
    signal: SIGNALS.cellLaunch,
    threshold: 3,
    cta: { label: "Launch a region-day agent", tab: "balance", anchor: "L3" },
  },
  {
    id: 4,
    title: "Day Coordinator",
    scope: "Launch every agent across a full day",
    signal: SIGNALS.dayLaunch,
    threshold: 2,
    cta: { label: "Launch a full day", tab: "command", anchor: "L4" },
  },
  {
    id: 5,
    title: "Network Director",
    scope: "Sweep the full network across the week",
    signal: SIGNALS.weekLaunch,
    threshold: 1,
    cta: { label: "Run the full-week sweep", tab: "command", anchor: "L5" },
  },
];

// Which tier each signal *belongs* to (i.e. completing this signal advances
// you toward the NEXT tier from this one). Used for retro-crediting.
const TIER_BY_SIGNAL = {
  [SIGNALS.loadAccept]: 1,
  [SIGNALS.tenderAccept]: 2,
  [SIGNALS.cellLaunch]: 3,
  [SIGNALS.dayLaunch]: 4,
  [SIGNALS.weekLaunch]: 5,
};

export function getTierDef(tierId) {
  return TIERS.find(t => t.id === tierId) || null;
}

export function getNextTierDef(tierId) {
  return TIERS.find(t => t.id === tierId + 1) || null;
}

export function INITIAL_STATE() {
  const now = Date.now();
  return {
    schemaVersion: SCHEMA_VERSION,
    tier: 1,
    counts: {
      [SIGNALS.loadAccept]: 0,
      [SIGNALS.tenderAccept]: 0,
      [SIGNALS.cellLaunch]: 0,
      [SIGNALS.dayLaunch]: 0,
      [SIGNALS.weekLaunch]: 0,
    },
    unlockedAt: { 1: now },
    seenCoachmarks: {},
    createdAt: now,
    lastActiveAt: now,
  };
}

// recordAction(state, kind) → { state, leveledUp, newTier }
// Pure. Returns a new state. `leveledUp` is true only on the transition tick.
// If the user jumps multiple tiers in one action (e.g. clicks the network
// sweep at L1), they end up at the highest tier the signal qualifies for.
export function recordAction(state, kind) {
  if (!TIER_BY_SIGNAL[kind]) return { state, leveledUp: false, newTier: null };
  const counts = { ...state.counts, [kind]: (state.counts[kind] || 0) + 1 };

  // Determine the highest tier the user now qualifies for.
  // Rule: tier T is "earned" if you've completed >= threshold of tier T's
  // signal OR if you've performed any higher-tier signal (retro-credit).
  // The signal that just fired counts toward its own tier's threshold AND
  // retro-credits every lower tier to earned.
  const justFiredTier = TIER_BY_SIGNAL[kind];
  let highest = state.tier;
  for (let i = 0; i < TIERS.length; i++) {
    const t = TIERS[i];
    const earned = (counts[t.signal] || 0) >= t.threshold;
    // Retro-credit: doing a higher-tier action skips you past lower tiers
    // even if you never met their thresholds.
    const skippedByHigher = justFiredTier > t.id;
    if (earned || skippedByHigher) {
      // Earning tier T means tier T+1 is now your active level (you've
      // proven competence at T, so T+1 is unlocked). Cap at TIERS.length.
      highest = Math.max(highest, Math.min(t.id + 1, TIERS.length));
    }
  }

  const leveledUp = highest > state.tier;
  const now = Date.now();
  const unlockedAt = { ...state.unlockedAt };
  if (leveledUp) {
    for (let id = state.tier + 1; id <= highest; id++) {
      if (!unlockedAt[id]) unlockedAt[id] = now;
    }
  }

  return {
    state: {
      ...state,
      counts,
      tier: highest,
      unlockedAt,
      lastActiveAt: now,
    },
    leveledUp,
    newTier: leveledUp ? highest : null,
  };
}

// ——— Stats (derived KPIs) ———
// Synthetic multipliers that turn raw action counts into network-impact KPIs
// the dispatcher actually cares about. Numbers were chosen to feel believable
// for a mid-sized freight network: a single cell launch covers ~4 loads in
// procurement, a full-week sweep moves ~75 loads, etc.
//
// These are demo heuristics — when this connects to the real telemetry
// pipeline, swap LOADS_PER and REVENUE_PER_LOAD for measured values.
const LOADS_PER = {
  [SIGNALS.loadAccept]: 1,
  [SIGNALS.tenderAccept]: 8,
  [SIGNALS.cellLaunch]: 4,
  [SIGNALS.dayLaunch]: 15,
  [SIGNALS.weekLaunch]: 75,
};
const REGION_DAYS_PER = {
  [SIGNALS.loadAccept]: 0,
  [SIGNALS.tenderAccept]: 1,
  [SIGNALS.cellLaunch]: 1,
  [SIGNALS.dayLaunch]: 12,
  [SIGNALS.weekLaunch]: 84,
};
const REVENUE_PER_LOAD = 4500;
// "Decisions" weight — each action category counts once toward total decisions.
// Bulk operations still count once because the operator made one decision.
const DECISIONS_PER = {
  [SIGNALS.loadAccept]: 1,
  [SIGNALS.tenderAccept]: 1,
  [SIGNALS.cellLaunch]: 1,
  [SIGNALS.dayLaunch]: 1,
  [SIGNALS.weekLaunch]: 1,
};

// Derived stats for the panel's "Your impact" grid. Pure — call from anywhere.
export function computeStats(counts) {
  let decisions = 0;
  let loadsMoved = 0;
  let regionDays = 0;
  Object.keys(counts || {}).forEach(k => {
    const n = counts[k] || 0;
    decisions += n * (DECISIONS_PER[k] || 0);
    loadsMoved += n * (LOADS_PER[k] || 0);
    regionDays += n * (REGION_DAYS_PER[k] || 0);
  });
  return {
    decisions,
    loadsMoved,
    regionDays,
    revenue: loadsMoved * REVENUE_PER_LOAD,
  };
}

// The biggest single action category by impact — used for the "Highlight"
// badge. Returns the SIGNAL key with the most weighted impact, or null if
// nothing has happened yet. Tie-break favors the higher-tier signal so a
// dramatic moment (a sweep) wins over many small ones (load accepts).
export function getBiggestMove(counts) {
  let best = null;
  let bestScore = 0;
  Object.keys(counts || {}).forEach(k => {
    const score = (counts[k] || 0) * (LOADS_PER[k] || 0);
    if (score > bestScore) { bestScore = score; best = k; }
  });
  return best;
}

// Progress toward the NEXT tier. Tier T earns T+1 by doing T.threshold of
// T.signal — e.g. at L1 (Reviewer) you do loadAccept × 3 to unlock L2
// (Allocator). So progress uses the *current* tier's signal & threshold.
// Returns { current, threshold, fraction, complete } or null at terminal tier.
export function getProgressToNext(state) {
  const cur = getTierDef(state.tier);
  const next = getNextTierDef(state.tier);
  if (!cur || !next) return null;
  const current = state.counts[cur.signal] || 0;
  const threshold = cur.threshold;
  return {
    current: Math.min(current, threshold),
    threshold,
    fraction: threshold > 0 ? Math.min(1, current / threshold) : 1,
    complete: current >= threshold,
  };
}

// Mark a coachmark as seen so it never re-fires for that tier.
export function markCoachmarkSeen(state, tierId) {
  if (state.seenCoachmarks[tierId]) return state;
  return { ...state, seenCoachmarks: { ...state.seenCoachmarks, [tierId]: true } };
}

export function resetState() {
  return INITIAL_STATE();
}

// ——— Storage adapter ———
// Swappable so a future backend can replace localStorage without touching
// the hook or components. Returns null on miss / parse error / SSR.
function defaultLoad() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return migrate(parsed);
  } catch {
    return null;
  }
}

function defaultSave(state) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* quota / disabled storage — silently drop */
  }
}

function defaultClear() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {}
}

// Migration stub. v1 is the only schema today; future versions branch here.
function migrate(parsed) {
  if (!parsed || typeof parsed !== "object") return null;
  if (parsed.schemaVersion === SCHEMA_VERSION) return parsed;
  // Future: if (parsed.schemaVersion === 1 && SCHEMA_VERSION === 2) { ... }
  return null; // unknown version → start fresh
}

export const storage = {
  load: defaultLoad,
  save: defaultSave,
  clear: defaultClear,
};
