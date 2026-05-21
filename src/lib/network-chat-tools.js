// Tool implementations for the Network Chat. Each tool is a pure function over
// the in-memory data modules; the Anthropic client passes structured inputs in
// and we hand back JSON-safe values.

import { LOAD_DATA } from "../data/load-data.js";
import { CUSTOMER_DATA } from "../data/customer-data.js";
import { COMMITMENT_DATA } from "../data/commitment-data.js";
import { NETWORK_DATA } from "../data/network-data.js";
import { CUSTOMER_INSIGHTS, lookupContact } from "../data/customer-insights-data.js";

const RECOMMENDATION_ACTIONS = [
  "allocate-asset",
  "switch-brokerage",
  "reschedule",
  "keep-asset",
  "keep-brokerage",
];
const CURRENT_TMS = ["asset", "brokerage", "unassigned"];
const SORTS = ["score_desc", "margin_desc", "miles_desc"];

export const PROPOSAL_ACTION_TYPES = [
  "launch_cell",
  "launch_day",
  "apply_launches",
  "accept_load_recommendation",
];

// Resolve a day_key (NETWORK_DATA.days[i].key) to a day index 0..6.
export function resolveDayIdx(day_key) {
  if (day_key == null) return -1;
  return NETWORK_DATA.days.findIndex(d =>
    d.key === day_key ||
    d.label?.toLowerCase() === String(day_key).toLowerCase()
  );
}

// Validate a proposed action. Returns { ok, reason } for the operator UI.
export function validateProposedAction(a) {
  if (!a || typeof a !== "object") return { ok: false, reason: "Not an object" };
  if (!PROPOSAL_ACTION_TYPES.includes(a.type)) {
    return { ok: false, reason: `Unknown action type: ${a.type}` };
  }
  if (a.type === "launch_cell") {
    if (!a.region_id) return { ok: false, reason: "launch_cell requires region_id" };
    const region = NETWORK_DATA.regions.find(r => r.id === a.region_id);
    if (!region) return { ok: false, reason: `Unknown region_id: ${a.region_id}` };
    if (!a.day_key) return { ok: false, reason: "launch_cell requires day_key" };
    if (resolveDayIdx(a.day_key) < 0) return { ok: false, reason: `Unknown day_key: ${a.day_key}` };
  }
  if (a.type === "launch_day") {
    if (!a.day_key) return { ok: false, reason: "launch_day requires day_key" };
    if (resolveDayIdx(a.day_key) < 0) return { ok: false, reason: `Unknown day_key: ${a.day_key}` };
  }
  if (a.type === "accept_load_recommendation") {
    if (!a.load_id) return { ok: false, reason: "accept_load_recommendation requires load_id" };
    if (!LOAD_DATA.loads.find(l => l.id === a.load_id)) {
      return { ok: false, reason: `Unknown load_id: ${a.load_id}` };
    }
  }
  return { ok: true };
}

function slimLoad(l) {
  return {
    id: l.id,
    customer_id: l.customer.id,
    customer_name: l.customer.name,
    customer_committed: l.customer.committed,
    contract_id: l.customer.contract,
    origin: { city: l.origin.city, state: l.origin.state, region: l.origin.region, market: l.origin.market },
    dest: { city: l.dest.city, state: l.dest.state, region: l.dest.region, market: l.dest.market },
    miles: l.miles,
    pickup_window: l.pickupWindow,
    drop_window: l.dropWindow,
    recommendation_action: l.recommendation.action,
    recommendation_label: l.recommendation.label,
    current_tms: l.currentTMS,
    confidence: l.confidence,
    margin_delta: l.impact.marginDelta,
    deadhead_miles_delta: l.impact.deadheadMilesDelta,
    network_fit: l.impact.networkFit,
    top_reason_key: l.reasons[0]?.key || null,
    reason_keys: l.reasons.map(r => r.key),
    has_reschedule_target: !!l.rescheduleTarget,
  };
}

function queryLoads(input = {}) {
  const {
    customer_id,
    region_id,
    reason_code,
    recommendation_action,
    current_tms,
    committed_only,
    min_score,
    max_score,
    limit,
    sort,
  } = input;

  const cap = Math.max(1, Math.min(50, Number.isFinite(limit) ? Math.floor(limit) : 25));
  const sortKey = SORTS.includes(sort) ? sort : "score_desc";

  let matched = LOAD_DATA.loads.slice();

  if (customer_id) {
    const cid = String(customer_id).toLowerCase();
    matched = matched.filter(l => l.customer.id.toLowerCase() === cid);
  }
  if (region_id) {
    const rid = String(region_id).toUpperCase();
    matched = matched.filter(l =>
      (l.origin.region || "").toUpperCase() === rid ||
      (l.dest.region || "").toUpperCase() === rid ||
      (l.origin.market || "").toUpperCase() === rid ||
      (l.dest.market || "").toUpperCase() === rid
    );
  }
  if (reason_code) {
    const rc = String(reason_code).toLowerCase();
    matched = matched.filter(l => l.reasons.some(r => r.key.toLowerCase() === rc));
  }
  if (recommendation_action) {
    const ra = String(recommendation_action).toLowerCase();
    matched = matched.filter(l => l.recommendation.action.toLowerCase() === ra);
  }
  if (current_tms) {
    const ct = String(current_tms).toLowerCase();
    matched = matched.filter(l => (l.currentTMS || "").toLowerCase() === ct);
  }
  if (committed_only === true) {
    matched = matched.filter(l => l.customer.committed === true);
  }
  if (Number.isFinite(min_score)) {
    matched = matched.filter(l => l.confidence >= min_score);
  }
  if (Number.isFinite(max_score)) {
    matched = matched.filter(l => l.confidence <= max_score);
  }

  if (sortKey === "score_desc") {
    matched.sort((a, b) => b.confidence - a.confidence);
  } else if (sortKey === "margin_desc") {
    matched.sort((a, b) => b.impact.marginDelta - a.impact.marginDelta);
  } else if (sortKey === "miles_desc") {
    matched.sort((a, b) => b.miles - a.miles);
  }

  const loads = matched.slice(0, cap).map(slimLoad);
  return {
    total_matches: matched.length,
    returned: loads.length,
    limit: cap,
    sort: sortKey,
    loads,
  };
}

function getContract(input = {}) {
  const { contract_id } = input;
  if (!contract_id) throw new Error("contract_id is required");
  const c = COMMITMENT_DATA.contracts.find(x => x.contractId === contract_id);
  if (!c) {
    return { found: false, contract_id, message: `No contract with id ${contract_id}` };
  }
  const customer = COMMITMENT_DATA.customers.find(x => x.id === c.customerId);
  const pct = c.progress.target > 0 ? c.progress.delivered / c.progress.target : 0;
  const status = pct >= 1 ? "at_or_over" : pct >= 0.85 ? "near_target" : pct >= 0.6 ? "tracking" : "behind";
  const linked = LOAD_DATA.loads.filter(l => l.customer.contract === c.contractId).length;
  return {
    found: true,
    contract_id: c.contractId,
    customer: customer ? { id: customer.id, name: customer.name } : { id: c.customerId, name: null },
    window: { start: c.startDate, end: c.endDate },
    total_lanes: c.totalLanes,
    total_committed_volume: c.totalCommittedVolume,
    vol_frequency: c.volFrequency,
    can_broker: c.canBroker,
    can_reschedule: c.canReschedule,
    progress: {
      delivered: c.progress.delivered,
      target: c.progress.target,
      pct: Math.round(pct * 1000) / 10,
      status,
    },
    linked_loads_in_view: linked,
    lanes: c.lanes.map(l => ({
      origin: l.origin,
      origin_region: l.originRegion,
      dest: l.dest,
      dest_region: l.destRegion,
      facility_id: l.facilityId,
      committed_vol: l.committedVol,
      vol_frequency: l.volFrequency,
      committed_rate: l.committedRate,
      fuel_surcharge: l.fuelSurcharge,
      delivered: l.delivered,
      target: l.target,
    })),
  };
}

function getCustomer(input = {}) {
  const { customer_id, customer_name } = input;
  if (!customer_id && !customer_name) {
    throw new Error("Either customer_id or customer_name is required");
  }

  // First try CUSTOMER_DATA.rows (the Customer Manager dataset).
  let row = null;
  if (customer_id) {
    const cid = String(customer_id).toLowerCase();
    row = CUSTOMER_DATA.rows.find(r => r.id.toLowerCase() === cid);
  }
  if (!row && customer_name) {
    const needle = String(customer_name).toLowerCase();
    row = CUSTOMER_DATA.rows.find(r => r.customerName.toLowerCase() === needle)
      || CUSTOMER_DATA.rows.find(r => r.customerName.toLowerCase().includes(needle))
      || CUSTOMER_DATA.rows.find(r => needle.includes(r.customerName.toLowerCase()));
  }

  // Also resolve a load-data customer record (different ID scheme).
  let loadCust = null;
  if (customer_id) {
    const cid = String(customer_id).toLowerCase();
    loadCust = LOAD_DATA.loads.map(l => l.customer).find(c => c.id.toLowerCase() === cid) || null;
  }
  if (!loadCust && (customer_name || row?.customerName)) {
    const needle = String(customer_name || row.customerName).toLowerCase();
    loadCust = LOAD_DATA.loads.map(l => l.customer).find(c => c.name.toLowerCase() === needle)
      || LOAD_DATA.loads.map(l => l.customer).find(c => c.name.toLowerCase().includes(needle))
      || null;
  }

  if (!row && !loadCust) {
    return { found: false, message: `No customer matched id=${customer_id} or name=${customer_name}` };
  }

  // Load counts by recommendation action for this customer (using load-data ids).
  let loadCounts = null;
  if (loadCust) {
    const counts = {};
    let total = 0;
    for (const l of LOAD_DATA.loads) {
      if (l.customer.id !== loadCust.id) continue;
      total++;
      counts[l.recommendation.action] = (counts[l.recommendation.action] || 0) + 1;
    }
    loadCounts = { total_loads_in_view: total, by_recommendation: counts };
  }

  return {
    found: true,
    customer_record: row
      ? {
          id: row.id,
          name: row.customerName,
          tier: row.tier,
          industry: row.industry,
          contract_id: row.contractId,
          source_type: row.sourceType,
          classification: row.classification,
          target: row.target,
          delivered: row.delivered,
          delivered_pct: Math.round(row.deliveredPct * 1000) / 10,
          compliance: row.compliance,
          tenders: row.tenders,
          on_time_pct: row.onTime,
          days_left: row.daysLeft,
          revenue_mtd: row.revenueMTD,
          lanes: row.lanes,
        }
      : null,
    load_data_customer: loadCust
      ? {
          id: loadCust.id,
          name: loadCust.name,
          contract: loadCust.contract,
          committed: loadCust.committed,
        }
      : null,
    load_counts: loadCounts,
  };
}

// Resolve a customer key (commitment-side ID like "KIMKTN", "WALMART") from a
// freeform input that may be an ID, a display name, or a substring.
function resolveCommitmentCustomerId(input) {
  if (!input) return null;
  const s = String(input).trim();
  // Exact ID match on the commitment customer list (these are the keys in
  // CUSTOMER_INSIGHTS.byCustomer).
  const idUpper = s.toUpperCase();
  if (CUSTOMER_INSIGHTS.byCustomer[idUpper]) return idUpper;
  // Name match against the commitment customers (e.g. "Walmart Inc." → WALMART).
  const lower = s.toLowerCase();
  const named = COMMITMENT_DATA.customers.find(c =>
    c.name?.toLowerCase() === lower ||
    c.name?.toLowerCase().includes(lower) ||
    lower.includes(c.name?.toLowerCase() || "")
  );
  if (named && CUSTOMER_INSIGHTS.byCustomer[named.id]) return named.id;
  return null;
}

function slimInteraction(it) {
  const base = {
    id: it.id,
    kind: it.kind,
    ts: it.ts,
    direction: it.direction,
    sentiment: it.sentiment,
    topics: it.topics,
    subject: it.subject,
    summary: it.summary,
    participants: (it.participants || []).map(pid => {
      if (pid === "us") return { id: "us", name: "Us" };
      const c = lookupContact(it.customerId, pid);
      return c ? { id: c.id, name: c.name, role: c.role } : { id: pid };
    }),
  };
  if (it.kind === "email") {
    base.body = it.body;
  } else if (it.kind === "call") {
    base.duration_min = it.durationMin;
    base.transcript = it.transcript;
  }
  return base;
}

function getCustomerCommunications(input = {}) {
  const { customer_id, customer_name, kind, sentiment, since_days, limit, include_body } = input;
  const resolved = resolveCommitmentCustomerId(customer_id || customer_name);
  if (!resolved) {
    return {
      found: false,
      message: `No commitment customer matched id=${customer_id || "—"} or name=${customer_name || "—"}. Valid IDs: ${Object.keys(CUSTOMER_INSIGHTS.byCustomer).join(", ")}`,
    };
  }
  const block = CUSTOMER_INSIGHTS.byCustomer[resolved];
  let items = block.interactions.slice();
  if (kind === "email" || kind === "call") {
    items = items.filter(i => i.kind === kind);
  }
  if (sentiment === "pos" || sentiment === "neu" || sentiment === "neg") {
    items = items.filter(i => i.sentiment === sentiment);
  }
  if (Number.isFinite(since_days) && since_days > 0) {
    const cutoff = Date.now() - since_days * 24 * 60 * 60 * 1000;
    items = items.filter(i => Date.parse(i.ts) >= cutoff);
  }
  const cap = Math.max(1, Math.min(40, Number.isFinite(limit) ? Math.floor(limit) : 20));
  const trimmed = items.slice(0, cap).map(slimInteraction);
  if (include_body === false) {
    trimmed.forEach(it => { delete it.body; delete it.transcript; });
  }
  // A quick aggregate so Claude can summarize without burning tokens on listing.
  const total = block.interactions.length;
  const counts = { email: 0, call: 0, pos: 0, neu: 0, neg: 0 };
  block.interactions.forEach(i => {
    counts[i.kind] = (counts[i.kind] || 0) + 1;
    counts[i.sentiment] = (counts[i.sentiment] || 0) + 1;
  });
  return {
    found: true,
    customer_id: resolved,
    has_call_integration: block.hasCallIntegration,
    totals: { total, ...counts },
    contacts: block.contacts.map(c => ({ id: c.id, name: c.name, role: c.role, email: c.email })),
    returned: trimmed.length,
    interactions: trimmed,
  };
}

function resolveDayKey(input) {
  if (!input) return null;
  const s = String(input).toLowerCase();
  // Exact key (e.g. "20260420")
  let match = NETWORK_DATA.days.find(d => d.key === input);
  if (match) return match;
  // Label match (mon/tue/wed/...)
  match = NETWORK_DATA.days.find(d => d.label.toLowerCase() === s);
  if (match) return match;
  // Full match ("monday, apr 20")
  match = NETWORK_DATA.days.find(d => (d.full || "").toLowerCase() === s);
  if (match) return match;
  // Numeric day index "0".."6"
  const n = Number(input);
  if (Number.isInteger(n) && n >= 0 && n < NETWORK_DATA.days.length) return NETWORK_DATA.days[n];
  return null;
}

function inspectCell(input = {}) {
  const { region_id, day_key } = input;
  if (!region_id) throw new Error("region_id is required");
  if (!day_key) throw new Error("day_key is required");

  const region = NETWORK_DATA.regions.find(r => r.id.toLowerCase() === String(region_id).toLowerCase());
  if (!region) {
    return { found: false, message: `No region with id ${region_id}. Valid IDs include: ${NETWORK_DATA.regions.slice(0, 8).map(r => r.id).join(", ")}…` };
  }
  const day = resolveDayKey(day_key);
  if (!day) {
    return { found: false, message: `No day matched ${day_key}. Valid keys: ${NETWORK_DATA.days.map(d => d.key).join(", ")}` };
  }
  const dayIdx = NETWORK_DATA.days.indexOf(day);
  const cell = NETWORK_DATA.cells[region.id]?.[dayIdx];
  if (!cell) {
    return { found: false, message: `Region ${region.id} has no cell for day ${day.key}` };
  }
  const short = Math.max(0, cell.target - cell.balance);
  const committedShort = Math.min(cell.customerLoadsIncoming || 0, short);
  const toProcure = Math.max(0, short - committedShort);
  let status = "on_plan";
  if (cell.target > cell.balance) status = "deficit";
  else if (cell.balance > cell.target) status = "surplus";

  // Sample up to 10 loads touching this region on this day.
  // Day matching is best-effort: pickupDay (Date) → label, compared to day.label.
  const sampleLoads = LOAD_DATA.loads
    .filter(l =>
      (l.origin.region === region.id || l.dest.region === region.id) &&
      (l.pickupDay && day.label === ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][new Date(l.pickupDay).getUTCDay()])
    )
    .slice(0, 10)
    .map(slimLoad);

  return {
    found: true,
    region: { id: region.id, name: region.name, cluster: region.cluster, hub: region.hub },
    day: { key: day.key, label: day.label, full: day.full },
    cell: {
      target: cell.target,
      balance: cell.balance,
      customer_loads_incoming: cell.customerLoadsIncoming || 0,
      start_capacity: cell.startCapacity || 0,
      driver_inflow: cell.driverInflow || 0,
      driver_outflow: cell.driverOutflow || 0,
      empties: cell.empties || 0,
      held: cell.held || 0,
      maintenance: cell.maintenance || 0,
      procure: cell.procure || 0,
      broker_out: cell.brokerOut || 0,
      reschedule: cell.reschedule || 0,
    },
    derived: {
      status,
      short_count: short,
      committed_short: committedShort,
      to_procure: toProcure,
    },
    sample_loads: sampleLoads,
  };
}

// Anthropic tool definitions. additionalProperties: false everywhere; no
// combinators (oneOf/anyOf/allOf); flat scalar params only.
export const TOOLS = [
  {
    name: "query_loads",
    description:
      "Filter the load table by customer, region, reason code, recommendation action, or score. Returns up to 50 slim load records plus total_matches for follow-up.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        customer_id: { type: "string", description: "Customer id from load-data (e.g. WMT_1A, TYSONSE_1A)." },
        region_id: { type: "string", description: "Region id or market code; matches either origin or destination (e.g. GA-N, DAL, OH)." },
        reason_code: { type: "string", description: "Reason code key (e.g. lane_out_competed, contract_obligation)." },
        recommendation_action: { type: "string", enum: RECOMMENDATION_ACTIONS, description: "Filter by recommended action." },
        current_tms: { type: "string", enum: CURRENT_TMS, description: "Filter by current TMS routing." },
        committed_only: { type: "boolean", description: "If true, only loads on committed contracts." },
        min_score: { type: "number", description: "Minimum confidence score (0-100)." },
        max_score: { type: "number", description: "Maximum confidence score (0-100)." },
        limit: { type: "integer", description: "Max rows to return (1-50, default 25)." },
        sort: { type: "string", enum: SORTS, description: "Sort order. Default score_desc." },
      },
    },
  },
  {
    name: "get_contract",
    description: "Fetch a single contract's full details (lanes, MTD progress, brokerage/reschedule rules).",
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["contract_id"],
      properties: {
        contract_id: { type: "string", description: "Contract id (e.g. WALMART_0001, KIMKTN_06)." },
      },
    },
  },
  {
    name: "get_customer",
    description:
      "Fetch a single customer's record + load counts. Provide either customer_id (from Customer Manager) or customer_name (case-insensitive fuzzy match).",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        customer_id: { type: "string", description: "Customer id from Customer Manager rows (e.g. WALMART_1A, TYSONFO_1A)." },
        customer_name: { type: "string", description: "Customer display name (e.g. 'Walmart', 'Tyson Foods')." },
      },
    },
  },
  {
    name: "get_customer_communications",
    description:
      "Pull recent email + (where integrated) call communications for one commitment customer. Returns sender/recipient contacts, sentiment, topics, subject, summary, and (for emails) body text. Use whenever the dispatcher asks about customer sentiment, recent emails/calls, account-management concerns, escalations, RFP/renewal signals, complaints, or 'what's going on with X'.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        customer_id: { type: "string", description: "Commitment customer id (e.g. KIMKTN, WALMART, TARGET, KRAFTHE, COSTCO)." },
        customer_name: { type: "string", description: "Customer display name (e.g. 'Kimberly-Clark', 'Walmart'). Used if customer_id is omitted." },
        kind: { type: "string", enum: ["email", "call"], description: "Restrict to one kind. Default: both." },
        sentiment: { type: "string", enum: ["pos", "neu", "neg"], description: "Filter to a single sentiment bucket." },
        since_days: { type: "integer", description: "Only return interactions within the last N days (e.g. 30, 90). Default: no time filter." },
        limit: { type: "integer", description: "Max rows to return (1-40, default 20). Items are sorted newest-first." },
        include_body: { type: "boolean", description: "Set to false to omit email body / call transcript and save tokens. Default true." },
      },
    },
  },
  {
    name: "inspect_cell",
    description:
      "Inspect a region × day balance cell: target, balance, incoming customer loads, shortfall, status, and up to 10 sample loads touching it.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["region_id", "day_key"],
      properties: {
        region_id: { type: "string", description: "Region id from NETWORK_DATA.regions (e.g. GA-N, TX-N, OH, CHICAGO)." },
        day_key: { type: "string", description: "Day key from NETWORK_DATA.days (e.g. 20260420), or short label (mon/tue/...), or numeric index 0-6." },
      },
    },
  },
  {
    name: "propose_actions",
    description:
      "Surface a batch of actions for the dispatcher to approve. Use whenever the dispatcher asks 'what should I do', 'show me action items', 'fix X', or anywhere your answer recommends concrete changes. Do NOT execute anything yourself — the operator approves each action with a hold-to-confirm gesture before it runs. Always pair this with a brief text summary so the operator knows what's being staged.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["summary", "actions"],
      properties: {
        summary: {
          type: "string",
          description: "One-sentence summary of what these actions accomplish together.",
        },
        actions: {
          type: "array",
          description: "Actions to stage for operator approval. Max 8 per call.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["type", "rationale"],
            properties: {
              type: { type: "string", enum: PROPOSAL_ACTION_TYPES, description: "Action type." },
              rationale: { type: "string", description: "One sentence on why this action — tied to data the operator cares about." },
              region_id: { type: "string", description: "Required for launch_cell. Region id from NETWORK_DATA.regions." },
              day_key: { type: "string", description: "Required for launch_cell and launch_day. Day key from NETWORK_DATA.days (e.g. 20260420)." },
              load_id: { type: "string", description: "Required for accept_load_recommendation. Load id from query_loads results (e.g. LID-XYZ)." },
            },
          },
        },
      },
    },
  },
];

export async function dispatchTool(name, input, ctx = {}) {
  switch (name) {
    case "query_loads":   return queryLoads(input);
    case "get_contract":  return getContract(input);
    case "get_customer":  return getCustomer(input);
    case "get_customer_communications": return getCustomerCommunications(input);
    case "inspect_cell":  return inspectCell(input);
    case "propose_actions": return proposeActions(input, ctx);
    default: throw new Error(`Unknown tool: ${name}`);
  }
}

// propose_actions doesn't execute anything. It validates the proposal, surfaces
// it to the UI via ctx.onPropose, and returns a synchronous acknowledgment so
// Claude can finish its turn. The operator approves each action in the chat
// action card, which calls the underlying launchAgent / launchDay / applyLaunches
// / acceptLoad handlers.
function proposeActions(input, ctx) {
  if (!input || !Array.isArray(input.actions)) {
    throw new Error("propose_actions requires { summary, actions: [...] }");
  }
  const validated = input.actions.slice(0, 8).map((a, i) => {
    const v = validateProposedAction(a);
    return {
      idx: i,
      type: a.type,
      rationale: a.rationale || "",
      region_id: a.region_id || null,
      day_key: a.day_key || null,
      load_id: a.load_id || null,
      ok: v.ok,
      reason: v.reason || null,
    };
  });
  const proposal = {
    summary: input.summary || "",
    actions: validated,
  };
  if (ctx && typeof ctx.onPropose === "function") {
    ctx.onPropose(proposal);
  }
  const okCount = validated.filter(a => a.ok).length;
  const badCount = validated.length - okCount;
  return {
    status: "queued_for_operator_approval",
    proposed_count: okCount,
    invalid_count: badCount,
    invalid: validated.filter(a => !a.ok).map(a => ({ idx: a.idx, type: a.type, reason: a.reason })),
    note: "Actions are now visible to the dispatcher as an approval card below your reply. They will not run until the operator confirms each one. End your turn with a brief one-line summary; do not call propose_actions again until the operator responds.",
  };
}

export const TOOL_LABELS = {
  query_loads: "Searching loads…",
  get_contract: "Fetching contract…",
  get_customer: "Looking up customer…",
  get_customer_communications: "Reading customer emails…",
  inspect_cell: "Inspecting cell…",
  propose_actions: "Staging actions for approval…",
};
