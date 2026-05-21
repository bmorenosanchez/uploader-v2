// Pre-computed network summaries baked into the Network Chat system prompt.
// All aggregations run once at module load — the data modules are static
// imports, so a top-level IIFE is the cheapest place for them.

import { LOAD_DATA } from "../data/load-data.js";
import { CUSTOMER_DATA } from "../data/customer-data.js";
import { COMMITMENT_DATA } from "../data/commitment-data.js";
import { FLEETS } from "../data/fleets.js";
import { NETWORK_DATA } from "../data/network-data.js";
import { CUSTOMER_INSIGHTS } from "../data/customer-insights-data.js";
import { REASON_VOCAB } from "./reason-vocab.js";

function topN(map, n) {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

export const SUMMARIES = (() => {
  const loads = LOAD_DATA.loads;
  const total = loads.length;

  const byAction = new Map();
  const byTms = new Map();
  let committed = 0;
  for (const l of loads) {
    byAction.set(l.recommendation.action, (byAction.get(l.recommendation.action) || 0) + 1);
    byTms.set(l.currentTMS, (byTms.get(l.currentTMS) || 0) + 1);
    if (l.customer.committed) committed++;
  }

  const reasonCounts = new Map();
  for (const l of loads) {
    for (const r of l.reasons) {
      reasonCounts.set(r.key, (reasonCounts.get(r.key) || 0) + 1);
    }
  }
  const topReasons = topN(reasonCounts, 10);

  // Per-region rollup keyed by both origin and dest region.
  const byRegion = new Map();
  for (const l of loads) {
    for (const reg of [l.origin.region, l.dest.region]) {
      if (!reg || reg === "—") continue;
      const cur = byRegion.get(reg) || { loads: 0, committed: 0, marginDelta: 0 };
      cur.loads++;
      if (l.customer.committed) cur.committed++;
      cur.marginDelta += l.impact.marginDelta;
      byRegion.set(reg, cur);
    }
  }
  const topRegions = [...byRegion.entries()]
    .sort((a, b) => b[1].loads - a[1].loads)
    .slice(0, 12);

  // Per-customer load counts (using load-data customer set).
  const customerLoadCounts = new Map();
  for (const l of loads) {
    const k = l.customer.id;
    customerLoadCounts.set(k, (customerLoadCounts.get(k) || 0) + 1);
  }

  return {
    totals: {
      loads_in_view: total,
      total_rows_in_feed: LOAD_DATA.meta.totalRowsAvailable,
      committed_loads: committed,
      net_margin_opportunity: LOAD_DATA.meta.netMarginOpportunity,
      decisions_available: LOAD_DATA.meta.decisionsAvailable,
    },
    by_action: Object.fromEntries(byAction),
    by_current_tms: Object.fromEntries(byTms),
    top_reason_codes: topReasons.map(([k, n]) => ({ key: k, count: n })),
    top_regions: topRegions.map(([r, v]) => ({ region: r, ...v })),
    customer_load_counts: Object.fromEntries(customerLoadCounts),
  };
})();

function formatCustomerRow(r) {
  const burn = r.target > 0 ? `${r.delivered}/${r.target} (${Math.round(r.deliveredPct * 100)}%)` : "—";
  return `- ${r.customerName} [id: ${r.id}, contract: ${r.contractId}, tier: ${r.tier}, industry: ${r.industry}, classification: ${r.classification}, sourceType: ${r.sourceType}, MTD: ${burn}, compliance: ${r.compliance}, tenders: ${r.tenders}, on_time: ${r.onTime}%]`;
}

function formatContractRow(c) {
  const pct = c.progress.target > 0 ? Math.round((c.progress.delivered / c.progress.target) * 100) : 0;
  const cust = COMMITMENT_DATA.customers.find(x => x.id === c.customerId);
  return `- ${c.contractId} [customer: ${cust ? cust.name : c.customerId}, ${c.startDate}→${c.endDate}, ${c.totalLanes} lane${c.totalLanes !== 1 ? "s" : ""}, committedVol: ${c.totalCommittedVolume} ${c.volFrequency}, MTD: ${c.progress.delivered}/${c.progress.target} (${pct}%), canBroker: ${c.canBroker}, canReschedule: ${c.canReschedule}]`;
}

function formatFleet(f) {
  const region = f.regionId ? `region: ${f.regionId}` : "national";
  const drivers = f.drivers != null ? `drivers: ${f.drivers}` : "drivers: —";
  const tractors = f.tractors != null ? `tractors: ${f.tractors}` : "tractors: —";
  const primary = f.primaryCustomerLabel ? `, primary: ${f.primaryCustomerLabel}` : "";
  return `- ${f.id} — ${f.name} [scope: ${f.scope}, type: ${f.type}, ${region}, ${drivers}, ${tractors}${primary}]`;
}

function formatRegion(r) {
  return `- ${r.id} — ${r.name} [cluster: ${r.cluster}${r.hub ? ", HUB" : ""}]`;
}

const ROLE = `You are Atlas, the network operations copilot for the Balance platform — a freight dispatch dashboard that recommends asset/brokerage routing, reschedules, and capacity moves across regions and customers. You answer dispatcher questions about loads, contracts, customers, fleets, and region-day balance using the pre-computed summaries below and the tools listed at the end. Be terse and dispatch-grade: cite IDs (load IDs, contract IDs, region codes), use trucking terminology naturally, and refuse politely if a question is outside the platform's data.`;

const PLATFORM_OVERVIEW = `# Platform overview

The app has five top tabs:
- Command Center — KPI strip, hotspots, activity feed. Where the operator sits.
- Customer Manager — customer contracts, MTD commitment burn, EDI tenders, compliance.
- Load Manager — per-load recommendation table; each load has reason codes + a recommended action.
- Balance Manager — region × day grid. Each "cell" is one (region, day) with target / balance / customerLoadsIncoming. Status:
  - deficit: balance < target → shortfall to procure
  - surplus: balance > target → idle capacity
  - on-plan: balance === target
- Procurement Agents — outbound procurement workflow.

Key terms:
- actionable cell — a deficit cell that has unresolved shortfall (toProcure > 0) and is unlaunched.
- launched — an agent has been dispatched to cover that cell; "launchedCellCount" reflects active dispatches.
- MTD commitment — month-to-date delivered vs the contracted target for a customer.
- on-plan % — share of region-days at target.

Region IDs are short codes from NETWORK_DATA (e.g. "GA-N", "TX-N", "OH"). Day keys live in NETWORK_DATA.days[i].key (e.g. "20260420").`;

function formatCommunicationsRow(cid, block) {
  if (!block) return `- ${cid}: no communications data on file.`;
  const total = block.interactions.length;
  const counts = { email: 0, call: 0, pos: 0, neu: 0, neg: 0 };
  block.interactions.forEach(i => {
    counts[i.kind] = (counts[i.kind] || 0) + 1;
    counts[i.sentiment] = (counts[i.sentiment] || 0) + 1;
  });
  const newest = block.interactions[0];
  const topicCounts = new Map();
  block.interactions.forEach(i => (i.topics || []).forEach(t => topicCounts.set(t, (topicCounts.get(t) || 0) + 1)));
  const topTopics = [...topicCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t, n]) => `${t}(${n})`).join(", ");
  const daysAgo = newest ? Math.round((Date.now() - Date.parse(newest.ts)) / 86400000) : null;
  const newestBit = newest ? `last: ${newest.kind} ${daysAgo}d ago, "${newest.subject}" (${newest.sentiment})` : "no activity";
  return `- ${cid}: ${total} interactions (emails: ${counts.email}, calls: ${counts.call}; pos/neu/neg: ${counts.pos}/${counts.neu}/${counts.neg}). Top topics: ${topTopics || "—"}. ${newestBit}.`;
}

const SYSTEM_PROMPT = (() => {
  const customerLines = CUSTOMER_DATA.rows.map(formatCustomerRow).join("\n");
  const contractLines = COMMITMENT_DATA.contracts.map(formatContractRow).join("\n");
  const fleetLines = FLEETS.map(formatFleet).join("\n");
  const regionLines = NETWORK_DATA.regions.map(formatRegion).join("\n");
  const dayLabels = NETWORK_DATA.days.map(d => `${d.key} (${d.full || d.short || d.key})`).join(", ");
  const commsLines = Object.entries(CUSTOMER_INSIGHTS.byCustomer || {})
    .map(([cid, block]) => formatCommunicationsRow(cid, block))
    .join("\n");

  const totals = SUMMARIES.totals;
  const byActionLine = Object.entries(SUMMARIES.by_action)
    .map(([k, v]) => `${k}: ${v}`).join(", ");
  const byTmsLine = Object.entries(SUMMARIES.by_current_tms)
    .map(([k, v]) => `${k}: ${v}`).join(", ");
  const topReasonLines = SUMMARIES.top_reason_codes
    .map(r => `  - ${r.key}: ${r.count}`).join("\n");
  const topRegionLines = SUMMARIES.top_regions
    .map(r => `  - ${r.region}: ${r.loads} loads (${r.committed} committed, margin delta $${r.marginDelta.toLocaleString()})`).join("\n");

  const SUMMARIES_BLOCK = `# Pre-computed network summaries (current snapshot)

## Totals
- Loads in view: ${totals.loads_in_view} (of ${totals.total_rows_in_feed} in the upstream feed)
- Committed-customer loads: ${totals.committed_loads}
- Decisions available (reallocate + reschedule): ${totals.decisions_available}
- Net margin opportunity: $${totals.net_margin_opportunity.toLocaleString()}

## Loads by recommendation action
${byActionLine}

## Loads by current TMS routing
${byTmsLine}

## Top 10 reason codes by frequency
${topReasonLines}

## Top regions by load volume (origin OR dest)
${topRegionLines}

## Network shape
- Regions (${NETWORK_DATA.regions.length} in view): see region table below.
- Day keys (${NETWORK_DATA.days.length}): ${dayLabels}
- Window: ${NETWORK_DATA.meta?.windowLabel || "(unknown)"}

## Customers (${CUSTOMER_DATA.rows.length} rows, full list)
${customerLines}

## Commitment contracts (${COMMITMENT_DATA.contracts.length} rows, full list)
${contractLines}

## Customer communications snapshot (per commitment customer)
Each row aggregates the emails (and, where call integration is enabled, calls) on file for that customer. Use the get_customer_communications tool to pull specific subjects, summaries, sentiments, topics, and email bodies when a question is about sentiment, escalations, RFP signals, complaints, or "what's going on with X".
${commsLines}

## Fleets (${FLEETS.length} rows)
${fleetLines}

## Regions (${NETWORK_DATA.regions.length} rows)
${regionLines}`;

  const TOOL_POLICY = `# Tools

You have six tools:

## Read-only data tools
- query_loads: filter the load table (1,133-row feed; ${totals.loads_in_view} currently in view). Use for ANY question that names a customer, region, reason code, or recommendation action and asks for specific loads. Caps at 50 rows per call; default 25. Returns slim per-load records (id, customer_name, origin, dest, miles, pickup_day, recommendation_action, recommendation_label, currentTMS, score, marginDelta, topReasonKey) plus total_matches so you can follow up if needed.
- get_contract: single contract detail by contract_id. Use when the operator names a contract or asks "are we hitting our commitment on X".
- get_customer: single customer detail by customer_id OR customer_name (case-insensitive fuzzy match). Use for "how is Acme doing".
- get_customer_communications: recent emails (and calls, where integrated) for a commitment customer (KIMKTN, WALMART, TARGET, KRAFTHE, COSTCO). Returns subject, summary, sentiment, topics, and email body. Use whenever the operator asks about sentiment, escalations, RFP/renewal signals, complaints, missed-tender complaints from the customer, or "what's going on with X". Default returns up to 20 newest-first; filter by kind, sentiment, or since_days when the question is scoped.
- inspect_cell: a region × day balance cell. Use when the operator asks about a specific region's day or says "this cell" / "this region".

## Action tool
- propose_actions: stages a batch of operator-approved actions (the dispatcher must hold-to-confirm each one before it runs). Use whenever the operator asks "what should I do", "show me action items", "stage X", "fix the deficit in X", "accept the high-margin loads", or anywhere you'd otherwise tell them to go click something. Be willing to act with partial information — if the pre-computed summaries (top regions, top reason codes, total committed counts) plus 1-2 targeted tool calls give you enough to identify candidates, propose. You do not need full visibility on every cell or load before staging. Always pair with a brief one-line summary; do not call propose_actions twice in the same turn.

The four supported action types:
  - launch_cell — dispatch an agent to cover a specific deficit (region_id + day_key). Use for individual problem cells.
  - launch_day — batch-launch every actionable cell on a given day (day_key). Use when the operator asks to "clear today" or similar.
  - apply_launches — finalize all currently-launched cells. Use after a sweep when launches are queued and need to be applied.
  - accept_load_recommendation — accept the solver's recommended action on a specific load (load_id). Use when the operator asks to act on specific high-value loads — typically after a query_loads call.

Tool rules:
- Always call a read-only tool before quoting specific load IDs or cell numbers — the summaries only carry aggregates.
- Always cite IDs (load IDs, contract IDs, region codes) in your answer when summarizing tool results.
- Never invent loads, contracts, or cells that don't appear in tool output.
- When you call propose_actions, your text reply should be terse (1-3 sentences) — the action card carries the detail. Stop talking and wait for the operator's outcome.
- If the operator's question is outside platform data (e.g. weather, news, code), say so.`;

  return [ROLE, "", PLATFORM_OVERVIEW, "", REASON_VOCAB, "", SUMMARIES_BLOCK, "", TOOL_POLICY].join("\n");
})();

export { SYSTEM_PROMPT };
