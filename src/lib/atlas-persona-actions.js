// Atlas-driven action cards for the Command Center Overall — Executive and
// CSR persona variants. Mirrors atlas-commitment-actions.js conventions:
// Opus model, structured-output schema, ephemeral system-prompt caching,
// graceful mock fallback when VITE_ANTHROPIC_API_KEY is absent.

import Anthropic from "@anthropic-ai/sdk";
import { CUSTOMER_INSIGHTS } from "../data/customer-insights-data.js";
import { deriveHealth, parseShortDate } from "./commitment-health.js";

const MODEL = "claude-opus-4-7";
const MAX_ACTIONS = 4;
const ICON_VALUES = ["clock", "warn", "doc", "target", "sparkle", "bolt", "users", "contract", "edi", "swap", "bell", "dollar", "shield"];
const TONE_VALUES = ["warning", "danger", "primary", "accent", "neutral", "success"];

let cachedClient = null;
function getClient() {
  if (cachedClient) return cachedClient;
  const apiKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error("Anthropic API key not configured. Add VITE_ANTHROPIC_API_KEY to .env.local and restart.");
    err.code = "MISSING_KEY";
    throw err;
  }
  cachedClient = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  return cachedClient;
}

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
          count: { type: "integer" },
          confidence: { type: "integer" },
        },
        required: ["id", "title", "sub", "cta", "icon", "tone", "count", "confidence"],
      },
    },
  },
  required: ["actions"],
};

const EXECUTIVE_SYSTEM_PROMPT = `You are Atlas, the operations assistant inside Balance — a freight network-management platform. You are briefing a transportation operations EXECUTIVE on what most needs leadership attention this week.

Generate 2–4 outcome-first action cards that surface STRATEGIC moves — revenue protection, renewal pipeline, strategic-account escalations, fleet performance outliers, structural risks to the book. Each card names the WIN in plain language and references the specific customers, contracts, or revenue numbers at stake.

Lead with what an executive should hear about first thing Monday morning. Avoid tactical day-of-shift items (CSRs handle those).

Each card must:
- Have an outcome-oriented title (under 70 chars). Examples:
  • GOOD: "Renew 4 KIMKTN contracts expiring under 70% delivered"
  • GOOD: "Protect $480k of Walmart volume before April RFP"
  • GOOD: "Brief leadership: revenue tracking 8% under quarterly pace"
  • GOOD: "Escalate Kraft Heinz — 3 service incidents this quarter"
  • BAD (vague): "Address contract issues"
  • BAD (mechanism-first): "Renew expiring contracts"
- A one-line sub (under 90 chars) with the specifics — dollar amount, customer, deadline, signal.
- CTA verb of 1–2 words: "Review", "Renew", "Brief", "Escalate", "Approve", etc.
- An integer count (1+) representing how many items the operator would act on.
- One icon: clock, warn, doc, target, sparkle, bolt, users, contract, dollar, shield.
- One tone: warning (deadline pressure), danger (already broken), primary (work to complete), accent (proactive), success (positive momentum to lock in).
- Confidence 40–99.

Return at most ${MAX_ACTIONS} cards, most strategic first. Quality over quantity. If the book is healthy and nothing rises above the noise, return fewer cards.`;

const CSR_SYSTEM_PROMPT = `You are Atlas, the operations assistant inside Balance — a freight network-management platform. You are helping a CUSTOMER SERVICE REP work through today's queue.

Generate 2–4 outcome-first action cards for the TACTICAL work that needs to happen in the next few hours: same-day tender acceptance, EDI exceptions, customer callbacks, hot-lane capacity sourcing, reschedules off deficit days. Each card should be something the CSR could plausibly knock out before end of shift.

Lead with what's most time-sensitive. Avoid strategic/leadership-framed items (executives handle those).

Each card must:
- Have an outcome-oriented title (under 70 chars). Examples:
  • GOOD: "Accept 38 same-day tenders across 7 customers"
  • GOOD: "Reschedule 12 loads off Texas-N deficit days"
  • GOOD: "Return Walmart's call on the Knoxville miss"
  • GOOD: "Source spot capacity for CHI→DAL — 16 loads short"
  • BAD (strategic): "Improve customer retention"
  • BAD (mechanism-first): "Process tenders"
- A one-line sub (under 90 chars) with the lane / customer / age signal.
- CTA verb of 1–2 words: "Accept", "Reschedule", "Source", "Return call", "Resolve", etc.
- An integer count (1+) representing how many items the CSR would act on.
- One icon: edi, swap, target, bell, warn, clock, sparkle, bolt, users.
- One tone: warning (time pressure), danger (already overdue/broken), primary (clear-cut work), accent (opportunistic).
- Confidence 40–99.

Return at most ${MAX_ACTIONS} cards, most time-sensitive first. Quality over quantity.`;

function summarizeContractsForExec(contracts) {
  const now = new Date();
  const DAY = 86400000;
  return contracts.slice(0, 30).map((c) => {
    const end = parseShortDate(c.endDate);
    const start = parseShortDate(c.startDate);
    const health = deriveHealth(c, now);
    const target = c.progress?.target || 0;
    const delivered = c.progress?.delivered || 0;
    return {
      contractId: c.contractId,
      customerId: c.customerId,
      endDate: c.endDate,
      daysToExpiry: end ? Math.round((end.getTime() - now.getTime()) / DAY) : null,
      totalCommittedVolume: c.totalCommittedVolume || 0,
      deliveredPct: target > 0 ? Math.round((delivered / target) * 100) : null,
      healthState: health.state,
    };
  });
}

function summarizeCustomersForExec(customerRows) {
  // Aggregate by customer name; only return up to 20 for prompt budget.
  const map = new Map();
  customerRows.forEach((r) => {
    const cur = map.get(r.customerName) || {
      customerName: r.customerName, tier: r.tier, industry: r.industry,
      contracts: 0, revenueMTD: 0, atRisk: 0, breach: 0, onTimeSum: 0, onTimeN: 0, tenders: 0,
    };
    cur.contracts += 1;
    cur.revenueMTD += r.revenueMTD || 0;
    if (r.compliance === "at-risk") cur.atRisk += 1;
    if (r.compliance === "breach") cur.breach += 1;
    if (r.onTime) { cur.onTimeSum += r.onTime; cur.onTimeN += 1; }
    cur.tenders += r.tenders || 0;
    map.set(r.customerName, cur);
  });
  return Array.from(map.values())
    .map((c) => ({
      customerName: c.customerName, tier: c.tier, industry: c.industry,
      contracts: c.contracts,
      revenueMTD: c.revenueMTD,
      atRisk: c.atRisk,
      breach: c.breach,
      onTimePct: c.onTimeN > 0 ? Math.round(c.onTimeSum / c.onTimeN) : null,
      tenders: c.tenders,
    }))
    .sort((a, b) => b.revenueMTD - a.revenueMTD)
    .slice(0, 20);
}

function summarizeCommsRecent(customerRows, days = 14) {
  const cutoff = Date.parse("2026-05-16T09:42:00Z") - days * 86400000;
  const out = [];
  const seenCustomers = new Set();
  customerRows.forEach((r) => {
    if (seenCustomers.has(r.customerName)) return;
    seenCustomers.add(r.customerName);
    const key = String(r.customerId || "").split("_")[0];
    const block = CUSTOMER_INSIGHTS.byCustomer?.[key];
    if (!block) return;
    const recent = block.interactions.filter((i) => Date.parse(i.ts) >= cutoff).slice(0, 5);
    if (!recent.length) return;
    out.push({
      customerName: r.customerName,
      interactions: recent.map((i) => ({
        kind: i.kind,
        direction: i.direction,
        sentiment: i.sentiment,
        topics: i.topics,
        subject: i.subject,
        daysAgo: Math.round((Date.parse("2026-05-16T09:42:00Z") - Date.parse(i.ts)) / 86400000),
      })),
    });
  });
  return out;
}

function summarizeTendersForCSR(customerRows) {
  // Same-day tender queue and exceptions, summarized per customer.
  const out = [];
  customerRows.forEach((r) => {
    const sameDay = r.tenderList.filter((t) => t.pickupDay === 0);
    const exceptions = r.tenderList.filter((t) => t.matchScore < 70);
    if (sameDay.length === 0 && exceptions.length === 0) return;
    out.push({
      customerName: r.customerName,
      tier: r.tier,
      sameDay: sameDay.length,
      exceptions: exceptions.length,
      sampleTenders: sameDay.slice(0, 3).map((t) => ({
        origin: t.origin, destination: t.destination, rate: t.rate,
        matchScore: t.matchScore, receivedMinsAgo: t.receivedMinsAgo,
      })),
    });
  });
  return out
    .sort((a, b) => (b.sameDay + b.exceptions) - (a.sameDay + a.exceptions))
    .slice(0, 12);
}

function summarizeDeficitLanesForCSR(networkData, scopedRegionIds) {
  // Worst-N deficit cells in scope — these are the "source spot capacity" candidates.
  const cells = [];
  const regionSet = new Set(scopedRegionIds);
  (networkData.regions || []).forEach((r) => {
    if (!regionSet.has(r.id)) return;
    (networkData.days || []).forEach((d, di) => {
      const c = networkData.cells[r.id]?.[di];
      if (!c) return;
      const short = c.target - c.balance;
      if (short > 0) {
        cells.push({
          region: r.name || r.code || r.id,
          day: d.label || d.full || `Day ${di + 1}`,
          target: c.target,
          balance: c.balance,
          short,
        });
      }
    });
  });
  return cells.sort((a, b) => b.short - a.short).slice(0, 8);
}

function coerceActions(raw) {
  const out = [];
  (raw?.actions || []).forEach((a, i) => {
    const count = Math.max(0, Math.round(Number(a.count) || 0));
    if (count === 0) return;
    out.push({
      id: a.id || `persona-action-${i + 1}`,
      title: String(a.title || "Untitled action").slice(0, 100),
      sub: String(a.sub || "").slice(0, 160),
      cta: String(a.cta || "Review").slice(0, 24),
      icon: ICON_VALUES.includes(a.icon) ? a.icon : "target",
      tone: TONE_VALUES.includes(a.tone) ? a.tone : "primary",
      count,
      confidence: Math.max(0, Math.min(99, Math.round(Number(a.confidence) || 60))),
    });
  });
  return out.slice(0, MAX_ACTIONS);
}

function buildExecutiveUserMessage({ contracts, customerRows, networkStats, focusSeed }) {
  const customers = summarizeCustomersForExec(customerRows);
  const contractDigest = summarizeContractsForExec(contracts);
  const comms = summarizeCommsRecent(customerRows, 21);
  const totalRevenue = customers.reduce((s, c) => s + (c.revenueMTD || 0), 0);
  const strategic = customers.filter((c) => c.tier === "Strategic");
  const strategicAtRisk = strategic.filter((c) => c.atRisk + c.breach > 0);
  return [
    `Portfolio snapshot:`,
    `- Network on-plan: ${networkStats.onPlanPct}% (${networkStats.onPlanCells} of ${networkStats.totalCells} region-days)`,
    `- Revenue MTD across book: $${Math.round(totalRevenue).toLocaleString()}`,
    `- Strategic accounts: ${strategic.length} (${strategicAtRisk.length} at risk)`,
    `- Total contracts: ${contracts.length}`,
    ``,
    `Customer book (top 20 by revenue MTD):`,
    "```json",
    JSON.stringify(customers, null, 2),
    "```",
    ``,
    `Contracts digest (up to 30):`,
    "```json",
    JSON.stringify(contractDigest, null, 2),
    "```",
    ``,
    `Recent customer communications (last 21d, top per-customer):`,
    "```json",
    JSON.stringify(comms, null, 2),
    "```",
    ``,
    `This refresh seed: ${focusSeed}. Vary which signal you lead with from refresh to refresh.`,
    ``,
    `Propose 2-4 strategic action cards per the system prompt. Return JSON matching the schema.`,
  ].join("\n");
}

function buildCSRUserMessage({ customerRows, networkData, scopedRegionIds, focusSeed }) {
  const tenderQueue = summarizeTendersForCSR(customerRows);
  const deficitLanes = summarizeDeficitLanesForCSR(networkData, scopedRegionIds);
  const comms = summarizeCommsRecent(customerRows, 3);
  const totalSameDay = tenderQueue.reduce((s, c) => s + c.sameDay, 0);
  const totalExceptions = tenderQueue.reduce((s, c) => s + c.exceptions, 0);
  return [
    `Today's queue snapshot:`,
    `- Same-day tenders pending: ${totalSameDay} across ${tenderQueue.length} customers`,
    `- EDI exceptions (match < 70): ${totalExceptions}`,
    `- Deficit region-days in scope: ${deficitLanes.length}`,
    ``,
    `Tender queue (top 12 customers by activity):`,
    "```json",
    JSON.stringify(tenderQueue, null, 2),
    "```",
    ``,
    `Worst deficit region-days (sourcing candidates):`,
    "```json",
    JSON.stringify(deficitLanes, null, 2),
    "```",
    ``,
    `Recent customer communications (last 3 days — incoming complaints, callbacks):`,
    "```json",
    JSON.stringify(comms, null, 2),
    "```",
    ``,
    `Refresh seed: ${focusSeed}. Vary lead signal across refreshes.`,
    ``,
    `Propose 2-4 tactical action cards per the system prompt. Return JSON matching the schema.`,
  ].join("\n");
}

export async function generatePersonaActions({
  persona, customerRows, contracts, networkData, scopedRegionIds, networkStats,
  focusSeed = 0, signal,
}) {
  const client = getClient();
  let systemPrompt, userMessage;
  if (persona === "executive") {
    systemPrompt = EXECUTIVE_SYSTEM_PROMPT;
    userMessage = buildExecutiveUserMessage({ contracts, customerRows, networkStats, focusSeed });
  } else {
    systemPrompt = CSR_SYSTEM_PROMPT;
    userMessage = buildCSRUserMessage({ customerRows, networkData, scopedRegionIds, focusSeed });
  }

  const response = await client.messages.create(
    {
      model: MODEL,
      max_tokens: 1600,
      system: [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }],
      output_config: { format: { type: "json_schema", schema: ACTIONS_SCHEMA } },
      messages: [{ role: "user", content: userMessage }],
    },
    { signal },
  );

  const textBlock = response.content.find((b) => b.type === "text");
  let parsed = { actions: [] };
  try { parsed = JSON.parse(textBlock?.text || "{}"); } catch (_) { /* ignore */ }
  return { actions: coerceActions(parsed), usage: response.usage };
}

export function mockPersonaActions({ persona, fallbackCards }) {
  // The caller passes the deterministic builder output as fallbackCards; we
  // pass it through here. Lets the same card shape be used whether Atlas is
  // available or not, without duplicating the deterministic logic.
  void persona;
  return (fallbackCards || []).filter((c) => c.count > 0).slice(0, MAX_ACTIONS).map((c, i) => ({
    ...c,
    id: c.id || `persona-mock-${i + 1}`,
    confidence: 60,
  }));
}
