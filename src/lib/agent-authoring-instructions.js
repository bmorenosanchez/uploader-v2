// Self-contained authoring brief copied to the clipboard by the Agent
// Manager. Paste into Claude Code locally and the agent it produces will
// install + run correctly on the platform.

export const AGENT_AUTHORING_INSTRUCTIONS = `# Network Manager — Agent Authoring Guide

You are helping me author an agent for the Network Manager platform. Produce a
folder containing exactly two files: \`manifest.json\` and an ES-module entry
file (default: \`index.js\`). I will drag this folder into the platform's
**Agents** tab to install it.

The agent runs in the browser inside the user's session. There is no backend —
all calls go through a \`ctx\` object the platform constructs at run time.

---

## 1. \`manifest.json\` (required)

\`\`\`json
{
  "schemaVersion": 1,
  "id": "kebab-case-slug",
  "name": "Human Readable Name",
  "description": "One-line summary of what this agent does.",
  "version": "0.1.0",
  "entry": "index.js",
  "scopes": ["contracts:read"],
  "inputs": [
    { "key": "hours", "type": "number", "default": 48, "label": "Hours threshold" }
  ]
}
\`\`\`

Field rules:

- \`schemaVersion\` must be \`1\`.
- \`id\` matches \`^[a-z0-9][a-z0-9-]{0,63}$\`. Collisions prompt overwrite.
- \`entry\` is a relative path to the JS module (one level deep maximum).
- \`scopes\` lists every permission the agent uses. Unknown scopes are rejected.
- \`inputs\` is optional. Each input has \`{ key, type, default?, label?, options? }\`
  where \`type \\u2208 { string, number, boolean, select }\`. \`select\` requires
  \`options: [{ value, label }]\`.

Total source size cap: **256 KB**.

---

## 2. Entry module (\`index.js\` by default)

Export a single default async function. The function receives a \`ctx\` object
and may return any JSON-serializable value (shown as the run's output).

\`\`\`js
export default async function run(ctx) {
  ctx.log("info", "starting", { input: ctx.input });
  const contracts = await ctx.platform.contracts.list();
  ctx.progress({ step: 1, total: 2, label: "scoring " + contracts.length });
  // ... do work ...
  ctx.progress({ step: 2, total: 2, label: "done" });
  return { /* anything JSON-serializable */ };
}
\`\`\`

Throw to fail the run. Honor \`ctx.signal.aborted\` if you do long loops.

---

## 3. \`ctx\` surface

### Diagnostics

- \`ctx.log(level, message, data?)\` — level is \`"debug" | "info" | "warn" | "error"\`. \`data\` (if present) is shown in an expandable block in the run UI.
- \`ctx.progress({ step, total, label })\` — drives the progress bar in the run panel.
- \`ctx.signal\` — an \`AbortSignal\`. The runtime aborts it when the user clicks Stop or the 5-minute watchdog fires.
- \`ctx.input\` — the values the user filled in for \`manifest.inputs\` when starting the run.

### Platform data (scope-gated)

Every \`platform.*\` method throws \`ScopeDeniedError\` if the matching scope is
not in the manifest. Methods are async.

| Method | Scope | Notes |
|---|---|---|
| \`ctx.platform.contracts.list()\` | \`contracts:read\` | Each contract is decorated with \`.health\` (\`"healthy" \\| "expired" \\| "at-risk" \\| ...\`) and \`.healthReasons[]\`. |
| \`ctx.platform.contracts.get(id)\` | \`contracts:read\` | Lookup by \`contractId\`. Returns \`null\` if not found. |
| \`ctx.platform.contracts.createDraft(record)\` | \`contracts:write\` | Inserts a contract with \`source: "agent"\`. Returns \`{ contractId }\`. |
| \`ctx.platform.loads.list()\` | \`loads:read\` | Solver-recommended loads with origin/dest, rate, customer, reasons[], confidence. |
| \`ctx.platform.loads.get(id)\` | \`loads:read\` | Matches on \`id\` or \`loadId\`. |
| \`ctx.platform.loads.accept(id)\` | \`loads:write\` | Adds the load to the user's accepted set. |
| \`ctx.platform.customers.list()\` | \`customers:read\` | Customer master rows: \`{ id, name, tier, industry, ... }\`. |
| \`ctx.platform.network.snapshot()\` | \`network:read\` | Returns \`{ regions, days, cells }\` — current network state. |

**Reserved-for-future** scopes you can declare today but that throw
\`FutureScopeError\` if called: \`commitments:read\`, \`commitments:write\`,
\`classifications:read\`, \`classifications:write\`, \`audit:write\`.

---

## 3a. Data shapes returned by the SDK

All shapes below are taken directly from the platform's seed data. Optional
fields may be \`null\` or missing; numeric fields may be \`0\`.

### Contract — \`ctx.platform.contracts.list()\` / \`.get(id)\`

\`\`\`ts
{
  customerId: string;            // e.g. "KIMKTN", "WMT", "TGT"
  contractId: string;            // e.g. "KIMKTN_01" — unique identifier
  startDate: string;             // "MM/DD/YY"
  endDate:   string;             // "MM/DD/YY"
  totalLanes: number;
  totalCommittedVolume: number;
  volFrequency: "BY-WEEK" | "BY-MONTH" | "BY-DAY" | string;
  canBroker: boolean;
  canReschedule: boolean;
  contractType: "CONTRACT" | "SPOT" | "AWARD" | string;
  internalSource: "ASSET" | "BROKERAGE" | "MIXED" | null;
  canReallocate: boolean;
  equipmentType: "DRY VAN" | "REEFER" | "FLATBED" | string;
  percentAcceptanceRequired: number | null;   // 0–100
  source: "seed" | "upload" | "detected-pattern" | "detected-pattern-bundle" | "agent";
  createdAt: string;             // ISO datetime
  lastReviewedAt: string | null; // ISO datetime
  progress: { delivered: number; target: number };
  lanes: Array<{
    origin: string;       // "Fort Wayne, IN"
    originRegion: string; // "Mid-Atlantic" (free-form region name)
    dest: string;
    destRegion: string;
    facilityId: string | "N/A";
    committedVol: number;
    volFrequency: string;
    committedRate: number;          // $/load
    fuelSurcharge: number | null;   // $/mile, can be null
    delivered: number;
    target: number;
  }>;

  // Decorated by the SDK on every list()/get() call:
  health: "healthy" | "expired" | "at-risk" | "underperforming" | "stale" | "unknown";
  healthReasons: string[];   // e.g. ["Ended 03/14/26", "Missing required: Internal Source"]
}
\`\`\`

A contract is **at-risk** when it has missing required fields, expires within
30 days, is stale (not reviewed in >180 days), or acceptance is below
\`percentAcceptanceRequired\`. Use \`c.healthReasons\` to surface why.

\`createDraft({...})\` accepts a partial of the above (omit \`contractId\` to let
the SDK assign one). It returns \`{ contractId }\`.

### Load — \`ctx.platform.loads.list()\` / \`.get(id)\`

\`\`\`ts
{
  id: string;                    // "LID-12345"
  customer: { name: string; contract: string };
  origin: { market: string; region: string; city: string; state: string };
  dest:   { market: string; region: string; city: string; state: string };
  miles: number;
  pickupWindow: string;          // formatted "Mon 8a–12p"
  pickupDay: Date | null;
  dropWindow: string;
  pickType: "Live Load" | "Drop Trailer";
  dropType: "Live Unload" | "Drop Trailer";
  revenue:   number;             // $
  rate:      number;             // $/mile
  brokerCost: number;            // $
  assetCost:  number;            // $
  currentTMS: "asset" | "brokerage";
  recommendation: {
    action: "keep-asset" | "keep-brokerage" | "procure-asset" | "broker-out" | "reschedule";
    label:  string;              // "Procure to Asset"
    currentTMS: "asset" | "brokerage";
  };
  rescheduleTarget: null | {
    fromDay: string; toDay: string;
    fromOriginRegion: string; toOriginRegion: string;
    fromDestRegion: string; toDestRegion: string;
    pickupAdjustmentReason: string | null;
    deliveryAdjustmentReason: string | null;
  };
  reasons: Array<{
    key: string;                 // e.g. "deadhead_high", "deficit_region"
    tag: string;                 // short label
    tone: "positive" | "negative" | "neutral";
    category: string;            // e.g. "Network", "Cost"
    detail: string;              // human-readable explanation
    audit: { rule: string | null; source: string[]; viewIn: string | null };
  }>;
  impact: {
    marginDelta:        number;  // $ (signed)
    onTimeLift:         number;  // percentage points (signed)
    deadheadMilesDelta: number;  // miles (signed)
    networkFit: "improves" | "frees" | "smooths" | "neutral";
  };
  confidence: number;            // 40–99
  accepted: boolean;             // false unless the user already accepted it
}
\`\`\`

\`loads.accept(id)\` resolves with \`{ ok: true, id }\` and adds the load to the
user's accepted set (which the Load Manager and Network Chat both read from).

### Customer — \`ctx.platform.customers.list()\`

\`\`\`ts
{
  id: string;                    // short serial — same as customerId
  customerId: string;
  customerName: string;          // "Walmart", "Kimberly-Clark", ...
  tier: "Strategic" | "Core" | "Spot";
  industry: "Retail" | "Grocery" | "CPG" | "E-commerce" | "Logistics" | string;
  contractId: string;            // shortName + code, e.g. "WMT_A1"
  sourceType: "Committed" | "Non-Committed";
  classification: "passive" | "active" | "unclassified";
  pendingDemand: Array<{ regionId: string; dayIdx: number; units: number }>;
  target: number;                // committed volume MTD
  delivered: number;
  deliveredPct: number;          // 0..1
  tenders: number;
  recommendedAccept: number;
  lanes: Array<{
    origin: string; dest: string; rate: number; volume: number;
  }>;
  burn: number;
  onTime: number;                // 0..100
  daysLeft: number;
  compliance: number;            // 0..100
  revenueMTD: number;            // $
  tenderList: Array<{
    id: string; origin: string; dest: string; pickup: string;
    weight: number; equipment: "Dry Van" | "Reefer";
    receivedMinsAgo: number; matchScore: number;
  }>;
  contractStart: string; contractEnd: string;
}
\`\`\`

### Network snapshot — \`ctx.platform.network.snapshot()\`

\`\`\`ts
{
  regions: Array<{
    id: string;        // "NE-C", "CHICAGO", "PA-C", "NJ-S/PA-SE/DE", ...
    code: string;
    name: string;      // "Nebraska Central"
    cluster: string;   // "Central Plains", "Great Lakes", "Mid-Atlantic", ...
    hub: boolean;
  }>;
  days: Array<{
    label: "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun";
    date:  string;     // "4/20"
    full:  string;     // "Monday, Apr 20"
    key:   string;     // "20260420" — YYYYMMDD
  }>;
  // cells[regionId][dayIdx] gives the per-region, per-day operational state.
  // dayIdx is the index into days[] (0 = first day in the snapshot, etc).
  cells: {
    [regionId: string]: Array<{
      target: number;                // committed inbound loads we need to cover
      balance: number;               // net surplus(+) / deficit(-) of trucks
      customerLoadsIncoming: number; // tenders expected from customers
      startCapacity: number;         // trucks parked here at day-start
      driverInflow: number;          // trucks arriving today
      driverOutflow: number;         // trucks leaving today
      empties: number;
      held: number;                  // capacity held for high-value lanes
      maintenance: number;
      procure: number;               // recommended procurement count
      brokerOut: number;             // recommended broker-out count
      reschedule: number;            // recommended reschedule count
    }>;
  };
}
\`\`\`

A region-day cell is **deficit** when \`balance < 0\` (more loads than trucks),
**surplus** when \`balance > 0\`. The recommendation system writes \`procure\` /
\`brokerOut\` / \`reschedule\` counts that, if accepted, would bring the cell
closer to zero balance.

### Claude (LLM access)

\`ctx.claude\` is a thin wrapper around the platform's Anthropic client. The user
must have \`VITE_ANTHROPIC_API_KEY\` configured — otherwise calls throw.

\`\`\`js
const res = await ctx.claude.messages.create({
  model: "claude-sonnet-4-6",   // optional, defaults to sonnet
  max_tokens: 1024,              // clamped to 8192 max
  messages: [{ role: "user", content: "..." }],
});

// Streaming:
await ctx.claude.messages.stream(
  { model: "claude-sonnet-4-6", max_tokens: 1024, messages: [...] },
  { onText: (delta) => ctx.log("info", delta) }
);
\`\`\`

The wrapper threads \`ctx.signal\` into every request and tracks usage. Per-run
caps (enforced — throws \`BudgetExceededError\`):

- **50 Claude calls per run**
- **8192 max_tokens per call** (silently clamped, not rejected)

---

## 4. Runtime guarantees

- The runtime imports your entry file as an ES module via a Blob URL. \`globalThis\`, \`fetch\`, \`window\`, and \`localStorage\` are all reachable — this is **not a sandbox**. Only ship code you'd run as yourself.
- Only one agent runs at a time (global lock). Long-running work is fine; CPU-bound infinite loops will freeze the tab and only the watchdog will rescue the UI.
- Logs are kept for the last 500 lines per run; runs are kept for the last 20 per agent. Older entries are dropped on persist.
- The agent's source is stored verbatim in \`localStorage\`. Don't embed secrets.

---

## 5. Authoring checklist

1. Pick the smallest set of scopes that does the job. Each scope shown to the user adds friction at install time.
2. Use \`ctx.log("info", "...")\` liberally at decision points so the user can see what the agent is doing.
3. Call \`ctx.progress({...})\` at least once per phase so the progress bar moves.
4. Handle \`ctx.signal.aborted\` in any loop that runs more than a second or two.
5. Return a structured \`{ ... }\` value — the user sees it under "Output" in the run panel.
6. Keep \`index.js\` under ~250 KB. No imports of external modules (the runtime does not resolve them).

---

## 6. Sample agent

\`at-risk-contracts/manifest.json\`:

\`\`\`json
{
  "schemaVersion": 1,
  "id": "at-risk-contracts",
  "name": "At-Risk Contract Scanner",
  "description": "Lists contracts whose health is non-green.",
  "version": "0.1.0",
  "entry": "index.js",
  "scopes": ["contracts:read"],
  "inputs": []
}
\`\`\`

\`at-risk-contracts/index.js\`:

\`\`\`js
export default async function run(ctx) {
  ctx.log("info", "starting");
  const all = await ctx.platform.contracts.list();
  ctx.progress({ step: 1, total: 2, label: "scanning " + all.length });
  const atRisk = all.filter(c => c.health && c.health !== "healthy");
  for (const c of atRisk) {
    ctx.log("warn", "at risk: " + c.contractId, { id: c.contractId, health: c.health, reasons: c.healthReasons });
  }
  ctx.progress({ step: 2, total: 2, label: "done" });
  return { count: atRisk.length, ids: atRisk.map(c => c.contractId) };
}
\`\`\`

---

When I describe what I want the agent to do, produce the two files in the format
above. Default \`entry\` to \`index.js\` and \`version\` to \`0.1.0\` unless I say
otherwise. Ask me what scopes are okay before writing code if it's ambiguous.
`;
