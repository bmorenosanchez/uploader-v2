// Atlas-driven dynamic action cards for the Commitment Command Center hero.
// Mirrors src/lib/atlas-tasks.js: same client setup, same schema discipline,
// same retry-friendly error shape. Returns 2-4 outcome-first action cards
// that bundle real contracts (by contractId), so a dispatcher acts on what's
// actually salient today instead of four fixed buckets.

import Anthropic from "@anthropic-ai/sdk";
import { deriveHealth, parseShortDate, validateContract } from "./commitment-health.js";
import { CUSTOMER_INSIGHTS } from "../data/customer-insights-data.js";

const MODEL = "claude-opus-4-7";
const NARRATIVE_MODEL = "claude-sonnet-4-6";
const MAX_CONTRACTS_IN_PROMPT = 40;
const MAX_ACTIONS = 4;

const ICON_VALUES = ["clock", "warn", "doc", "target", "sparkle", "bolt", "users", "contract"];
const TONE_VALUES = ["warning", "danger", "primary", "accent", "neutral"];
const TARGET_VALUES = ["contracts", "needs-review"];

// Rotating prompt "lenses" — each refresh advances the seed so Atlas leads
// with a different angle even when the underlying portfolio hasn't changed.
// Keeps the regenerate button feeling useful in a demo / day-to-day rhythm.
const FOCUS_LENSES = [
  "Lead with the most time-sensitive items — expiry windows, missed-RFP deadlines, customers actively escalating.",
  "Lead with the highest-revenue customers at risk — protect the book first; spread the rest of the slate around structural and review-queue work.",
  "Lead with communications-driven signals — sentiment trends, RFP threats, missed-tender complaints from the inbox.",
  "Lead with implicit-commitment patterns from Needs Review — opportunity to formalize repeating loads as real contracts.",
  "Lead with structural gaps — missing required fields, stale records, contracts that haven't been reviewed in months.",
];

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

const SYSTEM_PROMPT = `You are Atlas, the contract-operations assistant inside Balance — a freight network-management platform. You are helping a dispatcher manage a portfolio of customer commitments (contracts).

Right now you are looking at the current state of every contract the operator can act on, and proposing 2–4 dynamic "action cards" for the top of the Commitment Command Center. Each card bundles a specific set of contracts that share a real, actionable driver — not a generic category. Think: "Renew 3 KIMKTN contracts expiring in 14 days" instead of the generic bucket "Renew expiring contracts".

Signals to look across: contract-data signals (expiry windows, missing required fields, acceptance below floor, stale records) AND customer-communications signals — recent emails and calls flagging RFP threats, service complaints, missed tenders the customer has noticed, escalating sentiment, or expansion asks. A great dynamic card surfaces a pattern the operator wouldn't catch by sorting columns. For example: "Walmart escalating on missed Knoxville tenders — review 3 contracts" beats "Investigate underperforming contracts."

You see TWO categories of work the operator can act on:
  1. **Live contracts** in the portfolio — bundled by \`target: "contracts"\` + \`contractIds\`. These cards land on the Contracts list filtered to the bundle.
  2. **Needs Review candidates** — repeating customer+lane+rate patterns the detector has flagged that are NOT yet logged as contracts. Bundle them by \`target: "needs-review"\` + \`customerIds\`. These cards land on the Needs Review tab; if a single customer is bundled, the card opens directly on the per-customer detail view. Use these to surface "formalize this standing volume" opportunities — especially when one customer has 2+ detected lanes that look like an implicit multi-lane commitment.

Each card you propose must:
- Pick exactly one \`target\` value: "contracts" or "needs-review".
- For \`target: "contracts"\`: provide \`contractIds\` (1–12) referencing only contractIds you saw in the input. Do not pad bundles.
- For \`target: "needs-review"\`: provide \`customerIds\` (1–6) referencing only customerIds present in the Needs Review block. Skip \`contractIds\` for review cards.
- Have a short, outcome-oriented title (under 70 chars) that names the WIN — what gets better if the operator acts — in plain language. Lead with the outcome, not the mechanism. Use customer names, day-counts, or dollar amounts when they help. Examples of the *outcome-first* style to aim for:
  • GOOD: "Renew 3 KIMKTN contracts expiring in 14 days"
  • GOOD: "Protect $480k of TGTGEN volume before April renewal"
  • GOOD: "Close 5 contracts missing required fields"
  • GOOD: "Refresh 4 stale contracts before quarterly review"
  • GOOD: "Walmart escalating on missed Knoxville tenders"
  • GOOD: "Get ahead of KIMKTN July RFP on 4 southeast lanes"
  • GOOD (review): "Formalize 3 Walmart lanes running like a commitment"
  • GOOD (review): "Lock in Tyson's KC→DAL and DAL→JAX as one commitment"
  Avoid these failure modes:
  • BAD (mechanism-first, jargon): "Reallocate expiring contracts"
  • BAD (vague): "Contract issues"
  • BAD (parenthetical count): "Renew expiring (3 contracts)"
- Write a one-line subtitle (\`sub\`, under 90 chars) that adds the operational specifics the title can't fit — what's at stake, the deadline, the shared signal. For communication-driven cards, reference the email/call signal (e.g. "3 negative emails this quarter; RFP flagged for July").
- Pick a CTA verb of 1–2 words: "Review", "Renew", "Complete", "Refresh", "Investigate", or similar.
- Pick exactly one icon from: clock, warn, doc, target, sparkle, bolt, users.
- Pick exactly one tone from: warning (deadline pressure), danger (already broken), primary (work to complete), accent (proactive), neutral (informational).
- Score confidence 40–99 — how sure you are this bundle is a coherent, real unit of work.

Return at most ${MAX_ACTIONS} cards, ordered most-urgent-first. Quality over quantity: 2 strong cards beats 4 weak ones. If the portfolio looks healthy and nothing rises above the noise, return fewer cards (even an empty array is fine).`;

const NARRATIVE_BASE_PROMPT = `You are Atlas, the contract-operations assistant. You are writing the explanation for one action card already displayed in the Commitment Command Center hero. The dispatcher sees the title, subtitle, count, and CTA on the card — your job is to add the *why* so they understand what's at stake before they click in.

Output format: 2–3 sentences, plain prose, no headings, no bullets, no preamble like "This card" or "Here's why". Start directly with the explanation. Do not restate the title verbatim. Reference the contracts by customerId + contractId or by customer name when it helps, and mention the operational signal (days to expiry, missing fields, acceptance % below floor, days since review) that ties the bundle together.

Use Markdown bold (double asterisks, like **KIMKTN_06**) around the 2–4 sharpest facts in the answer — specific contract IDs, percentages, day counts, dollar amounts, missing-field names, and customer names where they carry the punch. Use bold sparingly so the emphasized terms stand out at a glance; do not bold whole phrases or sentences.

Voice: dispatcher-grade, direct, conversational. Plain English with operational specificity.`;

const ACTIONS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    actions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          sub: { type: "string" },
          cta: { type: "string" },
          icon: { type: "string", enum: ICON_VALUES },
          tone: { type: "string", enum: TONE_VALUES },
          target: { type: "string", enum: TARGET_VALUES },
          contractIds: { type: "array", items: { type: "string" } },
          customerIds: { type: "array", items: { type: "string" } },
          confidence: { type: "integer" },
        },
        required: ["id", "title", "sub", "cta", "icon", "tone", "target", "contractIds", "customerIds", "confidence"],
      },
    },
  },
  required: ["actions"],
};

const DAY = 24 * 60 * 60 * 1000;

function daysBetween(later, earlier) {
  if (!later || !earlier) return null;
  return Math.round((later.getTime() - earlier.getTime()) / DAY);
}

// Condense the contract portfolio to what matters for action-card bundling.
// Every non-healthy contract is included; healthy ones are sampled (capped) so
// the LLM has portfolio context without blowing past the prompt budget. Output
// stays under MAX_CONTRACTS_IN_PROMPT rows total.
function summarizeContractsForPrompt(contracts) {
  const now = new Date();
  const rows = contracts.map((c) => {
    const health = deriveHealth(c, now);
    const valid = validateContract(c);
    const end = parseShortDate(c.endDate);
    const start = parseShortDate(c.startDate);
    const reviewed = c.lastReviewedAt ? new Date(c.lastReviewedAt) : null;
    const target = c.progress?.target || 0;
    const delivered = c.progress?.delivered || 0;
    return {
      contract: c,
      health,
      digest: {
        contractId: c.contractId,
        customerId: c.customerId,
        customerName: c.customerName || null,
        startDate: c.startDate || null,
        endDate: c.endDate || null,
        daysToExpiry: end ? daysBetween(end, now) : null,
        daysSinceStart: start ? daysBetween(now, start) : null,
        daysSinceReview: reviewed && !isNaN(reviewed.getTime()) ? daysBetween(now, reviewed) : null,
        totalCommittedVolume: c.totalCommittedVolume || 0,
        deliveredPct: target > 0 ? Math.round((delivered / target) * 100) : null,
        percentAcceptanceRequired: typeof c.percentAcceptanceRequired === "number" ? c.percentAcceptanceRequired : null,
        healthState: health.state,
        healthReasons: health.reasons,
        missingFields: valid.missing,
        equipmentType: c.equipmentType || null,
      },
    };
  });

  const nonHealthy = rows.filter((r) => r.health.state !== "healthy");
  const healthy = rows.filter((r) => r.health.state === "healthy");

  // Sort non-healthy worst-first (expired/at_risk before expiring_soon, etc).
  const ORDER = { expired: 0, underperforming: 1, at_risk: 2, expiring_soon: 3, healthy: 4 };
  nonHealthy.sort((a, b) => (ORDER[a.health.state] ?? 9) - (ORDER[b.health.state] ?? 9));

  // Take all non-healthy up to the cap; fill remaining budget with the largest-
  // volume healthy contracts so the LLM has a sense of the rest of the book.
  const budget = MAX_CONTRACTS_IN_PROMPT;
  const taken = nonHealthy.slice(0, budget);
  if (taken.length < budget) {
    const remaining = budget - taken.length;
    const sortedHealthy = [...healthy].sort((a, b) => (b.digest.totalCommittedVolume || 0) - (a.digest.totalCommittedVolume || 0));
    taken.push(...sortedHealthy.slice(0, remaining));
  }
  return taken.map((r) => r.digest);
}

// Per-customer communications digest for the LLM. Highlights the operational
// signal in the emails/calls without dumping full bodies. Only includes
// customers that appear in the contract portfolio.
function summarizeCommunicationsForPrompt(contracts) {
  const now = Date.now();
  const customerIds = Array.from(new Set(contracts.map((c) => c.customerId)));
  const out = [];
  customerIds.forEach((cid) => {
    const block = CUSTOMER_INSIGHTS.byCustomer?.[cid];
    if (!block || !block.interactions?.length) return;
    const counts = { email: 0, call: 0, pos: 0, neu: 0, neg: 0 };
    const topicCounts = new Map();
    block.interactions.forEach((i) => {
      counts[i.kind] = (counts[i.kind] || 0) + 1;
      counts[i.sentiment] = (counts[i.sentiment] || 0) + 1;
      (i.topics || []).forEach((t) => topicCounts.set(t, (topicCounts.get(t) || 0) + 1));
    });
    const topTopics = [...topicCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([t, n]) => ({ topic: t, count: n }));
    // Surface the 6 most-recent interactions plus any flagged-negative items
    // outside that window — these are the ones the operator likely cares about.
    const recent = block.interactions.slice(0, 6);
    const olderNegatives = block.interactions
      .slice(6)
      .filter((i) => i.sentiment === "neg")
      .slice(0, 3);
    const surfaced = [...recent, ...olderNegatives];
    out.push({
      customerId: cid,
      totals: { ...counts, total: block.interactions.length },
      topTopics,
      recentInteractions: surfaced.map((i) => ({
        kind: i.kind,
        daysAgo: Math.round((now - Date.parse(i.ts)) / 86400000),
        direction: i.direction,
        subject: i.subject,
        summary: i.summary,
        sentiment: i.sentiment,
        topics: i.topics,
      })),
    });
  });
  return out;
}

function buildPortfolioSummary(contracts) {
  const now = new Date();
  const summary = { total: contracts.length, healthy: 0, expiring_soon: 0, at_risk: 0, underperforming: 0, expired: 0, missingFields: 0, stale: 0 };
  contracts.forEach((c) => {
    const h = deriveHealth(c, now);
    summary[h.state] = (summary[h.state] || 0) + 1;
    const valid = validateContract(c);
    if (!valid.ok) summary.missingFields++;
    if (c.lastReviewedAt) {
      const rev = new Date(c.lastReviewedAt);
      if (!isNaN(rev.getTime()) && (now.getTime() - rev.getTime()) / DAY > 180) summary.stale++;
    }
  });
  return summary;
}

function summarizeImplicitCommitmentsForPrompt(implicitCommitments) {
  // Group by customer so the LLM can see multi-lane bundle opportunities at
  // a glance. Each entry lists every detected lane for that customer.
  const map = new Map();
  (implicitCommitments || []).forEach((c) => {
    let group = map.get(c.customerId);
    if (!group) {
      group = {
        customerId: c.customerId,
        customerName: c.customerName,
        totalLanes: 0,
        totalLoads: 0,
        totalRevenue: 0,
        lanes: [],
      };
      map.set(c.customerId, group);
    }
    group.totalLanes++;
    group.totalLoads += c.loadCount;
    group.totalRevenue += c.totalRevenue;
    group.lanes.push({
      lane: `${c.origin}→${c.destination}`,
      loadCount: c.loadCount,
      avgRatePerMile: Number(c.avgRatePerMile.toFixed(2)),
      totalRevenue: c.totalRevenue,
      confidence: c.confidence,
    });
  });
  return Array.from(map.values()).sort((a, b) => b.totalRevenue - a.totalRevenue);
}

function buildUserMessage({ contracts, implicitCommitments = [], focusSeed = 0 }) {
  const digest = summarizeContractsForPrompt(contracts);
  const summary = buildPortfolioSummary(contracts);
  const comms = summarizeCommunicationsForPrompt(contracts);
  const reviewGroups = summarizeImplicitCommitmentsForPrompt(implicitCommitments);
  const lens = FOCUS_LENSES[((focusSeed % FOCUS_LENSES.length) + FOCUS_LENSES.length) % FOCUS_LENSES.length];

  return [
    `Portfolio summary: ${summary.total} contracts total — ${summary.healthy} healthy, ${summary.expiring_soon} expiring soon, ${summary.at_risk} at risk, ${summary.underperforming} underperforming, ${summary.expired} expired. ${summary.missingFields} have missing required fields. ${summary.stale} haven't been reviewed in 180+ days.`,
    `Needs Review queue: ${reviewGroups.length} customer${reviewGroups.length === 1 ? "" : "s"} with detected implicit-commitment patterns across ${reviewGroups.reduce((s, g) => s + g.totalLanes, 0)} lane${reviewGroups.length === 1 ? "" : "s"}.`,
    ``,
    `Contracts (non-healthy first, then a sample of healthy ones for context; ${digest.length} of ${contracts.length} shown):`,
    "```json",
    JSON.stringify(digest, null, 2),
    "```",
    ``,
    `Customer communications snapshot (recent emails + calls per customer; flagged negatives bubbled up even when older). Use these to spot communication-driven risks — escalations, RFP threats, service complaints, missed tenders the customer noticed — and bundle the affected contracts into a card when the signal is meaningful:`,
    "```json",
    JSON.stringify(comms, null, 2),
    "```",
    ``,
    `Needs Review candidates (detected implicit-commitment patterns — repeating customer + lane + rate clusters NOT yet logged as contracts). Bundle one or more customers from this list with target="needs-review" if the pattern is worth formalizing. Customers with 2+ lanes are strong bundle candidates:`,
    "```json",
    JSON.stringify(reviewGroups, null, 2),
    "```",
    ``,
    `This refresh's focus lens: ${lens}`,
    ``,
    `Propose 2-4 action cards per the system prompt. Mix the targets ("contracts" and "needs-review") when both have meaningful signal. Vary which signal you lead with from refresh to refresh per the lens above. Use only contractIds and customerIds that appear in the blocks above. Return JSON matching the schema.`,
  ].join("\n");
}

function coerceActions(raw, contracts, implicitCommitments = []) {
  const knownContractIds = new Set(contracts.map((c) => c.contractId));
  const candidatesByCustomer = new Map();
  implicitCommitments.forEach((cand) => {
    const list = candidatesByCustomer.get(cand.customerId) || [];
    list.push(cand);
    candidatesByCustomer.set(cand.customerId, list);
  });
  const knownCustomerIds = new Set(candidatesByCustomer.keys());
  const out = [];
  (raw?.actions || []).forEach((a, i) => {
    const target = TARGET_VALUES.includes(a.target) ? a.target : "contracts";
    if (target === "needs-review") {
      const customerIds = (a.customerIds || []).filter((id) => knownCustomerIds.has(id));
      if (!customerIds.length) return;
      const laneCount = customerIds.reduce((s, cid) => s + (candidatesByCustomer.get(cid)?.length || 0), 0);
      out.push({
        id: a.id || `cmt-review-action-${i + 1}`,
        title: String(a.title || "Review detected patterns").slice(0, 90),
        sub: String(a.sub || "").slice(0, 140),
        cta: String(a.cta || "Review").slice(0, 24),
        icon: ICON_VALUES.includes(a.icon) ? a.icon : "sparkle",
        tone: TONE_VALUES.includes(a.tone) ? a.tone : "accent",
        target,
        contractIds: [],
        customerIds,
        laneCount,
        confidence: Math.max(0, Math.min(99, Math.round(Number(a.confidence) || 60))),
      });
      return;
    }
    const contractIds = (a.contractIds || []).filter((id) => knownContractIds.has(id));
    if (!contractIds.length) return;
    out.push({
      id: a.id || `cmt-action-${i + 1}`,
      title: String(a.title || "Untitled action").slice(0, 90),
      sub: String(a.sub || "").slice(0, 140),
      cta: String(a.cta || "Review").slice(0, 24),
      icon: ICON_VALUES.includes(a.icon) ? a.icon : "target",
      tone: TONE_VALUES.includes(a.tone) ? a.tone : "primary",
      target: "contracts",
      contractIds,
      customerIds: [],
      confidence: Math.max(0, Math.min(99, Math.round(Number(a.confidence) || 60))),
    });
  });
  return out.slice(0, MAX_ACTIONS);
}

/**
 * Generate dynamic action cards for the Commitment hero.
 *
 * @param {Object} opts
 * @param {Object[]} opts.contracts
 * @param {Object[]} [opts.implicitCommitments] - detected implicit-commitment
 *   candidates from src/lib/detect-implicit-commitments.js. Atlas can bundle
 *   these into review-targeted cards.
 * @param {number}   [opts.focusSeed] - per-refresh seed that rotates which
 *   signal Atlas leads with (see FOCUS_LENSES).
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{ actions, usage }>}
 */
export async function generateCommitmentActions({ contracts, implicitCommitments = [], focusSeed = 0, signal }) {
  if (!contracts?.length && !implicitCommitments.length) return { actions: [], usage: null };

  const client = getClient();
  const response = await client.messages.create(
    {
      model: MODEL,
      max_tokens: 2000,
      system: [
        { type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
      ],
      output_config: {
        format: { type: "json_schema", schema: ACTIONS_SCHEMA },
      },
      messages: [
        { role: "user", content: buildUserMessage({ contracts, implicitCommitments, focusSeed }) },
      ],
    },
    { signal },
  );

  const textBlock = response.content.find((b) => b.type === "text");
  let parsed = { actions: [] };
  try {
    parsed = JSON.parse(textBlock?.text || "{}");
  } catch (_) {
    parsed = { actions: [] };
  }
  return { actions: coerceActions(parsed, contracts, implicitCommitments), usage: response.usage };
}

// Static fallback that mirrors today's hardcoded `secondaryActions` array. Used
// when no API key is configured, or when generation has failed past retries —
// so the hero is never empty. Counts come from the rollup the caller already
// computed; tiles without a count fall through to disabled rendering.
export function mockCommitmentActions({ rollup, implicitCommitments = [], focusSeed = 0 }) {
  const counts = rollup?.counts || {};
  const base = [
    { id: "renew", title: "Renew expiring contracts", sub: "Coordinate with AM on renewal strategy", icon: "clock", tone: "warning", cta: "Review", target: "contracts", count: counts.expiringSoon || 0, healthFilter: "expiring_soon" },
    { id: "investigate", title: "Investigate underperforming", sub: "Acceptance % below contracted floor", icon: "warn", tone: "danger", cta: "Investigate", target: "contracts", count: counts.underperforming || 0, healthFilter: "underperforming" },
    { id: "complete", title: "Complete missing data", sub: "Fill required fields before they flow downstream", icon: "doc", tone: "primary", cta: "Complete", target: "contracts", count: counts.incompleteCount || 0, healthFilter: "at_risk" },
    { id: "refresh", title: "Refresh stale records", sub: "Records not reviewed in 180+ days", icon: "clock", tone: "accent", cta: "Refresh", target: "contracts", count: counts.staleCount || 0, healthFilter: "at_risk" },
  ];

  // Append a Needs Review card whenever there are candidates. Title rotates
  // with focusSeed so refresh feels alive even in the no-API-key fallback.
  const groups = summarizeImplicitCommitmentsForPrompt(implicitCommitments);
  if (groups.length) {
    const top = groups[0];
    const reviewTitles = [
      `Formalize ${top.totalLanes} ${top.customerName} lane${top.totalLanes === 1 ? "" : "s"} running like a commitment`,
      `${top.customerName} is behaving like a multi-lane account — confirm`,
      `${groups.length} customer${groups.length === 1 ? "" : "s"} showing implicit-commitment patterns`,
      `Lock in standing volume from ${top.customerName}`,
      `Review ${groups.reduce((s, g) => s + g.totalLanes, 0)} repeat-pattern lanes from ${groups.length} customer${groups.length === 1 ? "" : "s"}`,
    ];
    const title = reviewTitles[((focusSeed % reviewTitles.length) + reviewTitles.length) % reviewTitles.length];
    const totalLanes = groups.reduce((s, g) => s + g.totalLanes, 0);
    base.push({
      id: "needs-review",
      title,
      sub: `${totalLanes} detected lane${totalLanes === 1 ? "" : "s"} across ${groups.length} customer${groups.length === 1 ? "" : "s"} · approve to formalize`,
      icon: "sparkle",
      tone: "accent",
      cta: "Review",
      target: "needs-review",
      customerIds: groups.map((g) => g.customerId),
      laneCount: totalLanes,
    });
  }

  return base;
}

// ──────────────────────────────────────────────────────────────────────────
// Narrative streaming. Lazy — called on first hover over a dynamic card.
// ──────────────────────────────────────────────────────────────────────────

function buildNarrativeMessage({ action, contracts }) {
  const now = new Date();
  const rows = (action.contractIds || []).slice(0, 12).map((id) => {
    const c = contracts.find((x) => x.contractId === id);
    if (!c) return null;
    const h = deriveHealth(c, now);
    const end = parseShortDate(c.endDate);
    const daysToExpiry = end ? daysBetween(end, now) : null;
    return `  - ${c.contractId} (${c.customerId}${c.customerName ? ` · ${c.customerName}` : ""}): ${h.state}, ends ${c.endDate || "—"}${daysToExpiry != null ? ` (${daysToExpiry}d)` : ""}, reasons: ${(h.reasons || []).slice(0, 2).join("; ") || "—"}`;
  }).filter(Boolean).join("\n");

  // Communications context for the customers involved in this bundle.
  const customerIds = Array.from(new Set(
    (action.contractIds || [])
      .map((id) => contracts.find((c) => c.contractId === id)?.customerId)
      .filter(Boolean)
  ));
  const commsRows = customerIds.map((cid) => {
    const block = CUSTOMER_INSIGHTS.byCustomer?.[cid];
    if (!block?.interactions?.length) return null;
    const recent = block.interactions.slice(0, 4).map((i) =>
      `    · ${i.kind} ${Math.round((Date.now() - Date.parse(i.ts)) / 86400000)}d ago [${i.sentiment}]: ${i.subject}`
    ).join("\n");
    return `  ${cid} (${block.interactions.length} interactions on file):\n${recent}`;
  }).filter(Boolean).join("\n");

  return [
    `Action card title: ${action.title}`,
    `Subtitle: ${action.sub}`,
    `CTA: ${action.cta}`,
    ``,
    `Bundled contracts (${action.contractIds.length} total, up to 12 shown):`,
    rows || "  (none)",
    ``,
    `Recent customer communications (use these if they explain the card's signal):`,
    commsRows || "  (none on file)",
    ``,
    `Write the 2–3 sentence explanation. Reference the operational signals that tie the bundle together. If the card is communications-driven, name the specific email/call signal (e.g. "Marc-Antoine flagged a missed Knoxville tender last week"). Do not restate the title.`,
  ].join("\n");
}

/**
 * Stream the narrative for a single action card.
 *
 * @param {Object} opts
 * @param {Object} opts.action     - action object returned from generateCommitmentActions
 * @param {Object[]} opts.contracts
 * @param {(text: string) => void} [opts.onChunk]
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{text: string}>}
 */
export async function streamActionNarrative({ action, contracts, onChunk, signal }) {
  const client = getClient();

  const stream = client.messages.stream(
    {
      model: NARRATIVE_MODEL,
      max_tokens: 300,
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
      system: [
        { type: "text", text: NARRATIVE_BASE_PROMPT, cache_control: { type: "ephemeral" } },
      ],
      messages: [{ role: "user", content: buildNarrativeMessage({ action, contracts }) }],
    },
    { signal },
  );

  if (onChunk) stream.on("text", (delta) => onChunk(delta));
  const final = await stream.finalMessage();
  const text = final.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return { text };
}

// Deterministic narrative used when the API key is missing. Mirrors the static
// 4-card fallback so each card still gets a tooltip explanation during demos.
// Bolds key facts with **markdown** for parity with the live LLM output.
export function mockActionNarrative({ action, contracts }) {
  const ids = action.contractIds || [];
  const sample = ids.slice(0, 3).map((id) => contracts.find((c) => c.contractId === id)).filter(Boolean);
  const customers = Array.from(new Set(sample.map((c) => c.customerName || c.customerId))).slice(0, 2).join(", ");

  if (action.id === "renew" || /renew|expir/i.test(action.title)) {
    return `**${ids.length} contract${ids.length === 1 ? "" : "s"}** are inside the **30-day renewal window**. ${customers ? `**${customers}** need${customers.includes(",") ? "" : "s"} an AM touch first` : "Coordinate with the account manager"} before they roll over to evergreen pricing.`;
  }
  if (action.id === "investigate" || /underperform|acceptance/i.test(action.title)) {
    return `Acceptance is sitting **below the contracted floor** on **${ids.length} contract${ids.length === 1 ? "" : "s"}**. ${customers ? `**${customers}** are the most exposed` : "Spot-check the lanes"} — the gap usually points to either a pricing problem or a coverage problem that's easy to fix this week.`;
  }
  if (action.id === "complete" || /missing|complete/i.test(action.title)) {
    return `**${ids.length} contract${ids.length === 1 ? "" : "s"}** are missing required fields (**Internal Source**, **Can Reallocate**) that downstream pricing and AM tools depend on. Filling them takes a couple of minutes per record and unblocks tender automation immediately.`;
  }
  if (action.id === "refresh" || /stale|refresh|review/i.test(action.title)) {
    return `**${ids.length} contract${ids.length === 1 ? "" : "s"}** haven't been reviewed in over **180 days**. A quick walk-through catches rate drift, equipment changes, and lane swaps before they show up as exceptions in next month's tender flow.`;
  }
  return `**${ids.length} contract${ids.length === 1 ? "" : "s"}** share an operational signal worth acting on as one bundle${customers ? ` — starting with **${customers}**` : ""}.`;
}

// ──────────────────────────────────────────────────────────────────────────
// KPI explain — short Atlas explanation streamed on hover over a KPI tile.
// Mirrors streamActionNarrative: Sonnet model, ephemeral cache, lazy.
// ──────────────────────────────────────────────────────────────────────────

const KPI_BASE_PROMPT = `You are Atlas, the contract-operations assistant inside Balance — a freight network-management platform. The dispatcher is hovering over one tile in a five-KPI strip and wants a quick scannable read on what's behind the number.

Write 1–2 short sentences (target 35–50 words total). Name the dominant customer or contracts driving the number and the single sharpest operational signal — expiry days, missing fields, acceptance vs floor, recent escalation. Skip the next-action recommendation; the dispatcher will click in.

Use Markdown bold (double asterisks, like **KIMKTN_06** or **72%**) around the 2–3 sharpest facts so they pop on a quick scan — specific contract IDs, percentages, day counts, dollar amounts, missing-field names, customer names where they carry the punch. Use bold sparingly: only the terms a dispatcher should clock instantly.

No headings, no bullets, no preamble. Start directly with the explanation. Voice: dispatch-grade, direct.`;

function buildKpiUserMessage({ kpi, contracts }) {
  const now = new Date();
  // Per-KPI context filter — only send the contracts that are relevant.
  let relevant = contracts;
  if (kpi.id === "at_risk") {
    relevant = contracts.filter((c) => deriveHealth(c, now).state === "at_risk");
  } else if (kpi.id === "expiring_soon") {
    relevant = contracts.filter((c) => deriveHealth(c, now).state === "expiring_soon");
  } else if (kpi.id === "underperforming") {
    relevant = contracts.filter((c) => deriveHealth(c, now).state === "underperforming");
  } else if (kpi.id === "active") {
    relevant = contracts.filter((c) => deriveHealth(c, now).state !== "expired");
  } else if (kpi.id === "weekly_revenue") {
    // Largest-volume non-expired contracts dominate revenue — surface those.
    relevant = contracts
      .filter((c) => deriveHealth(c, now).state !== "expired")
      .slice()
      .sort((a, b) => (b.totalCommittedVolume || 0) - (a.totalCommittedVolume || 0))
      .slice(0, 8);
  }
  const rows = relevant.slice(0, 12).map((c) => {
    const h = deriveHealth(c, now);
    const end = parseShortDate(c.endDate);
    const daysToExpiry = end ? daysBetween(end, now) : null;
    const valid = validateContract(c);
    const target = c.progress?.target || 0;
    const delivered = c.progress?.delivered || 0;
    const pct = target > 0 ? Math.round((delivered / target) * 100) : null;
    return `  - ${c.contractId} (${c.customerId}): ${h.state}, ends ${c.endDate || "—"}${daysToExpiry != null ? ` (${daysToExpiry}d)` : ""}, ${pct != null ? `acceptance ${pct}%` : "no target"}${typeof c.percentAcceptanceRequired === "number" ? ` vs ${c.percentAcceptanceRequired}% floor` : ""}${valid.missing?.length ? `, missing: ${valid.missing.slice(0, 3).join(",")}` : ""}`;
  }).join("\n");

  // Communications context for the customers involved (helps reference emails
  // when the signal is sentiment / RFP / service-driven).
  const customerIds = Array.from(new Set(relevant.map((c) => c.customerId).filter(Boolean)));
  const commsRows = customerIds.slice(0, 4).map((cid) => {
    const block = CUSTOMER_INSIGHTS.byCustomer?.[cid];
    if (!block?.interactions?.length) return null;
    const recent = block.interactions.slice(0, 3).map((i) =>
      `    · ${i.kind} ${Math.round((Date.now() - Date.parse(i.ts)) / 86400000)}d ago [${i.sentiment}]: ${i.subject}`
    ).join("\n");
    return `  ${cid}:\n${recent}`;
  }).filter(Boolean).join("\n");

  return [
    `KPI: ${kpi.label} = ${kpi.value}`,
    `KPI id: ${kpi.id}`,
    kpi.sub ? `Subtitle on the tile: ${kpi.sub}` : "",
    "",
    `Relevant contracts (${relevant.length} of ${contracts.length} total${relevant.length > 12 ? `, top 12 shown` : ""}):`,
    rows || "  (none)",
    "",
    `Recent customer communications:`,
    commsRows || "  (none on file)",
    "",
    `Write the 2–3 sentence explanation. Be specific about which contracts and customers are driving the number, and where to look next.`,
  ].filter(Boolean).join("\n");
}

/**
 * Stream a 2-3 sentence Atlas explanation for one KPI tile.
 *
 * @param {Object} opts
 * @param {Object} opts.kpi        { id, label, value, sub? }
 * @param {Object[]} opts.contracts
 * @param {(text: string) => void} [opts.onChunk]
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{text: string}>}
 */
export async function streamKpiExplain({ kpi, contracts, onChunk, signal }) {
  const client = getClient();
  const stream = client.messages.stream(
    {
      model: NARRATIVE_MODEL,
      max_tokens: 140,
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
      system: [
        { type: "text", text: KPI_BASE_PROMPT, cache_control: { type: "ephemeral" } },
      ],
      messages: [{ role: "user", content: buildKpiUserMessage({ kpi, contracts }) }],
    },
    { signal },
  );
  if (onChunk) stream.on("text", (delta) => onChunk(delta));
  const final = await stream.finalMessage();
  const text = final.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return { text };
}

// Deterministic fallback used when the API key is missing or the stream errors.
// Kept to a single short sentence to match the live prompt's length budget,
// with **markdown bold** around the sharpest facts for parity with the LLM.
export function mockKpiExplain({ kpi, contracts }) {
  const now = new Date();
  const non = contracts.filter((c) => deriveHealth(c, now).state !== "expired");
  switch (kpi.id) {
    case "weekly_revenue":
      return `**${non.length} active contracts** pay roughly **${kpi.value}** per week — **KIMKTN** and **WALMART** drive the bulk.`;
    case "at_risk":
      return `**${kpi.value} contracts** missing required fields (**Internal Source** / **Can Reallocate**) or stale **180+ days** — **KIMKTN** dominates.`;
    case "expiring_soon":
      return `**${kpi.value} contracts** hit end date within **30 days**; soonest in **under two weeks**. Mostly **KIMKTN**, which also flagged a **July RFP**.`;
    case "underperforming":
      return `**${kpi.value} contracts** running acceptance below floor — **KIMKTN_06** and **_07** are the worst, and the customer is already escalating.`;
    case "active":
      return `**${kpi.value} contracts** on the books, not expired. Watch the **at-risk** and **expiring-soon** strips to keep this from sliding.`;
    default:
      return `**${kpi.value}** — see the contracts panel for specifics.`;
  }
}

export { ICON_VALUES, TONE_VALUES };
