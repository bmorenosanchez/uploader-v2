import React from "react";
import { Icon, Spinner, cellStatus } from "./icons.jsx";
import { explainFleetDay } from "../lib/explain-fleet-day.js";
import { computeWeekTotals } from "../data/fleets.js";
import { explainBalanceCell, isApiKeyConfigured } from "../lib/claude-explain.js";

// ──────────────────────────────────────────────────────────────
// Resolve the engine's recommended action for a surplus region/day.
// Priority order:
//   1. Reschedule  — same region has unmet procurement on an adjacent day
//                    (shift pickup ±1/2 days, O/D fixed).
//   2. Reallocate  — another region on the same day has unmet procurement
//                    that our extra drivers could cover.
//   3. Brokerage   — fallback: hand 2 worst-ranked outbound loads to a
//                    brokerage carrier so the asset drivers can redeploy.
// Deterministic given (data, regionId, dayIdx) — safe to call per-render.
// ──────────────────────────────────────────────────────────────
export function buildSurplusRec(data, regionId, dayIdx) {
  const region = data.regions.find(r => r.id === regionId);
  const day = data.days[dayIdx];
  const seed = regionId.split("").reduce((s, ch) => s + ch.charCodeAt(0), 0);

  // 1. Reschedule
  for (const offset of [-1, 1, -2, 2]) {
    const di = dayIdx + offset;
    if (di < 0 || di >= data.days.length) continue;
    const c = data.cells[regionId][di];
    const short = Math.max(0, c.target - c.balance);
    const committed = Math.min(c.customerLoadsIncoming || 0, short);
    const toProcure = Math.max(0, short - committed);
    if (toProcure > 0) {
      const destCities = ["Dallas, TX", "Atlanta, GA", "Chicago, IL", "Phoenix, AZ", "Denver, CO"];
      return {
        type: "reschedule",
        region, day,
        targetDay: data.days[di],
        count: 2,
        items: [0, 1].map(i => ({
          id: `L-${1400000 + (seed * 7 + dayIdx * 131 + i * 43) % 99000}`,
          dest: destCities[(seed + i * 3) % destCities.length],
          note: `${day.label} → ${data.days[di].label} · same O/D`,
        })),
        cta: `Reschedule 2 loads to ${data.days[di].full}`,
        verbActive: "Rescheduling 2 loads",
        source: "Load Manager",
        icon: "calendar",
      };
    }
  }

  // 2. Reallocate
  const deficitMatch = data.regions
    .filter(r => r.id !== regionId)
    .map(r => {
      const c = data.cells[r.id][dayIdx];
      const short = Math.max(0, c.target - c.balance);
      const committed = Math.min(c.customerLoadsIncoming || 0, short);
      return { r, toProcure: Math.max(0, short - committed) };
    })
    .filter(x => x.toProcure > 0)
    .sort((a, b) => b.toProcure - a.toProcure)[0];
  if (deficitMatch) {
    const needed = Math.min(2, deficitMatch.toProcure);
    return {
      type: "reallocate",
      region, day,
      targetRegion: deficitMatch.r,
      count: needed,
      items: [{
        id: `${region.code} → ${deficitMatch.r.code}`,
        dest: deficitMatch.r.name,
        note: `${deficitMatch.r.cluster} · needs ${needed} driver${needed!==1?"s":""}`,
      }],
      cta: `Reallocate ${needed} driver${needed!==1?"s":""} to ${deficitMatch.r.code}`,
      verbActive: `Reallocating ${needed} driver${needed!==1?"s":""}`,
      source: "Network Manager",
      icon: "swap",
    };
  }

  // 3. Brokerage
  return {
    type: "brokerage",
    region, day,
    count: 2,
    items: surplusBrokerageCandidates(region, day),
    cta: "Move 2 loads to brokerage",
    verbActive: "Moving 2 loads to brokerage",
    source: "Load Manager",
    icon: "swap",
  };
}

// ──────────────────────────────────────────────────────────────
// Pick the 2 worst-ranked outbound loads in a surplus region/day that are
// good candidates to hand off to brokerage (lowest margin · highest
// deadhead). Seeded on region + day so the same cell always produces the
// same pair across renders.
// ──────────────────────────────────────────────────────────────
// Distribute a cell's empty-reposition count across 1–3 origin regions
// deterministically. Uses flow.inLanes when the data file supplies them,
// otherwise synthesizes from a stable pool so the same cell always reads
// the same origins across renders.
export function emptyRepositionOrigins(region, day, empties, flow) {
  if (!empties) return [];
  // Prefer real inLanes data when it exists.
  if (flow && flow.inLanes && flow.inLanes.length > 0) {
    let remaining = empties;
    const slice = flow.inLanes.slice(0, 3);
    return slice.map((l, i) => {
      const amt = i === slice.length - 1 ? remaining : Math.max(1, Math.ceil(remaining / (slice.length - i)));
      remaining = Math.max(0, remaining - amt);
      return { region: l.region, amt };
    }).filter(o => o.amt > 0);
  }
  // Synthesize when the data file doesn't enumerate inbound driver lanes.
  const POOL = ["OH", "PA-C", "IL-N", "TX-N", "FL", "GA-N", "CHICAGO", "NE-C", "NE-E", "TN/AL-N/MS-N"];
  const seed = region.id.split("").reduce((s, ch) => s + ch.charCodeAt(0), 0)
    + (day && day.key ? parseInt(String(day.key).slice(-4), 10) || 0 : 0);
  const groups = Math.min(empties, 3);
  // Pick distinct origin regions by walking the pool with a coprime stride
  // so we don't repeat the same source.
  const picks = [];
  let idx = seed % POOL.length;
  while (picks.length < groups && picks.length < POOL.length - 1) {
    const src = POOL[idx % POOL.length];
    if (src !== region.code && !picks.includes(src)) picks.push(src);
    idx += 3;
    if (idx > seed + POOL.length * 4) break;
  }
  const origins = [];
  let remaining = empties;
  picks.forEach((src, i) => {
    const amt = i === picks.length - 1 ? remaining : Math.max(1, Math.ceil(remaining / (picks.length - i)));
    if (amt <= 0) return;
    origins.push({ region: src, amt });
    remaining -= amt;
  });
  return origins;
}

// Mirror of emptyRepositionOrigins for the outbound side — distributes a
// cell's empty-reposition-out count across destination regions using
// flow.outLanes when available, falling back to a deterministic synth.
export function emptyRepositionDestinations(region, day, empties, flow) {
  if (!empties) return [];
  if (flow && flow.outLanes && flow.outLanes.length > 0) {
    let remaining = empties;
    const slice = flow.outLanes.slice(0, 3);
    return slice.map((l, i) => {
      const amt = i === slice.length - 1 ? remaining : Math.max(1, Math.ceil(remaining / (slice.length - i)));
      remaining = Math.max(0, remaining - amt);
      return { region: l.region, amt };
    }).filter(o => o.amt > 0);
  }
  const POOL = ["OH", "PA-C", "IL-N", "TX-N", "FL", "GA-N", "CHICAGO", "NE-C", "NE-E", "TN/AL-N/MS-N"];
  const seed = region.id.split("").reduce((s, ch) => s + ch.charCodeAt(0), 0)
    + (day && day.key ? parseInt(String(day.key).slice(-4), 10) || 0 : 0);
  const groups = Math.min(empties, 3);
  const picks = [];
  let idx = (seed + 5) % POOL.length;
  while (picks.length < groups && picks.length < POOL.length - 1) {
    const dst = POOL[idx % POOL.length];
    if (dst !== region.code && !picks.includes(dst)) picks.push(dst);
    idx += 3;
    if (idx > seed + POOL.length * 4) break;
  }
  const dests = [];
  let remaining = empties;
  picks.forEach((dst, i) => {
    const amt = i === picks.length - 1 ? remaining : Math.max(1, Math.ceil(remaining / (picks.length - i)));
    if (amt <= 0) return;
    dests.push({ region: dst, amt });
    remaining -= amt;
  });
  return dests;
}

// Synthesize a per-shipper breakdown of the customer-committed loads for a
// cell. Distributes the committed total across 1-2 customers per destination
// lane so the action panel can show "Walmart 3 loads → NE-C, Contract WM_0087"
// style detail. Deterministic: same cell always produces the same breakdown.
function customerCommitmentBreakdown(region, day, flow, committedTotal) {
  if (!committedTotal) return [];
  const roster = [
    { name: "Walmart",        tier: "Strategic", industry: "Retail" },
    { name: "Target",         tier: "Strategic", industry: "Retail" },
    { name: "Home Depot",     tier: "Strategic", industry: "Retail" },
    { name: "Kroger",         tier: "Strategic", industry: "Grocery" },
    { name: "Costco",         tier: "Strategic", industry: "Retail" },
    { name: "PepsiCo",        tier: "Core",      industry: "CPG" },
    { name: "Amazon",         tier: "Strategic", industry: "E-commerce" },
    { name: "Lowe's",         tier: "Core",      industry: "Retail" },
    { name: "General Mills",  tier: "Core",      industry: "CPG" },
    { name: "Procter & Gamble", tier: "Core",    industry: "CPG" },
  ];
  const seed = region.id.split("").reduce((s, ch) => s + ch.charCodeAt(0), 0)
    + (day && day.key ? parseInt(String(day.key).slice(-4), 10) || 0 : 0);
  const contractFor = (custName, laneIdx, i) => {
    const prefix = custName.replace(/[^A-Z]/g, "").slice(0, 2).padEnd(2, "X")
      || custName.slice(0, 2).toUpperCase();
    const num = (seed + laneIdx * 7 + i * 13) % 9000 + 1000;
    return `${prefix}_${num}`;
  };
  // Appointment windows — 6-hour slots
  const aptWindows = ["06:00–12:00", "08:00–14:00", "10:00–16:00", "14:00–20:00", "18:00–24:00"];

  const result = [];
  let rosterIdx = seed % roster.length;
  const lanes = (flow && flow.customers || []).filter(c => c.amt > 0);
  let laneSum = 0;
  lanes.forEach((lane, li) => {
    let remaining = lane.amt;
    laneSum += lane.amt;
    const nCust = lane.amt >= 3 ? 2 : 1;
    for (let i = 0; i < nCust && remaining > 0; i++) {
      const cust = roster[rosterIdx % roster.length];
      rosterIdx = (rosterIdx + 1) % roster.length;
      const amt = i === nCust - 1 ? remaining : Math.max(1, Math.floor(remaining / (nCust - i)));
      result.push({
        customer: cust.name,
        tier: cust.tier,
        industry: cust.industry,
        contract: contractFor(cust.name, li, i),
        dest: lane.dest || (lane.name || "").replace(/^→\s*/, "") || "—",
        amt,
        appointment: aptWindows[(seed + li + i) % aptWindows.length],
      });
      remaining -= amt;
    }
  });
  // Reconcile if flow.customers doesn't sum to committedTotal (partial data).
  const gap = Math.max(0, committedTotal - laneSum);
  if (gap > 0) {
    const cust = roster[rosterIdx % roster.length];
    result.push({
      customer: cust.name,
      tier: cust.tier,
      industry: cust.industry,
      contract: contractFor(cust.name, 99, 0),
      dest: "Multiple lanes",
      amt: gap,
      appointment: aptWindows[(seed + 97) % aptWindows.length],
      unallocated: true,
    });
  }
  return result;
}

// Split a destination's customer-committed count into "booked" (tender
// accepted · load is locked in) and "forecasted" (network model expects it
// based on the customer's volume pattern, but no tender yet). Deterministic
// by (region, day, dest) so the same cell always shows the same split
// across renders. ~55–95% booked per lane — most lanes heavily booked,
// a few 50/50, a few mostly forecasted. If we later wire this to
// CUSTOMER_DATA.rows[].sourceType, only this helper's body changes.
export function bookingSplit(region, day, dest, amt) {
  if (!amt) return { booked: 0, forecasted: 0 };
  const key = (region?.id || "") + (day?.key || "") + (dest || "");
  const seed = key.split("").reduce((s, ch) => s + ch.charCodeAt(0), 0);
  const ratio = 0.55 + ((seed % 7) / 7) * 0.4; // 0.55–0.95
  const booked = Math.min(amt, Math.round(amt * ratio));
  return { booked, forecasted: Math.max(0, amt - booked) };
}

// Split a daily total into its AM (0000–1200) and PM (1200–2400) halves
// deterministically by (region, day, laneId). Mirrors the 12-hour
// `start_time`/`end_time` windows in `network_aggregations` — the solver
// natively operates at 12h resolution but the Balance Manager grid is
// daily, so this helper surfaces the half-day split as an explainability
// detail inside the deep-dive drawer only.
// Ratio of AM traffic is biased by field kind (loads lean AM, driver
// events lean PM) with a ±15% deterministic swing per lane.
export function amPmSplit(region, day, laneId, amt, kind) {
  if (!amt) return { am: 0, pm: 0 };
  const key = (region?.id || "") + (day?.key || "") + (laneId || "") + (kind || "");
  const seed = key.split("").reduce((s, ch) => s + ch.charCodeAt(0), 0);
  const base =
    kind === "load"          ? 0.60 :   // loads skew morning
    kind === "driver-event"  ? 0.42 :   // driver events skew afternoon
                               0.50;
  const ratio = Math.max(0.2, Math.min(0.85, base + ((seed % 11) / 11 - 0.5) * 0.30));
  const am = Math.min(amt, Math.round(amt * ratio));
  return { am, pm: Math.max(0, amt - am) };
}

// Pill rendering a 0–1 recommendation confidence score. Green ≥0.85,
// primary ≥0.72, warning below. Used on deep-dive recommendation heads
// and elsewhere that surfaces a solver confidence.
export function ConfidencePill({ score, label = "Model confidence" }) {
  const pct = Math.round(score * 100);
  const tone = pct >= 85 ? "success" : pct >= 72 ? "primary" : "warning";
  const color = tone === "success" ? "var(--success)" : tone === "primary" ? "var(--primary)" : "var(--warning)";
  const bg = tone === "success" ? "var(--success-soft)" : tone === "primary" ? "var(--primary-soft)" : "var(--warning-soft)";
  return (
    <span style={{
      display:"inline-flex", alignItems:"center", gap:6,
      padding:"2px 8px",
      borderRadius:999,
      background:bg, color,
      fontSize:11, fontWeight:500,
      letterSpacing:"0.02em",
    }}
      title={`${label}: ${pct}%`}
    >
      {label} {pct}%
    </span>
  );
}

// Per-lane recommendation confidence — mirrors the `score` field on
// `network_management_recommendations` and `load_recommendations` from the
// parquet dataset. Returns a 0–1 confidence deterministic by cell + kind,
// so the same cell always shows the same score across renders.
// Range: 0.62–0.97. Kinds: "overall" | "procure" | "broker" | "reschedule".
export function recommendationScore(region, day, kind) {
  const key = (region?.id || "") + (day?.key || "") + (kind || "overall");
  const seed = key.split("").reduce((s, ch) => s + ch.charCodeAt(0), 0);
  const base = 0.62 + ((seed % 36) / 36) * 0.35; // 0.62 – 0.97
  // Kind biases keep procure higher-confidence than broker/reschedule.
  const bias =
    kind === "procure"   ?  0.02 :
    kind === "broker"    ? -0.03 :
    kind === "reschedule"? -0.05 : 0;
  return Math.max(0.5, Math.min(0.99, base + bias));
}

// Split a driver-event count by upstream status (future / in_progress /
// completed). Mirrors the parquet `driver_events_aggregations.type` field.
// Deterministic by (region, day, laneId) so the same lane always shows the
// same split. Earlier days (Mon/Tue) lean towards completed + in-progress,
// later days lean towards future.
export function driverEventStatusSplit(region, day, laneId, amt) {
  if (!amt) return { completed: 0, inProgress: 0, future: 0 };
  const key = (region?.id || "") + (day?.key || "") + (laneId || "");
  const seed = key.split("").reduce((s, ch) => s + ch.charCodeAt(0), 0);
  // Use day.key's tail digit as a rough "how far in the week" signal so
  // Mon shows mostly moving/done and Sun shows mostly future.
  const dayTail = parseInt(String(day?.key || "0").slice(-1), 10) || 0;
  const progressBias = Math.max(0.1, 0.9 - dayTail * 0.12);
  const progressRatio = progressBias + ((seed % 5) / 5) * 0.1;
  const moved = Math.min(amt, Math.round(amt * progressRatio));
  const future = amt - moved;
  const completedRatio = Math.max(0, Math.min(1, progressBias * 0.55 + ((seed % 3) / 3) * 0.15));
  const completed = Math.min(moved, Math.round(moved * completedRatio));
  const inProgress = Math.max(0, moved - completed);
  return { completed, inProgress, future };
}

function surplusBrokerageCandidates(region, day) {
  const destCities = [
    "Dallas, TX", "Atlanta, GA", "Chicago, IL", "Phoenix, AZ",
    "Denver, CO", "Memphis, TN", "Houston, TX", "Jacksonville, FL",
    "Indianapolis, IN", "Columbus, OH",
  ];
  const reasons = [
    "High deadhead · sub-target margin",
    "Low lane score · negative margin",
    "Backhaul mismatch · driver HOS risk",
    "Off-network lane · broker owns",
  ];
  const base = region.id.split("").reduce((s, ch) => s + ch.charCodeAt(0), 0);
  const dayKey = day && day.key ? parseInt(String(day.key).slice(-4), 10) || 0 : 0;
  const seed = base * 37 + dayKey;
  return [0, 1].map(i => {
    const n = seed + i * 131;
    return {
      id: `L-${1300000 + (n * 7 % 99000)}`,
      dest: destCities[(n + i * 3) % destCities.length],
      reason: reasons[(n + i) % reasons.length],
      margin: -(75 + (n * 11 % 120)),
    };
  });
}

// ──────────────────────────────────────────────────────────────
// Shared math: decompose a cell into the 4 numbers that matter
//   outboundTarget  — loads to dispatch from this region (TARGET)
//   committed       — of those, already locked by customers (no action)
//   needToProcure   — target − committed (loads still to win)
//   balance         — net driver capacity here
//   coverable       — min(balance, needToProcure): can we haul what we procure?
//   procurementGap  — needToProcure − coverable (must source drivers too)
// ──────────────────────────────────────────────────────────────
function decompose(cell) {
  const committed = Math.min(cell.customerLoadsIncoming, cell.target);
  const needToProcure = Math.max(0, cell.target - committed);
  const coverable = Math.min(cell.balance, needToProcure);
  const procurementGap = Math.max(0, needToProcure - cell.balance);
  return { committed, needToProcure, coverable, procurementGap };
}

// Hero math for "why N to procure when M short" — kept outside the
// components so the tooltip and the drawer derive identical numbers.
// shortCount       — target − balance (driver shortage)
// committedShort   — subset of shortCount absorbed by inbound customer commitments
// toProcure        — shortCount − committedShort (the actionable procurement count)
export function procurementHero(cell) {
  const shortCount = Math.max(0, cell.target - cell.balance);
  const committedShort = Math.min(cell.customerLoadsIncoming, shortCount);
  const toProcure = Math.max(0, shortCount - committedShort);
  return { shortCount, committedShort, toProcure };
}

// Shared "Outbound load sourcing" block — stacked bar + 3-row breakdown.
// Sliced by SECURE-STATUS (not by source): each load in the outbound
// target sits in exactly one of three buckets —
//   secured         — covered by local driver balance · ready to dispatch
//   committed       — inbound customer commitments filling the shortage
//   toProcure       — must actively source load + reposition capacity
// These sum to cell.target by construction. Rendered in both the balance-
// manager tooltip and the deep-dive drawer so they tell the same story.
export function LoadSourcingBlock({ cell, accent, status, region, day, flow, customersOpen: customersOpenProp, onToggleCustomers }) {
  const [customersOpenState, setCustomersOpenState] = React.useState(false);
  const isControlled = typeof customersOpenProp === "boolean";
  const customersOpen = isControlled ? customersOpenProp : customersOpenState;
  const setCustomersOpen = isControlled
    ? (next) => onToggleCustomers && onToggleCustomers(typeof next === "function" ? next(customersOpen) : next)
    : setCustomersOpenState;
  if (!cell || cell.target === 0) return null;
  const h = procurementHero(cell);
  const secured = Math.min(cell.balance, cell.target);
  const committedShort = h.committedShort;
  const toProcure = h.toProcure;
  const canExpandCustomers = Boolean(region && day && flow && committedShort > 0);
  const customerBreakdown = canExpandCustomers && customersOpen
    ? customerCommitmentBreakdown(region, day, flow, committedShort)
    : null;
  return (
    <div style={{display:"flex",flexDirection:"column",gap:12}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline"}}>
        <span style={{fontSize:11, color:"var(--text-mute)",textTransform:"uppercase",letterSpacing:"0.04em"}}>Outbound load sourcing</span>
        <span style={{fontSize:11, color:"var(--text-mute)"}}>Target {cell.target}</span>
      </div>
      {/* stacked bar: secured | committed | to-procure */}
      <div style={{position:"relative"}}>
        <div style={{display:"flex",height:14,borderRadius:5,overflow:"hidden",background:"var(--bg-subtle)"}}>
          {secured > 0 && (
            <div style={{width:`${(secured/cell.target)*100}%`, background:"var(--success)"}}/>
          )}
          {committedShort > 0 && (
            <div style={{width:`${(committedShort/cell.target)*100}%`, background:"var(--primary)"}}/>
          )}
          {toProcure > 0 && (
            <div style={{width:`${(toProcure/cell.target)*100}%`, background:accent, backgroundImage:"repeating-linear-gradient(45deg, transparent 0 3px, rgba(255,255,255,0.35) 3px 6px)"}}/>
          )}
        </div>
      </div>
      <div style={{display:"flex",flexDirection:"column",gap:8,fontSize:12}}>
        {secured > 0 && (
          <div style={{display:"grid",gridTemplateColumns:"10px 1fr auto",gap:10,alignItems:"center"}}>
            <span style={{width:10,height:10,background:"var(--success)",borderRadius:2}}/>
            <span style={{color:"var(--text-dim)"}}>Already secured
              <span style={{color:"var(--text-mute)",display:"block",fontSize:11}}>Drivers assigned · ready to dispatch</span>
            </span>
            <span style={{fontWeight:500,fontVariantNumeric:"tabular-nums"}}>{secured}</span>
          </div>
        )}
        {committedShort > 0 && canExpandCustomers && (
          <div>
            <button
              type="button"
              onClick={(e)=>{ e.stopPropagation(); setCustomersOpen(o=>!o); }}
              aria-expanded={customersOpen}
              style={{
                display:"grid", gridTemplateColumns:"10px 1fr auto 16px", gap:10, alignItems:"center",
                width:"100%", background:"none", border:"none", padding:0, cursor:"pointer", textAlign:"left",
                font:"inherit",
              }}
            >
              <span style={{width:10,height:10,background:"var(--primary)",borderRadius:2}}/>
              <span style={{color:"var(--text-dim)"}}>Customer commitments
                <span style={{color:"var(--text-mute)",display:"block",fontSize:11}}>Arrive without action</span>
              </span>
              <span style={{fontWeight:500,fontVariantNumeric:"tabular-nums"}}>{committedShort}</span>
              <span style={{display:"inline-flex", color:"var(--text-mute)", transform: customersOpen ? "rotate(0deg)" : "rotate(-90deg)", transition:"transform 120ms"}}>
                <Icon.chevronDown/>
              </span>
            </button>
            {customersOpen && customerBreakdown && customerBreakdown.length > 0 && (
              <div style={{marginTop:8, marginLeft:20, paddingLeft:10, borderLeft:"1px solid var(--border)", display:"flex", flexDirection:"column", gap:6}}>
                {customerBreakdown.map((c, i) => (
                  <div key={`${c.customer}-${c.contract}-${i}`} style={{display:"grid", gridTemplateColumns:"1fr auto", gap:8, alignItems:"baseline", fontSize:12}}>
                    <div style={{minWidth:0}}>
                      <div style={{color:"var(--text-dim)", fontWeight:500, whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis"}}>{c.customer}</div>
                      <div style={{color:"var(--text-mute)", fontSize:10}}>
                        {c.contract} · → {c.dest}
                      </div>
                    </div>
                    <span style={{fontWeight:500,fontVariantNumeric:"tabular-nums", color:"var(--primary)"}}>{c.amt}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {committedShort > 0 && !canExpandCustomers && (
          <div style={{display:"grid",gridTemplateColumns:"10px 1fr auto",gap:10,alignItems:"center"}}>
            <span style={{width:10,height:10,background:"var(--primary)",borderRadius:2}}/>
            <span style={{color:"var(--text-dim)"}}>Customer commitments
              <span style={{color:"var(--text-mute)",display:"block",fontSize:11}}>Arrive without action</span>
            </span>
            <span style={{fontWeight:500,fontVariantNumeric:"tabular-nums"}}>{committedShort}</span>
          </div>
        )}
        {toProcure > 0 && (
          <div style={{display:"grid",gridTemplateColumns:"10px 1fr auto",gap:10,alignItems:"center"}}>
            <span style={{width:10,height:10,background:accent,borderRadius:2,backgroundImage:"repeating-linear-gradient(45deg, transparent 0 2px, rgba(255,255,255,0.35) 2px 4px)"}}/>
            <span style={{color:"var(--text-dim)"}}>To procure
              <span style={{color:"var(--text-mute)",display:"block",fontSize:11}}>Must source load <em>and</em> reposition capacity</span>
            </span>
            <span style={{fontWeight:500,fontVariantNumeric:"tabular-nums"}}>{toProcure}</span>
          </div>
        )}
        {status && status.kind === "surplus" && (
          <div style={{display:"grid",gridTemplateColumns:"10px 1fr auto",gap:10,alignItems:"center", marginTop:4, paddingTop:8, borderTop:"1px dashed var(--border)"}}>
            <span style={{width:10,height:10,background:"var(--primary-soft)",border:"1px solid var(--primary)",borderRadius:2}}/>
            <span style={{color:"var(--text-dim)"}}>Spare capacity
              <span style={{color:"var(--text-mute)",display:"block",fontSize:11}}>Beyond target · available to absorb extra loads</span>
            </span>
            <span style={{fontWeight:500,fontVariantNumeric:"tabular-nums", color:"var(--primary)"}}>+{-status.diff}</span>
          </div>
        )}
      </div>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────
// Tooltip — reframed around outbound load sourcing
// ──────────────────────────────────────────────────────────────
function Tooltip({ cell, region, day, flow, variant, anchor, colorMode, launched, onLaunch, onViewInMap, onMouseEnter, onMouseLeave, rec }) {
  const ref = React.useRef(null);
  const [pos, setPos] = React.useState({ left: -9999, top: -9999, opacity: 0 });
  const [driverMathOpen, setDriverMathOpen] = React.useState(false);
  const [customersOpen, setCustomersOpen] = React.useState(false);
  // Atlas (Claude) explanation state. Reset whenever the user hovers a
  // different cell — `cell.id` (or region/day) is the identity here.
  const [atlas, setAtlas] = React.useState({ status: "idle", text: "", error: null });
  const atlasAbortRef = React.useRef(null);
  const cellKey = `${region?.id}|${day?.label}`;
  const cellKeyRef = React.useRef(cellKey);
  if (cellKeyRef.current !== cellKey) {
    cellKeyRef.current = cellKey;
    if (atlasAbortRef.current) { atlasAbortRef.current.abort(); atlasAbortRef.current = null; }
    if (atlas.status !== "idle") setAtlas({ status: "idle", text: "", error: null });
  }
  React.useEffect(() => () => {
    if (atlasAbortRef.current) atlasAbortRef.current.abort();
  }, []);

  // Always anchor the tooltip below the cell (anchor.y + gap), then clamp
  // upward only if the content would overflow the viewport. On collapse, the
  // tooltip returns to its natural anchor position. On expand, it pushes up
  // just enough to fit. The cursor stays over the (large) tooltip body
  // throughout, so it doesn't close mid-interaction.
  const reposition = React.useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 8;
    const gap = 14;
    // Prefer right of anchor; if clipped, flip left.
    let left = anchor.x + gap;
    if (left + rect.width > vw - pad) {
      // anchor.x is cell.right; place to the left of the cell
      left = Math.max(pad, (anchor.cellLeft ?? anchor.x) - gap - rect.width);
    }
    left = Math.max(pad, Math.min(left, vw - rect.width - pad));
    let top = anchor.y + gap;
    if (top + rect.height > vh - pad) top = vh - rect.height - pad;
    if (top < pad) top = pad;
    setPos({ left, top, opacity: 1 });
  }, [anchor.x, anchor.y, anchor.cellLeft]);

  React.useLayoutEffect(() => { reposition(); }, [reposition, cell, variant, launched, driverMathOpen, customersOpen, atlas.status, atlas.text]);

  if (!cell) return null;
  const status = cellStatus(cell);
  const d = decompose(cell);
  // Cell-consistent math: the amber number on the cell is the deficit AFTER
  // customer commitments absorb their share. Keep the tooltip hero in sync so
  // "to procure" means the same thing in both places.
  const shortCount = Math.max(0, cell.target - cell.balance);
  const committedShort = Math.min(cell.customerLoadsIncoming, shortCount);
  const toProcure = Math.max(0, shortCount - committedShort);

  const askAtlas = async () => {
    if (atlas.status === "loading" || atlas.status === "streaming") return;
    const ctrl = new AbortController();
    atlasAbortRef.current = ctrl;
    setAtlas({ status: "loading", text: "", error: null });
    try {
      await explainBalanceCell({
        cell, region, day, status,
        hero: { shortCount, committedShort, toProcure },
        rec,
        signal: ctrl.signal,
        onChunk: (delta) => setAtlas((cur) => ({
          ...cur,
          status: "streaming",
          text: cur.text + delta,
        })),
      });
      setAtlas((cur) => ({ ...cur, status: "done" }));
    } catch (err) {
      if (ctrl.signal.aborted) return;
      const msg = err.code === "MISSING_KEY"
        ? "Anthropic API key not configured. Add VITE_ANTHROPIC_API_KEY to .env.local and restart the dev server."
        : (err?.message || String(err));
      setAtlas({ status: "error", text: "", error: msg });
    }
  };

  const accent = colorMode === "singleAccent" ? "var(--primary)" : "var(--danger)";
  const color = {
    balanced: "var(--success)",
    deficit:  accent,
    surplus:  "var(--primary)",
  }[status.kind];
  const statusBg = {
    balanced: "var(--success-soft)",
    deficit:  colorMode === "singleAccent" ? "var(--primary-soft)" : "var(--danger-soft)",
    surplus:  "var(--primary-soft)",
  }[status.kind];

  const style = {
    left: pos.left,
    top:  pos.top,
    opacity: pos.opacity,
  };

  // ——— Hero numbers at top — mirrors the cell vocabulary ———
  const hero = (
    <div style={{padding:"14px 16px", borderBottom:"1px solid var(--border)"}}>
      {status.kind === "deficit" && toProcure > 0 && (
        <>
          <div style={{display:"flex",alignItems:"baseline",gap:8,marginBottom:2}}>
            <span style={{fontSize:28, fontWeight:500, color:"var(--warning)", fontVariantNumeric:"tabular-nums", lineHeight:1}}>{toProcure}</span>
            <span style={{fontSize:13, color:"var(--text-dim)", fontWeight:500}}>load{toProcure!==1?"s":""} to procure</span>
          </div>
          <div style={{fontSize:12, color:"var(--text-mute)", lineHeight:"16px"}}>
            of <strong style={{color:"var(--danger)"}}>{shortCount}</strong> load{shortCount!==1?"s":""} short ·{" "}
            <strong style={{color:"var(--primary)"}}>{committedShort}</strong> covered by customer commitments
          </div>
        </>
      )}
      {status.kind === "deficit" && toProcure === 0 && (
        <>
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:2}}>
            <Icon.check/>
            <span style={{fontSize:15, fontWeight:500, color:"var(--success)"}}>On plan — shortfall covered by customer commitments</span>
          </div>
          <div style={{fontSize:12, color:"var(--text-mute)", lineHeight:"16px"}}>
            <strong style={{color:"var(--danger)"}}>{shortCount}</strong> load{shortCount!==1?"s":""} short, all absorbed by{" "}
            <strong style={{color:"var(--primary)"}}>{committedShort}</strong> inbound customer commitment{committedShort!==1?"s":""}. No procurement needed.
          </div>
        </>
      )}
      {status.kind === "surplus" && (
        <>
          <div style={{display:"flex",alignItems:"baseline",gap:8,marginBottom:2}}>
            <span style={{fontSize:28, fontWeight:500, color:"var(--primary)", fontVariantNumeric:"tabular-nums", lineHeight:1}}>+{-status.diff}</span>
            <span style={{fontSize:13, color:"var(--text-dim)", fontWeight:500}}>load{-status.diff!==1?"s":""} over</span>
          </div>
          <div style={{fontSize:12, color:"var(--text-mute)", lineHeight:"16px"}}>
            <strong style={{color:"var(--text-dim)"}}>{cell.target}</strong> outbound target ·{" "}
            <strong style={{color:"var(--success)"}}>{cell.balance}</strong> driver capacity available
          </div>
        </>
      )}
      {status.kind === "balanced" && (
        <>
          <div style={{display:"flex",alignItems:"baseline",gap:8,marginBottom:2}}>
            {cell.target > 0 ? (
              <>
                <span style={{fontSize:28, fontWeight:500, color:"var(--success)", fontVariantNumeric:"tabular-nums", lineHeight:1}}>{cell.target}</span>
                <span style={{fontSize:13, color:"var(--text-dim)", fontWeight:500}}>on plan</span>
              </>
            ) : (
              <>
                <Icon.check/>
                <span style={{fontSize:15, fontWeight:500, color:"var(--success)"}}>On plan</span>
              </>
            )}
          </div>
          {cell.target > 0 && (
            <div style={{fontSize:12, color:"var(--text-mute)", lineHeight:"16px"}}>
              <strong style={{color:"var(--primary)"}}>{d.committed}</strong> from customers ·{" "}
              {d.coverable > 0 && <><strong style={{color:"var(--text-dim)"}}>{d.coverable}</strong> to procure against available drivers</>}
              {d.coverable === 0 && <>capacity matches target</>}
            </div>
          )}
        </>
      )}
    </div>
  );

  // ——— Load-sourcing breakdown (shared with the drawer) ———
  const sourcing = <LoadSourcingBlock cell={cell} accent={accent} status={status} region={region} day={day} flow={flow} customersOpen={customersOpen} onToggleCustomers={setCustomersOpen}/>;

  // ——— Driver balance math ———
  const Row = ({ op, lbl, sub, val, muted, bold }) => (
    <div className={"row" + (muted ? " muted" : "") + (bold ? " total" : "")}>
      <span className="op">{op}</span>
      <span className="lbl">{lbl}{sub && <span style={{color:"var(--text-mute)",fontSize:11}}> · {sub}</span>}</span>
      <span className="val">{val}</span>
    </div>
  );
  const formula = (
    <div className="tt-formula">
      <Row op="" lbl="Starting capacity" sub="trucks on duty" val={cell.startCapacity}/>
      <Row op="+" lbl="Driver inflow" sub="arriving from other regions" val={cell.driverInflow}/>
      <Row op="−" lbl="Driver outflow" sub="leaving to other regions" val={cell.driverOutflow}/>
      <Row op="−" lbl="Repositioning empties" val={cell.empties} muted={cell.empties===0}/>
      <Row op="−" lbl="Held / parked" val={cell.held} muted={cell.held===0}/>
      <Row op="−" lbl="Maintenance" val={cell.maintenance} muted={cell.maintenance===0}/>
      <hr/>
      <Row op="=" lbl="Driver capacity" sub="trucks available here" val={cell.balance} bold/>
      {cell.target > 0 && status.kind !== "surplus" && (
        <>
          <hr/>
          <Row op="+" lbl="Outbound target" sub="loads to move" val={cell.target}/>
          <Row op="−" lbl="Driver capacity" sub="subtotal above" val={cell.balance}/>
          <Row op="−" lbl="Expected committed loads" sub="customer-supplied drivers" val={committedShort} muted={committedShort===0}/>
          <hr/>
          <Row op="=" lbl="Loads to procure" sub="must source load + capacity" val={toProcure} bold/>
        </>
      )}
      {cell.target > 0 && status.kind === "surplus" && (
        <>
          <hr/>
          <div style={{fontSize:11, color:"var(--text-mute)", padding:"4px 0", fontStyle:"italic"}}>
            No procurement needed — driver capacity exceeds target by {-status.diff}
          </div>
        </>
      )}
    </div>
  );

  return (
    <div ref={ref} className="tooltip" style={style} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave}>
      <div className="tt-head">
        <div className="tt-title">
          {region.name}
          <span className="sub">· {day.full}</span>
        </div>
        <div className="tt-status" style={{background: statusBg, color}}>
          {status.kind === "balanced" ? "On plan"
            : status.kind === "deficit" ? `Short ${status.diff}`
            : `Surplus +${-status.diff}`}
        </div>
      </div>
      {hero}
      <div className="tt-body">
        {variant === "formula" && formula}
        {variant === "stack" && sourcing}
        {variant === "combined" && (
          <div style={{display:"flex",flexDirection:"column",gap:16}}>
            {sourcing}
            <div style={{height:1, background:"var(--border)"}}/>
            <div>
              <button
                type="button"
                onClick={(e)=>{ e.stopPropagation(); setDriverMathOpen(o => !o); }}
                style={{
                  display:"flex", alignItems:"center", justifyContent:"space-between", width:"100%",
                  background:"none", border:"none", padding:0, cursor:"pointer",
                  fontSize:11, color:"var(--text-mute)", textTransform:"uppercase", letterSpacing:"0.04em",
                  marginBottom: driverMathOpen ? 6 : 0,
                }}
                aria-expanded={driverMathOpen}
              >
                <span>Driver math</span>
                <span style={{display:"inline-flex", transform: driverMathOpen ? "rotate(0deg)" : "rotate(-90deg)", transition:"transform 120ms"}}>
                  <Icon.chevronDown/>
                </span>
              </button>
              {driverMathOpen && formula}
            </div>
          </div>
        )}
      </div>
      {status.kind === "deficit" && (
        <div style={{padding:"10px 12px", borderTop:"1px solid var(--border)", display:"flex", gap:8, alignItems:"center"}}>
          {launched ? (
            <div style={{display:"flex",alignItems:"center",gap:8,fontSize:12,color:"var(--primary)",fontWeight:500}}>
              <Spinner/> Securing freight — {region.name} · {day.label}
            </div>
          ) : (
            <button
              className="btn btn-primary btn-sm"
              style={{width:"100%", justifyContent:"center"}}
              onClick={(e)=>{ e.stopPropagation(); onLaunch && onLaunch(); }}
            >
              <Icon.target/> Launch agent — {region.name} · {day.label}
            </button>
          )}
        </div>
      )}
      {status.kind === "surplus" && rec && (() => {
        const HeaderLabels = {
          reschedule: "Reschedule candidates",
          reallocate: "Reallocation target",
          brokerage:  "Brokerage candidates",
        };
        const RecIcon = Icon[rec.icon] || Icon.swap;
        return (
          <div style={{padding:"10px 12px", borderTop:"1px solid var(--border)", display:"flex", flexDirection:"column", gap:8}}>
            {launched ? (
              <div style={{display:"flex",alignItems:"center",gap:8,fontSize:12,color:"var(--primary)",fontWeight:500}}>
                <Spinner/> {rec.verbActive} — {region.name} · {day.label}
              </div>
            ) : (
              <>
                <div style={{display:"flex",alignItems:"baseline",justifyContent:"space-between"}}>
                  <span style={{fontSize:11,color:"var(--text-mute)",textTransform:"uppercase",letterSpacing:"0.04em"}}>
                    {HeaderLabels[rec.type] || "Recommended action"}
                  </span>
                  <span style={{fontSize:11,color:"var(--text-faint)"}}>{rec.source}</span>
                </div>
                <div style={{display:"flex",flexDirection:"column",gap:4}}>
                  {rec.items.map((c) => (
                    <div
                      key={c.id}
                      style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:"6px 8px",background:"var(--bg-subtle)",borderRadius:4,borderLeft:"3px solid var(--purple)"}}
                    >
                      <div style={{display:"flex",flexDirection:"column",minWidth:0}}>
                        <span style={{fontSize:12,fontWeight:500,color:"var(--text-dim)",fontVariantNumeric:"tabular-nums"}}>
                          {rec.type === "reallocate" ? c.id : `${c.id} → ${c.dest}`}
                        </span>
                        <span style={{fontSize:10,color:"var(--text-mute)"}}>
                          {rec.type === "brokerage" ? c.reason : c.note}
                        </span>
                      </div>
                      {rec.type === "brokerage" && (
                        <span style={{fontSize:12,fontWeight:500,color:"var(--danger)",fontVariantNumeric:"tabular-nums",marginLeft:10}}>
                          −${Math.abs(c.margin)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
                <button
                  className="btn btn-primary btn-sm"
                  style={{width:"100%", justifyContent:"center"}}
                  onClick={(e)=>{ e.stopPropagation(); onLaunch && onLaunch(); }}
                >
                  <RecIcon/> {rec.cta}
                </button>
              </>
            )}
          </div>
        );
      })()}
      <div style={{padding:"10px 12px", borderTop:"1px solid var(--border)", display:"flex", flexDirection:"column", gap:8}}>
        <div style={{display:"flex", justifyContent:"space-between", alignItems:"center", gap:8}}>
          <span style={{fontSize:11, color:"var(--text-mute)", textTransform:"uppercase", letterSpacing:"0.04em"}}>
            Atlas explanation
          </span>
          {(atlas.status === "idle" || atlas.status === "error") && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={(e) => { e.stopPropagation(); askAtlas(); }}
              disabled={!isApiKeyConfigured()}
              title={isApiKeyConfigured() ? "Ask Atlas to explain this region/day" : "Set VITE_ANTHROPIC_API_KEY in .env.local"}
              style={{padding:"4px 10px"}}
            >
              <Icon.sparkle/> Ask Atlas
            </button>
          )}
          {(atlas.status === "loading" || atlas.status === "streaming") && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={(e) => {
                e.stopPropagation();
                if (atlasAbortRef.current) atlasAbortRef.current.abort();
                setAtlas({ status: "idle", text: "", error: null });
              }}
              style={{padding:"4px 10px"}}
            >
              Stop
            </button>
          )}
          {atlas.status === "done" && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={(e) => { e.stopPropagation(); setAtlas({ status: "idle", text: "", error: null }); }}
              title="Clear explanation"
              style={{padding:"4px 10px"}}
            >
              <Icon.sparkle/> Ask again
            </button>
          )}
        </div>
        {(atlas.status === "loading" || atlas.status === "streaming" || atlas.status === "done") && (
          <div style={{
            fontSize:12,
            lineHeight:1.55,
            color:"var(--text)",
            background:"var(--bg-soft)",
            borderLeft:"3px solid var(--primary)",
            borderRadius:"0 6px 6px 0",
            padding:"8px 10px",
            whiteSpace:"pre-wrap",
          }}>
            {atlas.text || (atlas.status === "loading" ? "Asking Atlas…" : "")}
          </div>
        )}
        {atlas.status === "error" && (
          <div style={{
            fontSize:12,
            color:"var(--danger)",
            background:"var(--danger-soft)",
            borderLeft:"3px solid var(--danger)",
            borderRadius:"0 6px 6px 0",
            padding:"8px 10px",
          }}>
            {atlas.error}
          </div>
        )}
      </div>
      <div className="tt-foot">
        {onViewInMap ? (
          <button
            type="button"
            className="tt-foot-link"
            onClick={(e) => { e.stopPropagation(); onViewInMap(); }}
          >
            View in map →
          </button>
        ) : (
          <span>Click for full breakdown →</span>
        )}
        <span style={{color:"var(--text-faint)"}}>Updated 01:00 EST</span>
      </div>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────
// Fleet day actions — derived from the day's KPI breaches. Mirrors the
// network drawer's action panel (recommendation card with head + body + CTA),
// so the action language stays consistent with the rest of the app.
// ──────────────────────────────────────────────────────────────
export function deriveFleetActions(fleet, day, dayEntry, kpiThresholds, weekTotals) {
  const t = kpiThresholds || {};
  const actions = [];
  // Friendly label for the fleet's primary customer (CTAs read better than
  // raw short-codes like "GENERAL"). Falls back to the stripped short-code if
  // the fleet hasn't supplied one.
  const primaryCustomer =
    fleet.primaryCustomerLabel ||
    (fleet.customerIds && fleet.customerIds[0] || "the customer").replace(/_1[AB]$/i, "");

  // Underutilization → free up capacity for spot loads, or stand routes down
  if (t.utilizationPct != null && dayEntry.utilizationPct < t.utilizationPct) {
    const idleSlots = Math.max(1, Math.round(fleet.drivers * (1 - dayEntry.utilizationPct/100) * 0.6));
    const gap = (t.utilizationPct - dayEntry.utilizationPct).toFixed(0);
    actions.push({
      id: "util-low",
      tone: "warning",
      icon: "info",
      color: "var(--warning)",
      title: `${idleSlots} dispatch slot${idleSlots!==1?"s":""} unused — add spot loads`,
      confidence: 0.81,
      body: (
        <>Utilization <strong>{dayEntry.utilizationPct}%</strong> is <strong>{gap} pts</strong> below the <strong>{t.utilizationPct}%</strong> threshold. Pull from the open EDI queue, or stand down 1–2 routes to protect on-time later in the week.</>
      ),
      ctas: [
        { icon: "bell", label: "Find spot loads", primary: true },
        { icon: "calendar", label: "Plan stand-down" },
      ],
    });
  }

  // High deadhead → backhaul / re-sequence
  if (t.deadheadPct != null && dayEntry.deadheadPct > t.deadheadPct) {
    const emptyMi = Math.round(dayEntry.miles * dayEntry.deadheadPct / 100);
    const gap = (dayEntry.deadheadPct - t.deadheadPct).toFixed(0);
    actions.push({
      id: "deadhead-high",
      tone: "warning",
      icon: "swap",
      color: "var(--warning)",
      title: `Find backhaul — ${gap} pts over deadhead threshold`,
      confidence: 0.74,
      body: (
        <>Each truck ran roughly <strong>{emptyMi} empty miles</strong>. Search backhaul on the home → return lane, or re-sequence pickups to consolidate.</>
      ),
      ctas: [
        { icon: "swap", label: "Search backhaul lanes", primary: true },
        { icon: "calendar", label: "Re-sequence pickups" },
      ],
    });
  }

  // Late delivery risk → notify customer, expedite worst lanes
  if (t.onTimePct != null && dayEntry.onTimePct < t.onTimePct) {
    const lateLoads = Math.max(1, Math.round(dayEntry.loads * (1 - dayEntry.onTimePct/100)));
    const gap = (t.onTimePct - dayEntry.onTimePct).toFixed(0);
    actions.push({
      id: "on-time-low",
      tone: "danger",
      icon: "warn",
      color: "var(--danger)",
      title: `${lateLoads} load${lateLoads!==1?"s":""} at risk of late delivery`,
      confidence: 0.92,
      body: (
        <>On-time <strong>{dayEntry.onTimePct}%</strong> is <strong>{gap} pts</strong> below the <strong>{t.onTimePct}%</strong> floor. Proactively notify <strong>{primaryCustomer}</strong> and consider expedite for the worst-performing lanes.</>
      ),
      ctas: [
        { icon: "bell", label: `Notify ${primaryCustomer}`, primary: true },
        { icon: "target", label: "Expedite worst lanes" },
      ],
    });
  }

  // Volume well below week average → demand-side action
  if (weekTotals && actions.length === 0) {
    const loadsDelta = dayEntry.loads - weekTotals.loadsPerDay;
    if (loadsDelta < -0.2 * weekTotals.loadsPerDay) {
      actions.push({
        id: "volume-soft",
        tone: "primary",
        icon: "info",
        color: "var(--primary)",
        title: `Volume soft — ${Math.round(-loadsDelta)} loads below 7-day avg`,
        confidence: 0.68,
        body: (
          <>Today's <strong>{dayEntry.loads}</strong> loads is below the week average of <strong>{weekTotals.loadsPerDay.toFixed(1)}</strong>. Check if {primaryCustomer} has tendered late, or open a brokerage channel to fill capacity.</>
        ),
        ctas: [
          { icon: "bell", label: `Check ${primaryCustomer} tender queue`, primary: true },
          { icon: "swap", label: "Open brokerage channel" },
        ],
      });
    }
  }

  // No threshold breaches and volume is on plan → on-plan acknowledgment
  if (actions.length === 0) {
    actions.push({
      id: "on-plan",
      tone: "ok",
      icon: "check",
      color: "var(--success)",
      title: "On plan — no action needed",
      body: (
        <>All KPIs within thresholds for {day.full}. Continue monitoring; tomorrow's dispatch is queued.</>
      ),
      ctas: [
        { icon: "calendar", label: "Review next 24h" },
      ],
    });
  }

  return actions;
}

// ──────────────────────────────────────────────────────────────
// Fleet day body — replaces the LOADS / DRIVERS / ACTION panels when a local
// fleet is selected. Three sub-panels mirror the network drawer's structure:
//   1. METRICS  — headline stats + 6 KPI tiles
//   2. ACTIONS  — derived recommendation cards with CTAs
//   3. CONTEXT  — dispatch note + opt-in "Ask AI" summary
// ──────────────────────────────────────────────────────────────
function FleetDayBody({ fleet, day, kpiThresholds, onClose }) {
  const dayEntry = fleet.weekly.find((w) => w.dayKey === day.key);
  const hardcodedNote = (fleet.notes && fleet.notes[day.key]) || "No dispatch note for this day.";
  const [aiText, setAiText] = React.useState(null);
  const [aiLoading, setAiLoading] = React.useState(false);
  const [aiError, setAiError] = React.useState(null);
  const hasApiKey = !!import.meta.env.VITE_ANTHROPIC_API_KEY;

  const askAI = async () => {
    setAiLoading(true);
    setAiError(null);
    try {
      const txt = await explainFleetDay({
        fleet,
        day,
        dayEntry,
        weekly: fleet.weekly,
        hardcodedNote,
      });
      setAiText(txt);
    } catch (err) {
      setAiError(err.message || "Failed to generate summary");
    } finally {
      setAiLoading(false);
    }
  };

  if (!dayEntry) {
    return (
      <div className="detail-drawer">
        <div className="drawer-inner">
          <div className="drawer-section">No data for {day.full}</div>
        </div>
      </div>
    );
  }

  const t = kpiThresholds || {};
  const rows = [
    { label: "Loads",        value: dayEntry.loads,                     unit: "" },
    { label: "Miles / truck", value: dayEntry.miles.toLocaleString(),    unit: "mi" },
    { label: "Utilization",  value: dayEntry.utilizationPct,            unit: "%", breach: t.utilizationPct != null && dayEntry.utilizationPct < t.utilizationPct, threshold: t.utilizationPct, op: "<" },
    { label: "Deadhead",     value: dayEntry.deadheadPct,               unit: "%", breach: t.deadheadPct    != null && dayEntry.deadheadPct    > t.deadheadPct,    threshold: t.deadheadPct,    op: ">" },
    { label: "On-time",      value: dayEntry.onTimePct,                 unit: "%", breach: t.onTimePct      != null && dayEntry.onTimePct      < t.onTimePct,      threshold: t.onTimePct,      op: "<" },
    { label: "Revenue",      value: "$" + dayEntry.revenue.toLocaleString(), unit: "" },
  ];

  // Headline stats — always-visible context above the detailed KPI grid
  const weekTotals = computeWeekTotals(fleet);
  const activeDrivers = Math.round(fleet.drivers * dayEntry.utilizationPct / 100);
  const loadsDelta = dayEntry.loads - (weekTotals?.loadsPerDay || 0);
  const loadsDeltaTone = loadsDelta > 0.5 ? "success" : loadsDelta < -0.5 ? "danger" : "primary";
  const loadsDeltaLabel = loadsDelta >= 0.5 ? "Above wk avg" : loadsDelta <= -0.5 ? "Below wk avg" : "On wk avg";

  // Derived actions for the day (at most ~3 cards)
  const actions = deriveFleetActions(fleet, day, dayEntry, t, weekTotals);
  const breachCount = actions.filter(a => a.tone === "warning" || a.tone === "danger").length;

  return (
    <div className="detail-drawer">
      <div className="drawer-inner">
        <div className="drawer-section">
          <div className="drawer-section-title">
            <span>Fleet operations · {day.full}</span>
            <span className="sub">{fleet.name} · {fleet.type}</span>
          </div>

          {/* Headline stats — mirrors the network drawer's "Locked in / To procure" pair */}
          <div className="fleet-day-headline">
            <div className="fleet-day-stat tone-primary">
              <div className="label">Drivers active</div>
              <div className="value">{activeDrivers}<span className="of"> / {fleet.drivers}</span></div>
              <div className="sub">{dayEntry.utilizationPct}% utilization</div>
            </div>
            <div className={"fleet-day-stat tone-" + loadsDeltaTone}>
              <div className="label">{loadsDeltaLabel}</div>
              <div className="value">{loadsDelta >= 0 ? "+" : ""}{loadsDelta.toFixed(1)}<span className="of"> loads</span></div>
              <div className="sub">vs 7-day avg of {weekTotals.loadsPerDay.toFixed(1)}</div>
            </div>
          </div>

          <div className="fleet-day-kpi-grid">
            {rows.map((r) => (
              <div key={r.label} className={"fleet-day-kpi" + (r.breach ? " breach" : "")}>
                <div className="fdk-label">{r.label}</div>
                <div className="fdk-value">
                  {r.value}{r.unit && <span className="unit">{r.unit}</span>}
                </div>
                {r.threshold != null && (
                  <div className="fdk-threshold">
                    Alert if {r.op} {r.threshold}%
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Action panel — the operator's "what to do about this day" */}
        <div className="drawer-section">
          <div className="drawer-section-title">
            <span>Recommended actions</span>
            <span
              className="sub"
              style={{
                color: breachCount > 0 ? "var(--warning)" : "var(--success)",
                textTransform: "uppercase",
                fontWeight: 500,
                letterSpacing: "0.04em",
              }}
            >
              {breachCount > 0
                ? `${breachCount} breach${breachCount !== 1 ? "es" : ""}`
                : "On plan"}
            </span>
          </div>

          {actions.map((a) => {
            const IconC = Icon[a.icon] || Icon.info;
            const wrapClass =
              "recommendation" +
              (a.tone === "ok" ? " ok" : a.tone === "primary" ? " balanced-ok" : "");
            return (
              <div key={a.id} className={wrapClass}>
                <div
                  className="head"
                  style={{
                    color: a.color,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <span style={{display:"inline-flex", alignItems:"center", gap:6}}>
                    <IconC/> {a.title}
                  </span>
                  {a.confidence != null && (
                    <ConfidencePill score={a.confidence} label="Match"/>
                  )}
                </div>
                <div className="body">{a.body}</div>
                <div className="cta" style={{display:"flex", gap:6, flexWrap:"wrap"}}>
                  {a.ctas.map((cta, i) => {
                    const CtaIcon = cta.icon ? (Icon[cta.icon] || null) : null;
                    return (
                      <button
                        key={i}
                        className={cta.primary ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
                      >
                        {CtaIcon && <CtaIcon/>} {cta.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        <div className="drawer-section">
          <div className="drawer-section-title">
            <span>What happened</span>
            <span className="sub">{aiText ? "AI summary" : "Dispatch note"}</span>
          </div>

          <div className="fleet-day-explanation">
            {aiLoading ? (
              <div className="fleet-day-explain-loading">
                <Spinner/> <span>Asking Claude…</span>
              </div>
            ) : (
              <p>{aiText || hardcodedNote}</p>
            )}
            {aiError && (
              <div className="fleet-day-explain-error">
                <Icon.warn/> {aiError}
              </div>
            )}
          </div>

          <div className="fleet-day-explain-actions">
            <button
              className="btn btn-secondary btn-sm"
              onClick={askAI}
              disabled={aiLoading || !hasApiKey}
              title={hasApiKey ? "Generate a fresh 2-sentence summary with Claude" : "Set VITE_ANTHROPIC_API_KEY in .env.local to enable"}
            >
              <Icon.bolt/> {aiText ? "Re-ask AI" : "Ask AI"}
            </button>
            {aiText && (
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => { setAiText(null); setAiError(null); }}
              >
                Show dispatch note
              </button>
            )}
            {!hasApiKey && (
              <span className="fleet-day-explain-hint">
                Set <code>VITE_ANTHROPIC_API_KEY</code> in <code>.env.local</code> to enable AI summary.
              </span>
            )}
          </div>
        </div>

        <div className="drawer-section" style={{textAlign:"right"}}>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────
// Detail drawer — three panels:
//   1. LOADS    — inbound (customer-committed) ↔ outbound (target)
//   2. DRIVERS  — inflow ↔ balance ↔ outflow
//   3. ACTION   — recommendation + CTAs
//
// When `fleetScope === "local"`, the drawer renders FleetDayBody instead —
// a fleet-day operational breakdown with the six KPI cards and an optional
// "Ask AI" explanation.
// ──────────────────────────────────────────────────────────────
function DetailDrawer({ region, cell, day, flow, colorMode, onClose, dataInaccuracies, onOpenDataQuality, onLaunch, launched, fleetScope, fleet, kpiThresholds }) {
  if (fleetScope === "local" && fleet) {
    return <FleetDayBody fleet={fleet} day={day} kpiThresholds={kpiThresholds} onClose={onClose}/>;
  }
  const status = cellStatus(cell);
  const d = decompose(cell);
  const accent = colorMode==="singleAccent" ? "var(--primary)" : "var(--danger)";
  const statusColor = {
    balanced: "var(--success)",
    deficit:  accent,
    surplus:  "var(--primary)",
  }[status.kind];
  const drawerRef = React.useRef(null);

  // Position sankey-row tooltips with fixed coordinates so they escape the
  // drawer's overflow:hidden clip. On pointer enter, measure the tip's true
  // size and place it below the row — or above if below would overflow the
  // viewport. Horizontal alignment anchors to the row's edge and clamps to
  // the viewport so the tip never clips on the side either.
  React.useEffect(() => {
    const root = drawerRef.current;
    if (!root) return;
    const place = (node) => {
      const tip = node.querySelector(":scope > .flow-tip");
      if (!tip) return;
      // Measure off-screen-but-rendered so offsetWidth/Height are accurate.
      const prevVis = tip.style.visibility;
      const prevOpa = tip.style.opacity;
      tip.style.visibility = "hidden";
      tip.style.opacity = "0";
      tip.style.top = "-9999px";
      tip.style.left = "-9999px";
      const tipW = tip.offsetWidth;
      const tipH = tip.offsetHeight;
      const rowRect = node.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const pad = 8;
      const gap = 6;
      // Prefer below; flip above when below would clip.
      const spaceBelow = vh - rowRect.bottom;
      const showAbove = spaceBelow < tipH + pad && rowRect.top > tipH + pad;
      const top = showAbove
        ? Math.max(pad, rowRect.top - gap - tipH)
        : Math.min(vh - tipH - pad, rowRect.bottom + gap);
      // Anchor to the side (right for right-aligned panels, left otherwise),
      // then clamp into the viewport.
      const preferRight = node.classList.contains("flow-tip-right");
      let left = preferRight
        ? rowRect.right - tipW
        : rowRect.left;
      left = Math.max(pad, Math.min(left, vw - tipW - pad));
      tip.style.top = top + "px";
      tip.style.left = left + "px";
      tip.style.visibility = prevVis;
      tip.style.opacity = prevOpa;
    };
    const onEnter = (e) => place(e.currentTarget);
    const nodes = root.querySelectorAll(".flow-node");
    nodes.forEach(n => n.addEventListener("pointerenter", onEnter));
    // Reposition when the drawer scrolls or the window resizes.
    const onReflow = () => {
      const hovered = root.querySelector(".flow-node:hover");
      if (hovered) place(hovered);
    };
    window.addEventListener("scroll", onReflow, true);
    window.addEventListener("resize", onReflow);
    return () => {
      nodes.forEach(n => n.removeEventListener("pointerenter", onEnter));
      window.removeEventListener("scroll", onReflow, true);
      window.removeEventListener("resize", onReflow);
    };
  }, [cell, flow]);

  // Per-destination booking split (booked vs. forecasted) aggregated across
  // the LOADS panel's customer lanes. `otherSplit` covers the committed
  // total that isn't itemized per lane (shown as "other lanes" fallback).
  const customerSplits = (flow?.customers || []).map(c => ({
    ...c,
    ...bookingSplit(region, day, c.dest || c.name, c.amt || 0),
  }));
  const laneSum = customerSplits.reduce((s, c) => s + (c.amt || 0), 0);
  const otherAmt = Math.max(0, d.committed - laneSum);
  const otherSplit = bookingSplit(region, day, "other", otherAmt);
  const customerBookingTotals = {
    booked: customerSplits.reduce((s, c) => s + c.booked, 0) + otherSplit.booked,
    forecasted: customerSplits.reduce((s, c) => s + c.forecasted, 0) + otherSplit.forecasted,
  };

  // Per-destination customer roster (from the shared breakdown helper) for
  // the sankey-row hover tooltips — each flow-node for a destination can
  // surface the specific customers, contract IDs, and pickup windows behind
  // its committed total.
  const commitments = d.committed > 0
    ? customerCommitmentBreakdown(region, day, flow, d.committed)
    : [];
  const commitmentsByDest = commitments.reduce((m, c) => {
    const key = (c.dest || "").toString();
    (m[key] = m[key] || []).push(c);
    return m;
  }, {});

  // Render a single customer-commitment row with booked/forecasted styling.
  // Booked loads share the Outbound-load-sourcing bar's green "Already
  // secured" color. Forecasted loads keep customer-commitment blue (dashed,
  // lower opacity) to signal they're not yet tendered. Mixed rows get a
  // gradient border and inline colored sub-label.
  const renderCustomerRow = (c, keyPrefix, i) => {
    const allBooked = c.forecasted === 0;
    const allForecasted = c.booked === 0 && c.forecasted > 0;
    const borderColor = allBooked
      ? "var(--success)"
      : allForecasted
        ? "var(--primary)"
        : "var(--success)"; // mixed uses borderImage — borderColor is fallback
    const borderLineStyle = allForecasted ? "dashed" : "solid";
    const mixedBorderImage = !allBooked && !allForecasted
      ? `linear-gradient(to bottom, var(--success) 0 ${(c.booked/c.amt)*100}%, var(--primary) ${(c.booked/c.amt)*100}% 100%) 1`
      : undefined;
    const sub = allBooked ? (
      <span style={{color:"var(--success)"}}>{c.booked} booked load{c.booked!==1?"s":""}</span>
    ) : allForecasted ? (
      <span style={{color:"var(--primary)"}}>{c.forecasted} expected committed load{c.forecasted!==1?"s":""} · not yet tendered</span>
    ) : (
      <>
        <span style={{color:"var(--success)"}}>{c.booked} booked</span>
        {" · "}
        <span style={{color:"var(--primary)"}}>{c.forecasted} expected committed</span>
      </>
    );
    const qtyColor = allForecasted ? "var(--primary)" : "var(--success)";
    const customersForDest = c.dest ? (commitmentsByDest[c.dest] || []) : [];
    const tipIsOther = c.name && c.name.toLowerCase().includes("other lanes");
    const tip = (
      <div className="flow-tip">
        <div className="tip-head">
          <strong>{c.name}</strong>
          <span className="sub">Customer commitment</span>
        </div>
        <div className="tip-row">
          <span className="l">Total loads</span>
          <span className="r">{c.amt}</span>
        </div>
        <div className="tip-row">
          <span className="l" style={{color:"var(--success)"}}>Booked · EDI accepted</span>
          <span className="r" style={{color:"var(--success)"}}>{c.booked}</span>
        </div>
        <div className="tip-row">
          <span className="l" style={{color:"var(--primary)"}}>Expected committed · not yet tendered</span>
          <span className="r" style={{color:"var(--primary)"}}>{c.forecasted}</span>
        </div>
        {customersForDest.length > 0 && (
          <>
            <div style={{marginTop:8, marginBottom:4, fontSize:10, color:"var(--text-mute)", textTransform:"uppercase", letterSpacing:"0.04em", fontWeight:500}}>
              Shippers
            </div>
            {customersForDest.map((cust, ci) => (
              <div key={ci} className="tip-row">
                <span className="l">
                  {cust.customer}
                  <span className="sub-l">{cust.tier} · {cust.industry} · {cust.contract} · {cust.appointment}</span>
                </span>
                <span className="r">{cust.amt}</span>
              </div>
            ))}
          </>
        )}
        {tipIsOther && (
          <div className="tip-note">
            These customer commits dispatch to lanes not individually itemized in the sankey. The network-model forecast still counts them against the outbound target.
          </div>
        )}
      </div>
    );
    const isRightSide = keyPrefix.startsWith("out-");
    return (
      <div key={keyPrefix+i} className={"flow-node customer" + (isRightSide ? " flow-tip-right" : "")}
           style={{
             borderLeft: `3px ${borderLineStyle} ${borderColor}`,
             borderImage: mixedBorderImage,
             opacity: allForecasted ? 0.85 : 1,
           }}>
        <span className="nn">
          {c.name}
          <span style={{display:"block",fontSize:10,color:"var(--text-mute)",fontWeight:400,marginTop:1}}>
            {sub}
          </span>
        </span>
        <span className="qty" style={{color: qtyColor}}>{c.amt}</span>
        {tip}
      </div>
    );
  };

  return (
    <div className="detail-drawer" ref={drawerRef}>
      <div className="drawer-inner">

        {/* ——— Panel 1: LOADS (supply ↔ outbound target, balanced) ——— */}
        {/* The sankey balances: every outbound load has a source on the left
            (customer commitment, market procurement w/ truck, or market
            procurement w/ driver event). LEFT total == MIDDLE ring == RIGHT
            total == cell.target. */}
        <div className="drawer-section">
          <div className="drawer-section-title">
            <span>Loads · {day.full}</span>
            <span className="sub">Supply sources → outbound target (balanced)</span>
          </div>

          {(() => {
            if (!dataInaccuracies || dataInaccuracies.length === 0) return null;
            const matches = dataInaccuracies.filter(r =>
              (r.origRegion === region.id && r.origDayKey === day.key) ||
              (r.destRegion === region.id && r.destDayKey === day.key)
            );
            if (matches.length === 0) return null;
            const dropped = matches.filter(r => r.outcome === "dropped").length;
            const warnings = matches.filter(r => r.outcome === "warning").length;
            return (
              <div
                className={"drawer-dq-strip" + (dropped > 0 ? " has-dropped" : "")}
                onClick={() => onOpenDataQuality && onOpenDataQuality()}
                title="Click for detail"
              >
                <Icon.warn/>
                <span className="dq-text">
                  {dropped > 0 && <strong style={{color:"var(--danger)"}}>{dropped} dropped</strong>}
                  {dropped > 0 && warnings > 0 && " · "}
                  {warnings > 0 && <strong style={{color:"var(--warning)"}}>{warnings} warning{warnings!==1?"s":""}</strong>}
                  {" "}upstream record{matches.length!==1?"s":""} touching this region-day
                </span>
                <span className="dq-link">View detail</span>
              </div>
            );
          })()}

          <div className="flow-diagram">
            {/* Left: load supply — sums to cell.target */}
            <div className="flow-side">
              <div className="flow-group-title">
                <span>
                  Load supply
                  {d.committed > 0 && customerBookingTotals.booked > 0 && customerBookingTotals.forecasted > 0 && (
                    <span style={{display:"block",fontSize:10,color:"var(--text-mute)",fontWeight:400,marginTop:1,letterSpacing:0,textTransform:"none"}}>
                      <span style={{color:"var(--success)"}}>{customerBookingTotals.booked} booked</span>
                      {" · "}
                      <span style={{color:"var(--primary)"}}>{customerBookingTotals.forecasted} expected committed</span>
                    </span>
                  )}
                </span>
                <span className="amt">{cell.target}</span>
              </div>
              {cell.target === 0 && (
                <div style={{fontSize:12, color:"var(--text-faint)", padding:"8px 12px"}}>No outbound loads planned</div>
              )}

              {/* Customer commitments — per-destination breakdown where we have
                  it, plus a reconciler row if the per-lane amounts don't sum
                  to the cell's committed total (stale / partial data). Each
                  row shows the booked vs. forecasted split. */}
              {d.committed > 0 && customerSplits.length > 0 && customerSplits.map((c, i) =>
                renderCustomerRow(c, "cust-", i)
              )}
              {(() => {
                if (d.committed > 0 && customerSplits.length === 0) {
                  const s = bookingSplit(region, day, "all", d.committed);
                  return renderCustomerRow(
                    { name: "Customer commitments", amt: d.committed, booked: s.booked, forecasted: s.forecasted },
                    "cust-all-", 0
                  );
                }
                if (otherAmt > 0) {
                  return renderCustomerRow(
                    { name: "Customer commitments · other lanes", amt: otherAmt, booked: otherSplit.booked, forecasted: otherSplit.forecasted },
                    "cust-other-", 0
                  );
                }
                return null;
              })()}

              {/* Market procurement — truck already in region */}
              {d.coverable > 0 && (
                <div className="flow-node" style={{borderLeft:"3px solid var(--warning)"}}>
                  <span className="nn">
                    To procure — truck ready
                    <span style={{display:"block",fontSize:10,color:"var(--text-mute)",fontWeight:400,marginTop:1}}>
                      Source load from market · driver already here
                    </span>
                  </span>
                  <span className="qty" style={{color:"var(--warning)"}}>{d.coverable}</span>
                  <div className="flow-tip">
                    <div className="tip-head">
                      <strong>Market procurement · truck ready</strong>
                      <span className="sub">To procure</span>
                    </div>
                    <div className="tip-row">
                      <span className="l">Loads to source</span>
                      <span className="r" style={{color:"var(--warning)"}}>{d.coverable}</span>
                    </div>
                    <div className="tip-row">
                      <span className="l">Driver status</span>
                      <span className="r">Already in region</span>
                    </div>
                    <div className="tip-note">
                      Procurement agents accept an EDI tender or win a spot-market load. No repositioning needed — the truck is here. Typically the highest-margin procurement since there's no deadhead cost.
                    </div>
                  </div>
                </div>
              )}

              {/* Market procurement — also need a driver event */}
              {d.procurementGap > 0 && (
                <div className="flow-node" style={{borderLeft:"3px solid "+accent, background:"var(--danger-soft)"}}>
                  <span className="nn" style={{color:accent}}>
                    To procure — driver event needed
                    <span style={{display:"block",fontSize:10,color:"var(--text-mute)",fontWeight:400,marginTop:1}}>
                      Source load + reposition truck ({d.procurementGap} driver event{d.procurementGap!==1?"s":""})
                    </span>
                  </span>
                  <span className="qty" style={{color:accent}}>{d.procurementGap}</span>
                  <div className="flow-tip">
                    <div className="tip-head">
                      <strong style={{color:accent}}>Market procurement · driver event needed</strong>
                      <span className="sub">To procure</span>
                    </div>
                    <div className="tip-row">
                      <span className="l">Loads to source</span>
                      <span className="r" style={{color:accent}}>{d.procurementGap}</span>
                    </div>
                    <div className="tip-row">
                      <span className="l">Driver events required</span>
                      <span className="r" style={{color:accent}}>{d.procurementGap}</span>
                    </div>
                    <div className="tip-note">
                      Procurement agents must source the load <em>and</em> reposition a truck from an adjacent region. Lower margin due to deadhead. Each load here represents one procurement action plus one driver-repositioning event.
                    </div>
                  </div>
                </div>
              )}

              {/* Empty repositioning — driver events with no load attached. Shown
                  outside the "Load supply" total since they don't contribute to
                  outbound loads, but they're part of the driver-event flow and
                  worth surfacing here so the user sees every movement. Each
                  origin region gets its own row so the user can trace where
                  the empty trucks are arriving from. */}
              {cell.empties > 0 && (
                <>
                  <div style={{fontSize:10, color:"var(--text-mute)", textTransform:"uppercase", letterSpacing:"0.04em", marginTop:10, marginBottom:-2, paddingLeft:2}}>
                    Driver events (no load) · {cell.empties} empt{cell.empties!==1?"ies":"y"} inbound
                  </div>
                  {emptyRepositionOrigins(region, day, cell.empties, flow).map((o, i) => (
                    <div key={"empty-" + i} className="flow-node" style={{borderLeft:"3px dashed var(--text-mute)", opacity:0.85}}>
                      <span className="nn" style={{color:"var(--text-dim)"}}>
                        ← {o.region}
                        <span style={{display:"block",fontSize:10,color:"var(--text-mute)",fontWeight:400,marginTop:1}}>
                          Empty truck{o.amt!==1?"s":""} repositioning in
                        </span>
                      </span>
                      <span className="qty" style={{color:"var(--text-mute)"}}>{o.amt}</span>
                      {(() => {
                        const st = driverEventStatusSplit(region, day, "in:" + o.region, o.amt);
                        return (
                          <div className="flow-tip">
                            <div className="tip-head">
                              <strong>Empty repositioning · inbound</strong>
                              <span className="sub">Driver event</span>
                            </div>
                            <div className="tip-row">
                              <span className="l">Origin region</span>
                              <span className="r">{o.region}</span>
                            </div>
                            <div className="tip-row">
                              <span className="l">Trucks arriving</span>
                              <span className="r">{o.amt}</span>
                            </div>
                            <div style={{marginTop:6, paddingTop:6, borderTop:"1px dashed var(--border)", fontSize:10, color:"var(--text-mute)", textTransform:"uppercase", letterSpacing:"0.04em", fontWeight:500, marginBottom:4}}>
                              Driver-event status
                            </div>
                            <div className="tip-row">
                              <span className="l" style={{display:"flex",alignItems:"center",gap:6}}>
                                <span style={{width:8,height:8,borderRadius:"50%",background:"var(--success)"}}/>
                                Completed
                              </span>
                              <span className="r" style={{color:"var(--success)"}}>{st.completed}</span>
                            </div>
                            <div className="tip-row">
                              <span className="l" style={{display:"flex",alignItems:"center",gap:6}}>
                                <span style={{width:8,height:8,borderRadius:"50%",background:"var(--primary)"}}/>
                                In progress · en route
                              </span>
                              <span className="r" style={{color:"var(--primary)"}}>{st.inProgress}</span>
                            </div>
                            <div className="tip-row">
                              <span className="l" style={{display:"flex",alignItems:"center",gap:6}}>
                                <span style={{width:8,height:8,borderRadius:"50%",background:"var(--text-faint)"}}/>
                                Future · scheduled
                              </span>
                              <span className="r" style={{color:"var(--text-mute)"}}>{st.future}</span>
                            </div>
                            <div className="tip-note">
                              Trucks leaving {o.region} empty to reposition into {region.name}. They land in driver-balance here but don't dispatch an outbound load on {day.label} — they're staged for next-day demand or to help cover a forecasted shortfall.
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  ))}
                </>
              )}
            </div>

            {/* Center: outbound target ring */}
            <div className="flow-center">
              <svg style={{position:"absolute", inset:0, width:"100%", height:"100%"}} preserveAspectRatio="none">
                <line x1="0" y1="50%" x2="50%" y2="50%" stroke="var(--primary)" strokeWidth="2" opacity="0.5"/>
                <line x1="50%" y1="50%" x2="100%" y2="50%" stroke={statusColor} strokeWidth="2" opacity="0.5"/>
                <polygon points="95,48 100,52 95,56" fill={statusColor} opacity="0.7"/>
              </svg>
              <div className="ring" style={{borderColor: statusColor}}>
                <div>
                  <div className="big" style={{color:statusColor}}>{cell.target}</div>
                  <div className="lbl">Outbound target</div>
                </div>
              </div>
            </div>

            {/* Right: outbound breakdown — mirrors LEFT so every flow in has a
                matching flow out. Total == cell.target. */}
            <div className="flow-side">
              <div className="flow-group-title">
                <span>
                  Outbound dispatch
                  {d.committed > 0 && customerBookingTotals.booked > 0 && customerBookingTotals.forecasted > 0 && (
                    <span style={{display:"block",fontSize:10,color:"var(--text-mute)",fontWeight:400,marginTop:1,letterSpacing:0,textTransform:"none"}}>
                      <span style={{color:"var(--success)"}}>{customerBookingTotals.booked} booked</span>
                      {" · "}
                      <span style={{color:"var(--primary)"}}>{customerBookingTotals.forecasted} expected committed</span>
                    </span>
                  )}
                </span>
                <span className="amt">{cell.target}</span>
              </div>
              {/* Customer commitments — itemized per destination, mirroring
                  the LEFT-side breakdown. Each row shows the booked vs.
                  forecasted split. */}
              {d.committed > 0 && customerSplits.length > 0 && customerSplits.map((c, i) =>
                renderCustomerRow(c, "out-cust-", i)
              )}
              {(() => {
                if (d.committed > 0 && customerSplits.length === 0) {
                  const s = bookingSplit(region, day, "all", d.committed);
                  return renderCustomerRow(
                    { name: "From customer commitments", amt: d.committed, booked: s.booked, forecasted: s.forecasted },
                    "out-cust-all-", 0
                  );
                }
                if (otherAmt > 0) {
                  return renderCustomerRow(
                    { name: "Customer commitments · other lanes", amt: otherAmt, booked: otherSplit.booked, forecasted: otherSplit.forecasted },
                    "out-cust-other-", 0
                  );
                }
                return null;
              })()}
              {d.coverable > 0 && (
                <div className="flow-node flow-tip-right" style={{borderLeft:"3px solid var(--warning)"}}>
                  <span className="nn">Procured · driver ready</span>
                  <span className="qty" style={{color:"var(--warning)"}}>{d.coverable}</span>
                  <div className="flow-tip">
                    <div className="tip-head">
                      <strong>Procured · driver ready</strong>
                      <span className="sub">Outbound dispatch</span>
                    </div>
                    <div className="tip-row">
                      <span className="l">Loads dispatched</span>
                      <span className="r" style={{color:"var(--warning)"}}>{d.coverable}</span>
                    </div>
                    <div className="tip-row">
                      <span className="l">Driver source</span>
                      <span className="r">Driver balance</span>
                    </div>
                    <div className="tip-note">
                      Mirror of "To procure — truck ready" on the supply side. Drivers already in {region.name} haul market-sourced loads out to their destinations. Highest-margin outbound dispatch category.
                    </div>
                  </div>
                </div>
              )}
              {d.procurementGap > 0 && (
                <div className="flow-node flow-tip-right" style={{borderLeft:"3px solid "+accent, background:"var(--danger-soft)"}}>
                  <span className="nn" style={{color:accent}}>Procured · driver event</span>
                  <span className="qty" style={{color:accent}}>{d.procurementGap}</span>
                  <div className="flow-tip">
                    <div className="tip-head">
                      <strong style={{color:accent}}>Procured · driver event</strong>
                      <span className="sub">Outbound dispatch</span>
                    </div>
                    <div className="tip-row">
                      <span className="l">Loads dispatched</span>
                      <span className="r" style={{color:accent}}>{d.procurementGap}</span>
                    </div>
                    <div className="tip-row">
                      <span className="l">Driver events required</span>
                      <span className="r" style={{color:accent}}>{d.procurementGap}</span>
                    </div>
                    <div className="tip-note">
                      Mirror of "To procure — driver event needed" on the supply side. Each of these {d.procurementGap} load{d.procurementGap!==1?"s":""} pairs a procurement action with a truck reposition from an adjacent region. Lower margin due to deadhead.
                    </div>
                  </div>
                </div>
              )}
              {cell.target === 0 && (
                <div style={{fontSize:12, color:"var(--text-faint)", padding:"8px 12px"}}>—</div>
              )}

              {/* Mirror the LEFT-side empty repositioning entry so driver
                  events balance across the diagram. Each destination region
                  gets its own row so the user can trace where the empty
                  trucks are leaving to. */}
              {cell.empties > 0 && (
                <>
                  <div style={{fontSize:10, color:"var(--text-mute)", textTransform:"uppercase", letterSpacing:"0.04em", marginTop:10, marginBottom:-2, paddingLeft:2}}>
                    Driver events (no load) · {cell.empties} empt{cell.empties!==1?"ies":"y"} outbound
                  </div>
                  {emptyRepositionDestinations(region, day, cell.empties, flow).map((o, i) => (
                    <div key={"empty-out-" + i} className="flow-node flow-tip-right" style={{borderLeft:"3px dashed var(--text-mute)", opacity:0.85}}>
                      <span className="nn" style={{color:"var(--text-dim)"}}>
                        → {o.region}
                        <span style={{display:"block",fontSize:10,color:"var(--text-mute)",fontWeight:400,marginTop:1}}>
                          Empty truck{o.amt!==1?"s":""} repositioning out
                        </span>
                      </span>
                      <span className="qty" style={{color:"var(--text-mute)"}}>{o.amt}</span>
                      {(() => {
                        const st = driverEventStatusSplit(region, day, "out:" + o.region, o.amt);
                        return (
                          <div className="flow-tip">
                            <div className="tip-head">
                              <strong>Empty repositioning · outbound</strong>
                              <span className="sub">Driver event</span>
                            </div>
                            <div className="tip-row">
                              <span className="l">Destination region</span>
                              <span className="r">{o.region}</span>
                            </div>
                            <div className="tip-row">
                              <span className="l">Trucks leaving</span>
                              <span className="r">{o.amt}</span>
                            </div>
                            <div style={{marginTop:6, paddingTop:6, borderTop:"1px dashed var(--border)", fontSize:10, color:"var(--text-mute)", textTransform:"uppercase", letterSpacing:"0.04em", fontWeight:500, marginBottom:4}}>
                              Driver-event status
                            </div>
                            <div className="tip-row">
                              <span className="l" style={{display:"flex",alignItems:"center",gap:6}}>
                                <span style={{width:8,height:8,borderRadius:"50%",background:"var(--success)"}}/>
                                Completed
                              </span>
                              <span className="r" style={{color:"var(--success)"}}>{st.completed}</span>
                            </div>
                            <div className="tip-row">
                              <span className="l" style={{display:"flex",alignItems:"center",gap:6}}>
                                <span style={{width:8,height:8,borderRadius:"50%",background:"var(--primary)"}}/>
                                In progress · en route
                              </span>
                              <span className="r" style={{color:"var(--primary)"}}>{st.inProgress}</span>
                            </div>
                            <div className="tip-row">
                              <span className="l" style={{display:"flex",alignItems:"center",gap:6}}>
                                <span style={{width:8,height:8,borderRadius:"50%",background:"var(--text-faint)"}}/>
                                Future · scheduled
                              </span>
                              <span className="r" style={{color:"var(--text-mute)"}}>{st.future}</span>
                            </div>
                            <div className="tip-note">
                              Trucks leaving {region.name} empty to reposition into {o.region}. Released by a local driver surplus or by planned rebalancing to a forecasted-deficit region on {day.label} or after.
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>

          {/* Balance check — makes the sankey invariant explicit. */}
          <div style={{marginTop:12, padding:"8px 12px", background:"var(--bg-subtle)", borderRadius:6, fontSize:11, color:"var(--text-mute)", display:"flex", justifyContent:"space-between", flexWrap:"wrap", gap:8}}>
            <span>Supply = {d.committed} + {d.coverable} + {d.procurementGap} = <strong style={{color:"var(--text-dim)"}}>{cell.target}</strong></span>
            <span>Outbound dispatch = <strong style={{color:"var(--text-dim)"}}>{cell.target}</strong></span>
            {cell.empties > 0 && <span>+ {cell.empties} empty driver reposition{cell.empties!==1?"s":""}</span>}
            {status.kind === "surplus" && <span style={{color:"var(--success)"}}>+{-status.diff} spare driver{-status.diff!==1?"s":""} (see Drivers)</span>}
          </div>
        </div>

        {/* ——— Panel 2: DRIVERS — two-column compact math ———
            Left column derives the outbound-load answer (target → short →
            procure); right column derives the driver balance. Both use the
            same tt-formula grid so the operators line up. The stacked bar
            below is a third read on the same target, sliced by sourcing
            type. Designed to fit the whole story in ~300px of height. */}
        <div className="drawer-section">
          <div className="drawer-section-title">
            <span>Drivers · {day.full}</span>
            <span className="sub">Planned by network model</span>
          </div>

          {(() => {
            const h = procurementHero(cell);
            const hasTarget = cell.target > 0;
            const procureColor = h.toProcure > 0 ? "var(--warning)" : "var(--success)";
            const shortColor = h.shortCount > 0 ? "var(--danger)" : "var(--success)";

            return (
              <>
                {/* ——— 1. Full-width load demand derivation — answers
                    "how many loads do we need to actively procure". */}
                {hasTarget && (
                  <div style={{marginBottom:18, padding:"12px 14px", background:"var(--bg-soft)", borderRadius:8, border:"1px solid var(--border)"}}>
                    <div className="tt-formula">
                      <div className="row">
                        <span className="op"></span>
                        <span className="lbl">
                          Outbound loads needed
                          <span style={{color:"var(--text-mute)",fontSize:11}}> · target for this region-day</span>
                        </span>
                        <span className="val">{cell.target}</span>
                      </div>
                      <div className="row">
                        <span className="op">−</span>
                        <span className="lbl">
                          Driver capacity
                          <span style={{color:"var(--text-mute)",fontSize:11}}> · see breakdown below</span>
                        </span>
                        <span className="val">{cell.balance}</span>
                      </div>
                      <hr/>
                      <div className="row">
                        <span className="op" style={{color:shortColor}}>=</span>
                        <span className="lbl" style={{color:shortColor, fontWeight:500}}>
                          Loads short
                          <span style={{color:"var(--text-mute)",fontSize:11, fontWeight:400}}> · {h.shortCount>0?"target exceeds driver capacity":"driver capacity meets target"}</span>
                        </span>
                        <span className="val" style={{color:shortColor}}>{h.shortCount}</span>
                      </div>
                      {h.shortCount > 0 && (
                        <div className="row">
                          <span className="op">−</span>
                          <span className="lbl">
                            Covered by customer commitments
                            <span style={{color:"var(--text-mute)",fontSize:11}}> · arrive with driver · no action</span>
                          </span>
                          <span className="val" style={{color:"var(--primary)"}}>{h.committedShort}</span>
                        </div>
                      )}
                      {h.shortCount > 0 && <hr/>}
                      {h.shortCount > 0 && (
                        <div className="row total" style={{background: h.toProcure>0?"var(--warning-soft)":"var(--success-soft)", borderRadius:6, padding:"8px 10px", margin:"2px -10px -2px"}}>
                          <span className="op" style={{color:procureColor, fontWeight:600}}>=</span>
                          <span className="lbl" style={{color:procureColor, fontWeight:600}}>
                            Loads to actively procure
                            <span style={{color:"var(--text-mute)",fontSize:11, fontWeight:400, display:"block", marginTop:1}}>
                              {h.toProcure > 0
                                ? "Source load from market · reposition capacity"
                                : "Customer commitments absorb the full shortfall — no action needed"}
                            </span>
                          </span>
                          <span className="val" style={{color:procureColor, fontSize:20, fontWeight:600}}>{h.toProcure}</span>
                        </div>
                      )}
                      {h.shortCount === 0 && status.kind === "surplus" && (
                        <div className="row total" style={{background:"var(--primary-soft)", borderRadius:6, padding:"8px 10px", margin:"2px -10px -2px"}}>
                          <span className="op" style={{color:"var(--primary)", fontWeight:600}}>+</span>
                          <span className="lbl" style={{color:"var(--primary)", fontWeight:600}}>
                            Spare capacity
                            <span style={{color:"var(--text-mute)",fontSize:11, fontWeight:400, display:"block", marginTop:1}}>
                              Available to absorb extra loads or reposition
                            </span>
                          </span>
                          <span className="val" style={{color:"var(--primary)", fontSize:20, fontWeight:600}}>+{cell.balance - cell.target}</span>
                        </div>
                      )}
                      {h.shortCount === 0 && status.kind !== "surplus" && (
                        <div className="row total" style={{background:"var(--success-soft)", borderRadius:6, padding:"8px 10px", margin:"2px -10px -2px"}}>
                          <span className="op" style={{color:"var(--success)", fontWeight:600}}>✓</span>
                          <span className="lbl" style={{color:"var(--success)", fontWeight:600}}>
                            On plan
                            <span style={{color:"var(--text-mute)",fontSize:11, fontWeight:400, display:"block", marginTop:1}}>
                              Driver capacity meets outbound target exactly
                            </span>
                          </span>
                          <span className="val" style={{color:"var(--success)", fontSize:13}}>—</span>
                        </div>
                      )}

                      {/* 12-hour window split — explainability detail.
                          The solver actually operates at AM/PM resolution
                          (see `network_aggregations.start_time/end_time`);
                          the grid collapses to daily cells, so this row
                          exposes the AM vs PM distribution of the key
                          metrics without breaking the daily view. */}
                      {hasTarget && (() => {
                        const tSplit  = amPmSplit(region, day, "target", cell.target, "load");
                        const bSplit  = amPmSplit(region, day, "balance", cell.balance, "driver-event");
                        const sSplit  = amPmSplit(region, day, "short", h.shortCount, "load");
                        const pSplit  = amPmSplit(region, day, "procure", h.toProcure, "load");
                        const Row = ({label, split, color}) => (
                          <div style={{display:"grid", gridTemplateColumns:"1fr auto auto", gap:10, alignItems:"baseline", fontSize:11, padding:"2px 0"}}>
                            <span style={{color:"var(--text-mute)"}}>{label}</span>
                            <span style={{color:"var(--text-dim)"}} title="00:00–12:00 window">AM <strong style={{color:color||"var(--text)"}}>{split.am}</strong></span>
                            <span style={{color:"var(--text-dim)"}} title="12:00–24:00 window">PM <strong style={{color:color||"var(--text)"}}>{split.pm}</strong></span>
                          </div>
                        );
                        return (
                          <div style={{marginTop:8, paddingTop:8, borderTop:"1px dashed var(--border)"}}>
                            <div style={{fontSize:10, color:"var(--text-mute)", textTransform:"uppercase", letterSpacing:"0.04em", fontWeight:500, marginBottom:4}}>
                              12-hour window split · explainability
                            </div>
                            <Row label="Outbound loads needed" split={tSplit}/>
                            <Row label="Driver capacity" split={bSplit}/>
                            {h.shortCount > 0 && <Row label="Loads short" split={sSplit} color="var(--danger)"/>}
                            {h.toProcure > 0 && <Row label="Loads to actively procure" split={pSplit} color="var(--warning)"/>}
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                )}

                {/* ——— 2. Two-column supporting detail:
                    Left — Outbound load sourcing (bar + tooltip-style legend).
                    Right — Driver capacity derivation. */}
                <div style={{display:"grid", gridTemplateColumns: hasTarget ? "1.15fr 1fr" : "1fr", gap:24, alignItems:"start"}}>
                  {hasTarget && (
                    <div>
                      <LoadSourcingBlock cell={cell} accent={accent} status={status}/>
                    </div>
                  )}

                  <div>
                    <div style={{fontSize:11, color:"var(--text-mute)", textTransform:"uppercase", letterSpacing:"0.04em", marginBottom:12}}>
                      Driver capacity
                    </div>
                    <div className="tt-formula">
                      <div className="row">
                        <span className="op"></span>
                        <span className="lbl">
                          Starting capacity
                          <span style={{color:"var(--text-mute)",fontSize:11}}> · trucks on duty</span>
                        </span>
                        <span className="val">{cell.startCapacity}</span>
                      </div>
                      <div className={"row" + (cell.driverInflow===0 ? " muted" : "")}>
                        <span className="op" style={{color: cell.driverInflow>0?"var(--success)":undefined}}>+</span>
                        <span className="lbl">
                          Driver inflow
                          <span style={{color:"var(--text-mute)",fontSize:11}}>
                            {" · "}{flow.inLanes.length > 0 ? `from ${flow.inLanes.map(l=>l.region).slice(0,2).join(", ")}${flow.inLanes.length>2?` +${flow.inLanes.length-2}`:""}` : "none planned"}
                          </span>
                          {(() => {
                            if (cell.driverInflow === 0) return null;
                            const st = driverEventStatusSplit(region, day, "inflow", cell.driverInflow);
                            return (
                              <span style={{display:"block",fontSize:10,color:"var(--text-mute)",fontWeight:400,marginTop:1}}>
                                {st.completed > 0 && <span><span style={{color:"var(--success)"}}>{st.completed} arrived</span>{(st.inProgress+st.future)>0 && " · "}</span>}
                                {st.inProgress > 0 && <span><span style={{color:"var(--primary)"}}>{st.inProgress} en route</span>{st.future>0 && " · "}</span>}
                                {st.future > 0 && <span style={{color:"var(--text-mute)"}}>{st.future} scheduled</span>}
                              </span>
                            );
                          })()}
                        </span>
                        <span className="val" style={{color: cell.driverInflow>0?"var(--success)":undefined}}>{cell.driverInflow}</span>
                      </div>
                      <div className={"row" + (cell.driverOutflow===0 ? " muted" : "")}>
                        <span className="op" style={{color: cell.driverOutflow>0?"var(--purple)":undefined}}>−</span>
                        <span className="lbl">
                          Driver outflow
                          <span style={{color:"var(--text-mute)",fontSize:11}}>
                            {" · "}{flow.outLanes.length > 0 ? `to ${flow.outLanes.map(l=>l.region).slice(0,2).join(", ")}${flow.outLanes.length>2?` +${flow.outLanes.length-2}`:""}` : "none planned"}
                          </span>
                          {(() => {
                            if (cell.driverOutflow === 0) return null;
                            const st = driverEventStatusSplit(region, day, "outflow", cell.driverOutflow);
                            return (
                              <span style={{display:"block",fontSize:10,color:"var(--text-mute)",fontWeight:400,marginTop:1}}>
                                {st.completed > 0 && <span><span style={{color:"var(--success)"}}>{st.completed} departed</span>{(st.inProgress+st.future)>0 && " · "}</span>}
                                {st.inProgress > 0 && <span><span style={{color:"var(--primary)"}}>{st.inProgress} en route</span>{st.future>0 && " · "}</span>}
                                {st.future > 0 && <span style={{color:"var(--text-mute)"}}>{st.future} scheduled</span>}
                              </span>
                            );
                          })()}
                        </span>
                        <span className="val" style={{color: cell.driverOutflow>0?"var(--purple)":undefined}}>{cell.driverOutflow}</span>
                      </div>
                      <div className={"row" + (cell.empties===0 ? " muted" : "")}>
                        <span className="op">−</span>
                        <span className="lbl">
                          Repositioning empties
                          {cell.empties>0 && <span style={{color:"var(--text-mute)",fontSize:11}}> · trucks leaving empty</span>}
                          {(() => {
                            if (cell.empties === 0) return null;
                            const st = driverEventStatusSplit(region, day, "empties", cell.empties);
                            return (
                              <span style={{display:"block",fontSize:10,color:"var(--text-mute)",fontWeight:400,marginTop:1}}>
                                {st.completed > 0 && <span><span style={{color:"var(--success)"}}>{st.completed} done</span>{(st.inProgress+st.future)>0 && " · "}</span>}
                                {st.inProgress > 0 && <span><span style={{color:"var(--primary)"}}>{st.inProgress} en route</span>{st.future>0 && " · "}</span>}
                                {st.future > 0 && <span style={{color:"var(--text-mute)"}}>{st.future} scheduled</span>}
                              </span>
                            );
                          })()}
                        </span>
                        <span className="val">{cell.empties}</span>
                      </div>
                      {cell.held > 0 && (
                        <div className="row">
                          <span className="op">−</span>
                          <span className="lbl">Held / parked</span>
                          <span className="val">{cell.held}</span>
                        </div>
                      )}
                      {cell.maintenance > 0 && (
                        <div className="row">
                          <span className="op">−</span>
                          <span className="lbl">Maintenance</span>
                          <span className="val">{cell.maintenance}</span>
                        </div>
                      )}
                      <hr/>
                      <div className="row total">
                        <span className="op" style={{color:statusColor, fontWeight:600}}>=</span>
                        <span className="lbl" style={{color:"var(--text)", fontWeight:500}}>
                          Driver balance
                          <span style={{color:"var(--text-mute)",fontSize:11, fontWeight:400}}> · capacity available for loads</span>
                        </span>
                        <span className="val" style={{color:statusColor, fontSize:15, fontWeight:600}}>{cell.balance}</span>
                      </div>
                    </div>
                  </div>
                </div>
              </>
            );
          })()}
        </div>

        {/* ——— Panel 3: ACTION ——— */}
        <div className="drawer-section">
          <div className="drawer-section-title">
            <span>Recommendation</span>
            <span className="sub" style={{color: statusColor, textTransform:"uppercase", fontWeight:500, letterSpacing:"0.04em"}}>{status.kind}</span>
          </div>

          {/* Headline numbers */}
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:14}}>
            <div style={{padding:"10px 12px",background:"var(--primary-soft)",borderRadius:6,border:"1px solid rgba(45,107,255,0.15)"}}>
              <div style={{fontSize:11,color:"var(--primary)",fontWeight:500,textTransform:"uppercase",letterSpacing:"0.04em"}}>Locked in</div>
              <div style={{fontSize:22,fontWeight:500,color:"var(--primary)",marginTop:2,fontVariantNumeric:"tabular-nums"}}>{d.committed}</div>
              <div style={{fontSize:11,color:"var(--text-mute)"}}>customer-committed</div>
            </div>
            <div style={{padding:"10px 12px",background:d.needToProcure>0?"var(--warning-soft)":"var(--success-soft)",borderRadius:6,border:"1px solid "+(d.needToProcure>0?"rgba(228,120,12,0.2)":"rgba(55,162,103,0.2)")}}>
              <div style={{fontSize:11,color:d.needToProcure>0?"var(--warning)":"var(--success)",fontWeight:500,textTransform:"uppercase",letterSpacing:"0.04em"}}>To procure</div>
              <div style={{fontSize:22,fontWeight:500,color:d.needToProcure>0?"var(--warning)":"var(--success)",marginTop:2,fontVariantNumeric:"tabular-nums"}}>{d.needToProcure}</div>
              <div style={{fontSize:11,color:"var(--text-mute)"}}>loads to source</div>
            </div>
          </div>

          {status.kind === "deficit" && d.needToProcure === 0 && (
            <div className="recommendation balanced-ok">
              <div className="head" style={{color:"var(--success)"}}>
                <Icon.check/> Short {status.diff} — covered by customer commitments
              </div>
              <div className="body">
                Target <strong>{cell.target}</strong> outbound loads.{" "}
                Driver balance of <strong>{cell.balance}</strong> is <strong>{status.diff}</strong> short of target,
                but all <strong>{cell.target}</strong> loads arrive already-committed from customers — they
                dispatch without needing local driver capacity. No procurement action needed.
              </div>
            </div>
          )}
          {status.kind === "deficit" && d.needToProcure > 0 && (
            <div className="recommendation">
              <div className="head" style={{color:"var(--warning)", display:"flex", alignItems:"center", justifyContent:"space-between", gap:8, flexWrap:"wrap"}}>
                <span>
                  <Icon.warn/> {d.needToProcure} load{d.needToProcure!==1?"s":""} to procure
                  {d.procurementGap > 0 && <> · {d.procurementGap} need{d.procurementGap===1?"s":""} driver event{d.procurementGap!==1?"s":""}</>}
                </span>
                <ConfidencePill score={recommendationScore(region, day, "procure")}/>
              </div>
              <div className="body">
                Target <strong>{cell.target}</strong> outbound loads.{" "}
                <strong>{d.committed}</strong> arrive already-committed from customers.{" "}
                You need to procure <strong>{d.needToProcure}</strong> more
                {d.coverable > 0 && <> — drivers are ready for <strong>{d.coverable}</strong></>}
                {d.procurementGap > 0 && (
                  <>
                    {d.coverable > 0 ? ", and procurement agents must source " : " — procurement agents must source "}
                    <strong style={{color:accent}}>{d.procurementGap}</strong> load{d.procurementGap!==1?"s":""}{" "}
                    <em>and</em> reposition trucks to carry them
                  </>
                )}
                .
              </div>
              <div className="cta" style={{display:"flex",gap:6}}>
                {launched ? (
                  <button className="btn btn-secondary btn-sm" disabled>
                    <Icon.check/> Agent launched
                  </button>
                ) : (
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={(e) => { e.stopPropagation(); onLaunch && onLaunch(); }}
                  >
                    <Icon.target/> Launch {d.needToProcure} agent{d.needToProcure !== 1 ? "s" : ""}
                  </button>
                )}
              </div>
            </div>
          )}

          {status.kind === "surplus" && (
            <div className="recommendation balanced-ok">
              <div className="head" style={{color:"var(--primary)", display:"flex", alignItems:"center", justifyContent:"space-between", gap:8, flexWrap:"wrap"}}>
                <span>
                  <Icon.info/> Over-positioned by {-status.diff}
                </span>
                <ConfidencePill score={recommendationScore(region, day, "broker")}/>
              </div>
              <div className="body">
                Driver balance (<strong>{cell.balance}</strong>) exceeds what's needed for the{" "}
                <strong>{cell.target}</strong> outbound loads — of which <strong>{d.committed}</strong>{" "}
                are already customer-committed. Consider reallocating <strong>{-status.diff}</strong> truck
                {-status.diff!==1?"s":""} to deficit regions, or procure additional spot loads.
              </div>
              <div className="cta" style={{display:"flex",gap:6}}>
                <button className="btn btn-secondary btn-sm">Reallocate capacity</button>
                <button className="btn btn-ghost btn-sm">Find spot loads</button>
              </div>
            </div>
          )}

          {status.kind === "balanced" && (
            <div className="recommendation ok">
              <div className="head" style={{color:"var(--success)"}}>
                <Icon.check/> On plan
              </div>
              <div className="body">
                Target <strong>{cell.target}</strong> outbound loads.{" "}
                <strong>{d.committed}</strong> arrive from customer commitments,{" "}
                {d.coverable > 0 && <><strong>{d.coverable}</strong> to procure against available drivers. </>}
                Driver balance matches need. No action required.
              </div>
            </div>
          )}

          {/* Per-shipper customer commitment breakdown — makes the "locked in"
              number concrete (which customers, contracts, destinations, pickup
              windows). Rendered below the written explanation so the user
              reads the recommendation first, then drills into the shippers. */}
          {d.committed > 0 && (() => {
            const commitments = customerCommitmentBreakdown(region, day, flow, d.committed);
            return (
              <div style={{marginTop:14, padding:"10px 12px", background:"var(--primary-soft)", borderRadius:6, border:"1px solid rgba(45,107,255,0.12)"}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",marginBottom:8}}>
                  <span style={{fontSize:11,color:"var(--primary)",fontWeight:500,textTransform:"uppercase",letterSpacing:"0.04em"}}>
                    Customer commitments
                  </span>
                  <span style={{fontSize:11,color:"var(--text-mute)"}}>
                    {d.committed} load{d.committed!==1?"s":""} · no action needed
                  </span>
                </div>
                <div
                  className="ccm-customer-list"
                  style={{
                    display:"flex",
                    flexDirection:"column",
                    // 5 rows visible at once — ~58px per row (header line 16px
                    // + meta line 14px + 16px padding + 1px divider). Wrapping
                    // rows can push slightly past this; that's the point.
                    maxHeight: 290,
                    overflowY: commitments.length > 5 ? "auto" : "visible",
                    // Subtle inner shadow at the bottom to hint there's more.
                    maskImage: commitments.length > 5
                      ? "linear-gradient(to bottom, black calc(100% - 18px), transparent 100%)"
                      : undefined,
                    WebkitMaskImage: commitments.length > 5
                      ? "linear-gradient(to bottom, black calc(100% - 18px), transparent 100%)"
                      : undefined,
                    paddingRight: commitments.length > 5 ? 4 : 0,
                  }}
                >
                  {commitments.map((c, i) => (
                    <div
                      key={i}
                      style={{
                        display:"grid",
                        gridTemplateColumns:"1fr auto",
                        gap:8,
                        padding:"8px 0",
                        borderTop: i === 0 ? "none" : "1px solid rgba(45,107,255,0.12)",
                        flex:"none",
                      }}
                    >
                      <div style={{minWidth:0}}>
                        <div style={{display:"flex",alignItems:"baseline",gap:6,flexWrap:"wrap"}}>
                          <span style={{fontSize:13,fontWeight:500,color:"var(--text)"}}>{c.customer}</span>
                          <span style={{
                            fontSize:10,
                            fontWeight:500,
                            textTransform:"uppercase",
                            letterSpacing:"0.04em",
                            padding:"1px 5px",
                            borderRadius:3,
                            background: c.tier === "Strategic" ? "rgba(45,107,255,0.12)" : "rgba(128,128,128,0.12)",
                            color: c.tier === "Strategic" ? "var(--primary)" : "var(--text-mute)",
                          }}>
                            {c.tier}
                          </span>
                          <span style={{fontSize:11,color:"var(--text-mute)"}}>· {c.industry}</span>
                        </div>
                        <div style={{fontSize:11,color:"var(--text-mute)",marginTop:2,display:"flex",gap:6,flexWrap:"wrap"}}>
                          <span>Contract <strong style={{color:"var(--text-dim)",fontVariantNumeric:"tabular-nums"}}>{c.contract}</strong></span>
                          <span>·</span>
                          <span>→ {c.dest}</span>
                          <span>·</span>
                          <span>Pickup {c.appointment}</span>
                          {c.unallocated && (
                            <>
                              <span>·</span>
                              <span style={{color:"var(--text-faint)",fontStyle:"italic"}}>reconciler</span>
                            </>
                          )}
                        </div>
                      </div>
                      <div style={{fontSize:15,fontWeight:500,color:"var(--primary)",fontVariantNumeric:"tabular-nums",alignSelf:"center"}}>
                        {c.amt}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>

      </div>
    </div>
  );
}

export { Tooltip, DetailDrawer, decompose };
