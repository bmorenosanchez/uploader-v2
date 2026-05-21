// Streams a 3–5 sentence dispatcher-grade explanation of a single reason code
// applied to a single load, using Claude. Called from the Load Manager audit
// panel when the operator clicks "Ask Claude".
//
// Pattern matches src/lib/parse-commitment-llm.js: API key from
// VITE_ANTHROPIC_API_KEY, `dangerouslyAllowBrowser: true`, claude-opus-4-7,
// stable system prompt with prompt-caching breakpoint.

import Anthropic from "@anthropic-ai/sdk";
import { REASON_VOCAB } from "./reason-vocab.js";

const MODEL = "claude-sonnet-4-6";

let cachedClient = null;
function getClient() {
  if (cachedClient) return cachedClient;
  const apiKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error("Anthropic API key not configured. Add VITE_ANTHROPIC_API_KEY to .env.local and restart the dev server.");
    err.code = "MISSING_KEY";
    throw err;
  }
  cachedClient = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  return cachedClient;
}

// Reason vocabulary lives in src/lib/reason-vocab.js so it can be shared with
// the Network Chat without duplicating the text.

const SYSTEM_PROMPT = `You are an expert assistant for freight dispatchers using the Balance load-management platform. The platform recommends actions on individual loads — allocate to asset fleet, switch to brokerage, reschedule, keep — using a fixed vocabulary of reason codes.

The dispatcher is auditing one specific reason code on one specific load and wants a 3–5 sentence explanation of why that reason applies here. They already see the trigger rule and the source-data fields in the UI; do not restate those. Add insight: tie the reason to the load's actual lane, customer, timing, score, and the other reasons firing alongside it. Note tradeoffs or operational implications when relevant. Use trucking/dispatch terminology naturally (lane, asset, brokerage, contract, tender, deadhead, MTD).

Output format: 3–5 short sentences, plain prose, no headings, no bullet points, no preamble like "Here's why" or "This reason applies because". Start directly with the explanation.

${REASON_VOCAB}`;

function formatSource(source) {
  if (!source || !source.length) return "(none)";
  return source.map((s) => `  - ${s.label}: ${s.value}`).join("\n");
}

function buildUserMessage(load, reason) {
  const allReasons = (load.reasons || [])
    .map((r, i) => `  ${i + 1}. ${r.key} (${r.tag}, ${r.category}, ${r.tone})`)
    .join("\n");

  const audit = reason.audit || {};

  const lines = [
    `Reason being audited: \`${reason.key}\` — ${reason.tag} (${reason.category}, tone: ${reason.tone})`,
    audit.rule ? `Trigger rule: ${audit.rule}` : null,
    `Source data the rule consumed for this load:`,
    formatSource(audit.source),
    ``,
    `Load context:`,
    `- Load ID: ${load.id}`,
    `- Customer: ${load.customer.name} (${load.customer.committed ? "committed contract" : "spot"}, contract: ${load.customer.contract})`,
    `- Lane: ${load.origin.city}, ${load.origin.state} [${load.origin.region}] → ${load.dest.city}, ${load.dest.state} [${load.dest.region}]`,
    `- Miles: ${load.miles?.toLocaleString?.() ?? load.miles}`,
    `- Pickup window: ${load.pickupWindow} (${load.pickType})`,
    `- Delivery window: ${load.dropWindow} (${load.dropType})`,
    `- Currently routed: ${load.currentTMS}`,
    `- Solver recommendation: ${load.recommendation.label} (action: ${load.recommendation.action})`,
    `- Solver confidence: ${load.confidence}%`,
    `- Asset all-in cost: $${load.assetCost?.toLocaleString?.() ?? load.assetCost}`,
    `- Brokerage buy: $${load.brokerCost?.toLocaleString?.() ?? load.brokerCost}`,
    `- Revenue: $${load.revenue?.toLocaleString?.() ?? load.revenue} ($${load.rate}/mi)`,
    load.rescheduleTarget
      ? `- Adjusted timing: pickup ${load.rescheduleTarget.fromDay} → ${load.rescheduleTarget.toDay}, new window ${load.rescheduleTarget.newPickupWindow}` +
        (load.rescheduleTarget.pickupAdjustmentReason ? ` (pickup reason: ${load.rescheduleTarget.pickupAdjustmentReason})` : "") +
        (load.rescheduleTarget.deliveryAdjustmentReason ? ` (delivery reason: ${load.rescheduleTarget.deliveryAdjustmentReason})` : "")
      : null,
    ``,
    `All reasons firing on this load (in priority order, highest first):`,
    allReasons,
    ``,
    `Explain in 3–5 sentences why \`${reason.key}\` applies to this specific load.`,
  ].filter(Boolean);

  return lines.join("\n");
}

/**
 * Stream an explanation. `onChunk(text)` is called with text deltas as they
 * arrive. Returns a promise that resolves with the final assembled text.
 *
 * @param {Object} opts
 * @param {Object} opts.load    - the full load object from LOAD_DATA
 * @param {Object} opts.reason  - the specific reason being audited (must include audit metadata)
 * @param {(text: string) => void} [opts.onChunk] - callback for streamed deltas
 * @param {AbortSignal} [opts.signal] - abort signal to cancel mid-stream
 */
export async function explainReason({ load, reason, onChunk, signal }) {
  const client = getClient();

  const stream = client.messages.stream(
    {
      model: MODEL,
      max_tokens: 600,
      // For short, latency-sensitive content generation Sonnet 4.6's default
      // effort=high overshoots. Drop to low + disable thinking for snappy
      // 3–5 sentence responses without sacrificing grounding.
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
      system: [
        { type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
      ],
      messages: [{ role: "user", content: buildUserMessage(load, reason) }],
    },
    { signal },
  );

  if (onChunk) {
    stream.on("text", (delta) => onChunk(delta));
  }

  const final = await stream.finalMessage();
  const text = final.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
  return { text, usage: final.usage };
}

function buildRecommendationMessage(load) {
  const allReasons = (load.reasons || [])
    .map((r, i) => {
      const rule = r.audit?.rule ? ` — rule: ${r.audit.rule}` : "";
      return `  ${i + 1}. ${r.key} (${r.tag}, ${r.category}, ${r.tone})${rule}`;
    })
    .join("\n");

  const lines = [
    `The dispatcher opened the full reasoning view for this load and wants a summary of why the solver is recommending the action it picked. Synthesize across all the reasons firing — don't just walk through them one by one.`,
    ``,
    `Load context:`,
    `- Load ID: ${load.id}`,
    `- Customer: ${load.customer.name} (${load.customer.committed ? "committed contract" : "spot"}, contract: ${load.customer.contract})`,
    `- Lane: ${load.origin.city}, ${load.origin.state} [${load.origin.region}] → ${load.dest.city}, ${load.dest.state} [${load.dest.region}]`,
    `- Miles: ${load.miles?.toLocaleString?.() ?? load.miles}`,
    `- Pickup window: ${load.pickupWindow} (${load.pickType})`,
    `- Delivery window: ${load.dropWindow} (${load.dropType})`,
    `- Currently routed: ${load.currentTMS}`,
    `- Solver recommendation: **${load.recommendation.label}** (action: ${load.recommendation.action})`,
    `- Solver confidence: ${load.confidence}%`,
    `- Asset all-in cost: $${load.assetCost?.toLocaleString?.() ?? load.assetCost}`,
    `- Brokerage buy: $${load.brokerCost?.toLocaleString?.() ?? load.brokerCost}`,
    `- Revenue: $${load.revenue?.toLocaleString?.() ?? load.revenue} ($${load.rate}/mi)`,
    `- Margin delta if accepted: $${load.impact?.marginDelta?.toLocaleString?.() ?? load.impact?.marginDelta}`,
    `- On-time lift if accepted: ${load.impact?.onTimeLift} pp`,
    `- Deadhead miles delta if accepted: ${load.impact?.deadheadMilesDelta} mi`,
    `- Network fit: ${load.impact?.networkFit}`,
    load.rescheduleTarget
      ? `- Adjusted timing: pickup ${load.rescheduleTarget.fromDay} → ${load.rescheduleTarget.toDay}, new window ${load.rescheduleTarget.newPickupWindow}` +
        (load.rescheduleTarget.pickupAdjustmentReason ? ` (pickup reason: ${load.rescheduleTarget.pickupAdjustmentReason})` : "") +
        (load.rescheduleTarget.deliveryAdjustmentReason ? ` (delivery reason: ${load.rescheduleTarget.deliveryAdjustmentReason})` : "")
      : null,
    ``,
    `Reasons firing on this load (in priority order, highest first):`,
    allReasons,
    ``,
    `In 3–5 sentences, explain why **${load.recommendation.label}** is the right call for this load. Tie the top reasons together — what's the dominant signal, what's reinforcing it, what (if anything) is a tradeoff or counter-signal the operator should be aware of.`,
  ].filter(Boolean);

  return lines.join("\n");
}

/**
 * Stream a holistic explanation of the solver's recommendation for a load
 * — synthesizing across all reasons rather than auditing a single one.
 *
 * @param {Object} opts
 * @param {Object} opts.load
 * @param {(text: string) => void} [opts.onChunk]
 * @param {AbortSignal} [opts.signal]
 */
export async function explainRecommendation({ load, onChunk, signal }) {
  const client = getClient();

  const stream = client.messages.stream(
    {
      model: MODEL,
      max_tokens: 600,
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
      system: [
        { type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
      ],
      messages: [{ role: "user", content: buildRecommendationMessage(load) }],
    },
    { signal },
  );

  if (onChunk) {
    stream.on("text", (delta) => onChunk(delta));
  }

  const final = await stream.finalMessage();
  const text = final.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
  return { text, usage: final.usage };
}

// ──────────────────────────────────────────────────────────────
// Balance-manager cell explanations. Different domain than the load
// drawer, so it gets its own (much shorter) system prompt — no reason
// vocabulary, just the capacity-decomposition mental model.
// ──────────────────────────────────────────────────────────────
const BALANCE_SYSTEM_PROMPT = `You are Atlas, an expert assistant for freight dispatchers using the Balance load-management platform. The dispatcher is hovering on a region/day cell in the Balance Manager and wants a 2-sentence read on what's happening there.

The cell math:
- target = outbound loads the network plans to dispatch from this region/day
- balance = local driver capacity available (positive = surplus, negative = deficit)
- customerLoadsIncoming = inbound customer-committed loads arriving this day (drivers who deliver here become available outbound)
- shortCount = max(0, target − balance) — raw driver shortage
- committedShort = min(customerLoadsIncoming, shortCount) — shortage absorbed by inbound customer commitments
- toProcure = max(0, shortCount − committedShort) — actionable procurement count: must source load AND reposition capacity

Status kinds:
- "deficit" = the region is short drivers vs. its outbound target on this day
- "surplus" = the region has more capacity than outbound loads on this day
- "balanced" = supply and target are aligned

When a region is in deficit, the recommendation is usually to launch a procurement agent — source loads from the spot market or move freight in from adjacent surplus regions. When a region is in surplus, the recommendation is usually to reschedule, reallocate to asset, or push to brokerage. Customer commitments soften deficits (drivers arrive as part of inbound contract loads).

Output format: 2 sentences, plain prose, no headings, no bullet points. Start directly with the explanation. Don't restate field labels the operator already sees on screen — focus on what's driving the deficit/surplus and what the operator should weigh next. Use trucking/dispatch terminology (asset, brokerage, lane, deadhead, repositioning).`;

function buildBalanceMessage({ cell, region, day, status, hero, rec }) {
  const lines = [
    `Region: ${region?.name || region?.id || "—"} (${region?.id || ""})`,
    `Day: ${day?.label || "—"}`,
    `Status: ${status?.kind || "—"}${status?.diff != null ? ` (diff ${status.diff})` : ""}`,
    ``,
    `Capacity numbers:`,
    `- target (outbound): ${cell?.target}`,
    `- balance (driver capacity): ${cell?.balance}`,
    `- customerLoadsIncoming: ${cell?.customerLoadsIncoming}`,
    `- shortCount: ${hero?.shortCount}`,
    `- committedShort (absorbed by customer commitments): ${hero?.committedShort}`,
    `- toProcure (actionable procurement count): ${hero?.toProcure}`,
  ];

  if (rec) {
    lines.push(``, `Solver's recommended action for this cell:`);
    lines.push(`- type: ${rec.type}`);
    if (rec.cta) lines.push(`- cta: ${rec.cta}`);
    if (rec.source) lines.push(`- source: ${rec.source}`);
    if (Array.isArray(rec.items) && rec.items.length) {
      lines.push(`- items:`);
      rec.items.slice(0, 5).forEach((c) => {
        const detail = rec.type === "brokerage"
          ? `${c.id} → ${c.dest}, margin $${c.margin}, reason: ${c.reason}`
          : rec.type === "reallocate"
          ? `${c.id} (${c.note || "—"})`
          : `${c.id} → ${c.dest} (${c.note || "—"})`;
        lines.push(`  • ${detail}`);
      });
    }
  }

  lines.push(``);
  if (status?.kind === "deficit") {
    lines.push(`In 2 sentences: what's driving the shortage and what the dispatcher should weigh before launching a procurement agent.`);
  } else if (status?.kind === "surplus") {
    lines.push(`In 2 sentences: why this region/day is over plan and the key tradeoff in the recommended action.`);
  } else {
    lines.push(`In 2 sentences: what's holding this region/day on plan and what's worth watching.`);
  }

  return lines.join("\n");
}

/**
 * Stream a balance-manager cell explanation. Used by the regional capacity
 * tooltip when the dispatcher clicks "Ask Atlas".
 *
 * @param {Object} opts
 * @param {Object} opts.cell    - the raw cell { target, balance, customerLoadsIncoming, ... }
 * @param {Object} opts.region  - { id, name }
 * @param {Object} opts.day     - { label }
 * @param {Object} opts.status  - { kind, diff } from cellStatus()
 * @param {Object} opts.hero    - { shortCount, committedShort, toProcure } from procurementHero()
 * @param {Object} [opts.rec]   - optional recommendation object (surplus case)
 * @param {(text: string) => void} [opts.onChunk]
 * @param {AbortSignal} [opts.signal]
 */
export async function explainBalanceCell({ cell, region, day, status, hero, rec, onChunk, signal }) {
  const client = getClient();

  const stream = client.messages.stream(
    {
      model: MODEL,
      max_tokens: 300,
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
      system: [
        { type: "text", text: BALANCE_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
      ],
      messages: [{ role: "user", content: buildBalanceMessage({ cell, region, day, status, hero, rec }) }],
    },
    { signal },
  );

  if (onChunk) {
    stream.on("text", (delta) => onChunk(delta));
  }

  const final = await stream.finalMessage();
  const text = final.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
  return { text, usage: final.usage };
}

export function isApiKeyConfigured() {
  return !!import.meta.env.VITE_ANTHROPIC_API_KEY;
}
