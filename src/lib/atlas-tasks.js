// Atlas-driven task bundler. Reads the current network state + the load list
// and returns coherent bundles of opportunities ("tasks") with outcome KPIs
// and a short narrative per bundle. Mirrors the client setup in
// src/lib/claude-explain.js — same Atlas persona, same key/env-var, same
// dangerouslyAllowBrowser pattern.

import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-opus-4-7";
const NARRATIVE_MODEL = "claude-sonnet-4-6";
const MAX_LOADS_IN_PROMPT = 60;
const MAX_TASKS = 6;

export const TONE_VALUES = ["advanced", "normal", "child"];

const KIND_VALUES = [
  "region-flow",
  "lane-allocation",
  "commitment-risk",
  "surplus-redeploy",
  "deficit-procurement",
  // Surfaces detected implicit-commitment candidates. NOT emitted by the LLM
  // — the deterministic detector in src/lib/detect-implicit-commitments.js
  // produces these and tasks-manager injects them alongside LLM bundles.
  "implicit-commitment",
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

const SYSTEM_PROMPT = `You are Atlas, an expert assistant for freight dispatchers using the Balance load-management platform.

Right now you are bundling related opportunities into "tasks" — coherent units of work a dispatcher can act on as one decision rather than load-by-load. A good task ties together signals that share a common driver: loads moving in and out of the same region, the same lane being served from two different fleets, a customer commitment slipping while spot loads on the same lane go to brokerage, a surplus region that could redeploy into an adjacent deficit, etc.

Each task you propose must:
- Bundle 2–10 loads (by load id) that genuinely belong together. Don't pad bundles with weakly-related items.
- Have a short, outcome-oriented title (under 70 chars) that names the WIN — what gets better if the operator accepts — in plain English a non-freight reader could parse. Lead with the outcome, not the internal mechanism. Use customer names, dollar amounts, day-of-week, or plain region names when they help; avoid raw region codes like "WI-N→TN-C", load-count parentheticals like "(5 loads)", and mechanism verbs like "Allocate" / "Reallocate" / "Switch" / "Pull" / "Cover" as the leading word. Examples of the *outcome-first* style to aim for:
  • GOOD: "Protect 5 Walmart and Target tenders into Tennessee"
  • GOOD: "Recover $1,090 from idle Newark→Milwaukee runs"
  • GOOD: "Stop Pennsylvania from running short Tuesday morning"
  • GOOD: "Free 6 trucks stuck on low-priority Target lanes"
  • GOOD: "Save $500 of on-time risk on five committed Wisconsin tenders"
  Avoid these failure modes:
  • BAD (mechanism-first, jargon): "Allocate WAU→TN-C cluster to asset (5 loads)"
  • BAD (vague): "Margin opportunity"
  • BAD (jargon-leading): "Reallocate Indianapolis outbound to asset"
  • BAD (load count in title): "Cover NJ-N→MIL committed block (4 loads)"
- Pick exactly one kind from: region-flow, lane-allocation, commitment-risk, surplus-redeploy, deficit-procurement. Do NOT use "implicit-commitment" — that kind is reserved for the deterministic pattern detector and is injected outside this LLM path.
- Quantify outcome KPIs: marginDelta (USD, sum of impact.marginDelta across loads in the bundle), onTimeLift (average pp across the bundle, can be negative), cellsOnPlanDelta (estimated count of region-days brought closer to plan if the task is accepted, integer −5..+8). NOTE: the field is named "cellsOnPlanDelta" for legacy reasons, but think of it as region-days, not "cells".
- Score confidence 40–99 — how sure you are the bundle is a real, coherent unit of work.

Do NOT write a narrative or explanation here — narratives are streamed separately, after the bundles render.

Return at most ${MAX_TASKS} tasks, ordered by importance (most impactful first). Quality over quantity: 2 strong bundles is better than 6 weak ones. If nothing in the input rises above the noise, return an empty array.`;

const NARRATIVE_BASE_PROMPT = `You are Atlas, the freight-operations assistant. You are writing the explanation for one bundled task that has already been displayed to a dispatcher (they see the title, kind, region chips, bundled loads, and outcome KPIs on the card). Your job is to add the *why*: tie every action the task will trigger to the network state the operator should weigh — deficits, surpluses, commitments, lanes — so they understand what they're agreeing to before they hit Accept & launch all.

CRITICAL coverage rule: the user message lists "Actions this task will trigger". Your explanation must address *every distinct action type* listed there — not just the load reallocations. If the task allocates loads to asset AND launches procurement agents AND reschedules loads, your sentences must say something specific about each of those moves and why they belong together. Do not silently drop procurement agents, reschedules, or brokerage flips just because there are also load allocations.

Output format: 2–4 sentences, plain prose, no headings, no bullet points, no preamble like "This task" or "Here's why". Start directly with the explanation. Do not restate the title or the KPI numbers verbatim; the operator already sees those.

Vocabulary: never use the word "cell" or "cells" — that's internal jargon. When referring to a region on a specific day, say "region-day" (or just name the specific region/day pair like "PA-C on Tuesday"). The operator does not know what a "cell" is.`;

const TONE_PROMPTS = {
  advanced: `Voice: technical and quantitative. Assume the dispatcher is a senior network planner. Use precise freight terminology without softening (deadhead, repositioning, asset utilization, tender acceptance, MTD, contract obligation, OTP, marginal cost). Reference specific lane mechanics and network second-order effects where relevant. No hedging language.`,
  normal: `Voice: dispatcher-grade, direct, conversational. Use trucking terminology naturally (lane, asset, brokerage, deadhead, repositioning, tender). Plain English with operational specificity.`,
  child: `Voice: explain it like the listener has never seen a truck before. Use very simple words and short sentences. Replace jargon with everyday analogies (trucks instead of asset, drivers waiting instead of surplus capacity, missing trucks instead of deficit, our own trucks instead of asset fleet, hired trucks instead of brokerage, moving day around instead of reschedule). Keep it friendly and clear. Do NOT use the words: asset, brokerage, deadhead, MTD, tender, lane, commitment, allocate, reallocate, deficit, surplus.`,
};

const TASK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    tasks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          kind: { type: "string", enum: KIND_VALUES },
          loadIds: { type: "array", items: { type: "string" } },
          regionIds: { type: "array", items: { type: "string" } },
          kpis: {
            type: "object",
            additionalProperties: false,
            properties: {
              marginDelta: { type: "number" },
              onTimeLift: { type: "number" },
              cellsOnPlanDelta: { type: "integer" },
            },
            required: ["marginDelta", "onTimeLift", "cellsOnPlanDelta"],
          },
          confidence: { type: "integer" },
        },
        required: ["id", "title", "kind", "loadIds", "regionIds", "kpis", "confidence"],
      },
    },
  },
  required: ["tasks"],
};

function summarizeLoad(l) {
  return {
    id: l.id,
    lane: `${l.origin.region}→${l.dest.region}`,
    originMarket: l.origin.market,
    destMarket: l.dest.market,
    customer: l.customer.name,
    committed: !!l.customer.committed,
    contract: l.customer.contract,
    currentTMS: l.currentTMS,
    rec: l.recommendation?.action,
    marginDelta: l.impact?.marginDelta ?? 0,
    onTimeLift: l.impact?.onTimeLift ?? 0,
    networkFit: l.impact?.networkFit,
    confidence: l.confidence,
  };
}

function summarizeCells(network) {
  const out = [];
  network.regions.forEach((r) => {
    const cells = network.cells[r.id];
    if (!cells) return;
    cells.forEach((c, dayIdx) => {
      const diff = (c.target || 0) - (c.balance || 0);
      if (Math.abs(diff) < 1) return;
      out.push({
        region: r.id,
        regionName: r.name,
        day: network.days[dayIdx]?.label || `D${dayIdx}`,
        target: c.target || 0,
        balance: c.balance || 0,
        diff,
        kind: diff > 0 ? "deficit" : "surplus",
        committedIncoming: c.customerLoadsIncoming || 0,
      });
    });
  });
  return out.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, 25);
}

function pickLoads(loads, accepted, dismissed) {
  const open = loads.filter((l) => !accepted.has(l.id) && !dismissed.has(l.id));
  // Prioritize loads with non-trivial margin or non-neutral network fit.
  const ranked = open
    .map((l) => ({
      l,
      score:
        Math.abs(l.impact?.marginDelta || 0) +
        Math.abs((l.impact?.onTimeLift || 0) * 50) +
        (l.impact?.networkFit && l.impact.networkFit !== "neutral" ? 200 : 0),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_LOADS_IN_PROMPT)
    .map((x) => x.l);
  return ranked;
}

function buildUserMessage({ network, loads, commitments }) {
  const loadRows = loads.map(summarizeLoad);
  const cellRows = summarizeCells(network);
  const commitmentRows = (commitments || []).slice(0, 12).map((c) => ({
    id: c.id,
    customer: c.customerName || c.customer?.name || c.customer,
    lanes: (c.lanes || []).slice(0, 4).map((ln) => `${ln.origin || ln.originMarket}→${ln.dest || ln.destMarket}`),
  }));

  return [
    `Network window: ${network.meta?.windowLabel || "current"} — ${network.regions.length} regions, ${network.days.length} days.`,
    ``,
    `Region-days with the largest imbalance (deficit > 0 = short, surplus < 0 = over plan):`,
    "```json",
    JSON.stringify(cellRows, null, 2),
    "```",
    ``,
    `Open loads (already-accepted and already-dismissed loads have been filtered out; ${loads.length} of the highest-signal loads shown):`,
    "```json",
    JSON.stringify(loadRows, null, 2),
    "```",
    ``,
    `Active commitments (truncated to 12):`,
    "```json",
    JSON.stringify(commitmentRows, null, 2),
    "```",
    ``,
    `Bundle the related opportunities into tasks per the system prompt. Use only the load ids and region ids that appear above. Return JSON matching the schema.`,
  ].join("\n");
}

function coerceTasks(raw, loads) {
  const loadIds = new Set(loads.map((l) => l.id));
  const out = [];
  (raw?.tasks || []).forEach((t, i) => {
    const filteredLoadIds = (t.loadIds || []).filter((id) => loadIds.has(id));
    if (!filteredLoadIds.length) return;
    out.push({
      id: t.id || `task-${i + 1}`,
      title: String(t.title || "Untitled task").slice(0, 80),
      kind: KIND_VALUES.includes(t.kind) ? t.kind : "lane-allocation",
      loadIds: filteredLoadIds,
      regionIds: Array.isArray(t.regionIds) ? t.regionIds.filter((r) => typeof r === "string") : [],
      kpis: {
        marginDelta: Number(t.kpis?.marginDelta) || 0,
        onTimeLift: Number(t.kpis?.onTimeLift) || 0,
        cellsOnPlanDelta: Math.round(Number(t.kpis?.cellsOnPlanDelta) || 0),
      },
      confidence: Math.max(0, Math.min(99, Math.round(Number(t.confidence) || 60))),
    });
  });
  return out;
}

/**
 * Generate a list of Atlas-bundled tasks.
 *
 * @param {Object} opts
 * @param {Object} opts.network      - dataWithCustom from App.jsx (regions, days, cells, meta).
 * @param {Object[]} opts.loads      - LOAD_DATA.loads (full list — we filter inside).
 * @param {Object[]} opts.commitments
 * @param {Set<string>} [opts.accepted]
 * @param {Set<string>} [opts.dismissed]
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{ tasks, usage }>}
 */
export async function generateTasks({ network, loads, commitments, accepted, dismissed, signal }) {
  const ranked = pickLoads(loads, accepted || new Set(), dismissed || new Set());
  if (!ranked.length) return { tasks: [], usage: null };

  const client = getClient();
  const response = await client.messages.create(
    {
      model: MODEL,
      max_tokens: 4000,
      system: [
        { type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
      ],
      output_config: {
        format: { type: "json_schema", schema: TASK_SCHEMA },
      },
      messages: [
        { role: "user", content: buildUserMessage({ network, loads: ranked, commitments }) },
      ],
    },
    { signal },
  );

  const textBlock = response.content.find((b) => b.type === "text");
  let parsed = { tasks: [] };
  try {
    parsed = JSON.parse(textBlock?.text || "{}");
  } catch (_) {
    parsed = { tasks: [] };
  }
  return { tasks: coerceTasks(parsed, ranked), usage: response.usage };
}

// Deterministic fallback used when VITE_ANTHROPIC_API_KEY is not configured,
// so the Tasks tab is still demoable end-to-end. We pick the largest deficit
// region, the largest surplus region, and bundle the highest-signal open
// loads that touch each.
export function mockTasks({ network, loads, accepted, dismissed }) {
  const open = loads.filter((l) => !accepted?.has(l.id) && !dismissed?.has(l.id));
  if (!open.length) return [];

  const cells = summarizeCells(network);
  const deficit = cells.find((c) => c.kind === "deficit");
  const surplus = cells.find((c) => c.kind === "surplus");

  const tasks = [];

  if (deficit) {
    const bundle = open
      .filter((l) => l.origin.region === deficit.region || l.dest.region === deficit.region)
      .sort((a, b) => (b.impact?.marginDelta || 0) - (a.impact?.marginDelta || 0))
      .slice(0, 6);
    if (bundle.length >= 2) {
      tasks.push({
        id: "mock-deficit",
        title: `Cover ${deficit.regionName} ${deficit.day} shortfall`,
        kind: "deficit-procurement",
        loadIds: bundle.map((l) => l.id),
        regionIds: [deficit.region],
        kpis: {
          marginDelta: bundle.reduce((s, l) => s + (l.impact?.marginDelta || 0), 0),
          onTimeLift: Math.round(bundle.reduce((s, l) => s + (l.impact?.onTimeLift || 0), 0) / bundle.length),
          cellsOnPlanDelta: Math.min(bundle.length, 3),
        },
        confidence: 78,
      });
    }
  }

  if (surplus) {
    const bundle = open
      .filter((l) => l.origin.region === surplus.region)
      .sort((a, b) => (b.impact?.marginDelta || 0) - (a.impact?.marginDelta || 0))
      .slice(0, 5);
    if (bundle.length >= 2) {
      tasks.push({
        id: "mock-surplus",
        title: `Redeploy ${surplus.regionName} surplus capacity`,
        kind: "surplus-redeploy",
        loadIds: bundle.map((l) => l.id),
        regionIds: [surplus.region],
        kpis: {
          marginDelta: bundle.reduce((s, l) => s + (l.impact?.marginDelta || 0), 0),
          onTimeLift: 0,
          cellsOnPlanDelta: 2,
        },
        confidence: 71,
      });
    }
  }

  // Fallback: a commitment-risk task built from committed loads currently on brokerage.
  const committedOnBroker = open
    .filter((l) => l.customer?.committed && l.currentTMS === "brokerage")
    .slice(0, 4);
  if (committedOnBroker.length >= 2) {
    tasks.push({
      id: "mock-commit",
      title: `Pull committed lanes back onto asset`,
      kind: "commitment-risk",
      loadIds: committedOnBroker.map((l) => l.id),
      regionIds: Array.from(new Set(committedOnBroker.map((l) => l.origin.region))),
      kpis: {
        marginDelta: committedOnBroker.reduce((s, l) => s + (l.impact?.marginDelta || 0), 0),
        onTimeLift: 3,
        cellsOnPlanDelta: 1,
      },
      confidence: 82,
    });
  }

  return tasks;
}

function formatMargin(loads) {
  const total = loads.reduce((s, l) => s + (l.impact?.marginDelta || 0), 0);
  return `$${total.toLocaleString()}`;
}

// ──────────────────────────────────────────────────────────────────────────
// Narrative streaming. The bundle call above returns the structure; this call
// produces the prose explanation per task, streamed live, with the operator's
// chosen tone (advanced / normal / child).
// ──────────────────────────────────────────────────────────────────────────

function formatActions(agents) {
  if (!agents) return "  (none — operator just accepts the bundle as-is)";
  const lines = [];
  (agents.loadActions || []).forEach((a) => {
    const sumMargin = a.marginSum || a.loads.reduce((s, l) => s + (l.impact?.marginDelta || 0), 0);
    lines.push(`  - ${a.label}: ${a.loads.length} load${a.loads.length === 1 ? "" : "s"} (margin sum $${Math.round(sumMargin)})`);
  });
  (agents.cellAgents || []).forEach((c) => {
    lines.push(`  - Launch a procurement agent for region-day ${c.regionId} on ${c.dayLabel} (sources spot loads or repositions capacity into that region-day)`);
  });
  if (!lines.length) return "  (none — operator just accepts the bundle as-is)";
  return lines.join("\n");
}

function buildNarrativeMessage({ task, tone, loadIndex, agents }) {
  const loadsCtx = (task.loadIds || []).slice(0, 8).map((id) => {
    const l = loadIndex.get(id);
    if (!l) return null;
    return `  - ${l.id}: ${l.origin.market}→${l.dest.market} · ${l.customer.name}${l.customer.committed ? " (committed)" : ""} · current: ${l.currentTMS} · rec: ${l.recommendation?.action || "—"} · marginΔ $${l.impact?.marginDelta || 0}, onTime ${l.impact?.onTimeLift || 0}pp`;
  }).filter(Boolean).join("\n");

  return [
    `Task title: ${task.title}`,
    `Kind: ${task.kind}`,
    `Affected regions: ${(task.regionIds || []).join(", ") || "—"}`,
    `Outcome KPIs (sum across bundle): marginDelta $${task.kpis?.marginDelta || 0}, onTimeLift ${task.kpis?.onTimeLift || 0} pp, region-days on plan delta ${task.kpis?.cellsOnPlanDelta || 0}`,
    ``,
    `Actions this task will trigger when accepted (your explanation must cover *every* distinct action type listed here, not just the load actions):`,
    formatActions(agents),
    ``,
    `Bundled loads:`,
    loadsCtx || "  (none)",
    ``,
    `Write the 2–4 sentence explanation in the requested tone. Make sure every action type above is reflected somewhere in your sentences. Do not restate the title.`,
  ].join("\n");
}

/**
 * Stream the narrative for a single task in the chosen tone.
 *
 * @param {Object} opts
 * @param {Object} opts.task    - task object returned from generateTasks
 * @param {string} opts.tone    - one of TONE_VALUES
 * @param {Map<string,Object>} opts.loadIndex - id -> load object
 * @param {Object} [opts.agents] - { loadActions, cellAgents } derived from the
 *   task so the narrative can reference every action type the task triggers.
 * @param {(text: string) => void} [opts.onChunk]
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{text: string}>}
 */
export async function streamTaskNarrative({ task, tone, loadIndex, agents, onChunk, signal }) {
  const client = getClient();
  const toneText = TONE_PROMPTS[tone] || TONE_PROMPTS.normal;
  const system = NARRATIVE_BASE_PROMPT + "\n\n" + toneText;

  const stream = client.messages.stream(
    {
      model: NARRATIVE_MODEL,
      max_tokens: 400,
      thinking: { type: "disabled" },
      output_config: { effort: "low" },
      system: [
        { type: "text", text: system, cache_control: { type: "ephemeral" } },
      ],
      messages: [{ role: "user", content: buildNarrativeMessage({ task, tone, loadIndex, agents }) }],
    },
    { signal },
  );

  if (onChunk) stream.on("text", (delta) => onChunk(delta));

  const final = await stream.finalMessage();
  const text = final.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return { text };
}

// Deterministic narrative used when there's no API key (mock mode). Mirrors
// the three tone voices in short form so the tone toggle still has visible
// effect during demos without the LLM. Mentions procurement agents when the
// task triggers any.
export function mockNarrative({ task, tone, loadIndex, agents }) {
  const t = tone in TONE_PROMPTS ? tone : "normal";
  const loads = (task.loadIds || []).map((id) => loadIndex.get(id)).filter(Boolean);
  const margin = `$${Math.abs(Math.round(task.kpis?.marginDelta || 0)).toLocaleString()}`;
  const regionLabel = (task.regionIds || []).slice(0, 2).join("/") || "the network";
  const loadCount = loads.length;
  const committedCount = loads.filter((l) => l.customer?.committed).length;
  const procCount = agents?.cellAgents?.length || 0;
  const firstProc = agents?.cellAgents?.[0];

  if (t === "child") {
    const procClause = procCount > 0
      ? ` We'll also ask ${procCount === 1 ? "a helper" : `${procCount} helpers`} to find extra trucks for ${firstProc ? `${firstProc.regionId} on ${firstProc.dayLabel}` : "the busy spots"} so we don't run short.`
      : "";
    return `There are ${loadCount} truck trips that all need help in the same place. If we say yes, our own trucks pick them up instead of trucks we have to pay extra for — that saves about ${margin}. ${committedCount > 0 ? `${committedCount} of these trips are for customers we promised, so it's important we get them.` : "It also lines up trucks where the next jobs need them."}${procClause}`;
  }
  if (t === "advanced") {
    const procClause = procCount > 0
      ? ` Concurrent procurement-agent launches on ${procCount} region-day${procCount === 1 ? "" : "s"} (${(agents.cellAgents.slice(0, 3).map((c) => `${c.regionId}/${c.dayLabel}`)).join(", ")}) source spot capacity to absorb the residual outbound gap and prevent compounded brokerage exposure downstream.`
      : "";
    return `${loadCount}-load bundle on ${regionLabel} captures ${margin} marginDelta with ${task.kpis?.onTimeLift || 0} pp OTP lift and brings ${task.kpis?.cellsOnPlanDelta || 0} region-days back to plan. ${committedCount > 0 ? `${committedCount} loads are committed-contract; reallocating to asset reduces tender exposure and protects contract margin against current brokerage cost.` : "Net asset utilization improves while deadhead exposure on the second-leg region-days contracts."}${procClause}`;
  }
  const procClause = procCount > 0
    ? ` Alongside the load moves, we launch ${procCount} procurement agent${procCount === 1 ? "" : "s"} (${(agents.cellAgents.slice(0, 3).map((c) => `${c.regionId} ${c.dayLabel}`)).join(", ")}) to source coverage on the still-uncovered region-days.`
    : "";
  return `${loadCount} loads on ${regionLabel} share the same operational driver. Pulling them as one bundle captures ${margin} in margin${committedCount > 0 ? ` and protects ${committedCount} committed customer load${committedCount === 1 ? "" : "s"}` : ""} while bringing ${task.kpis?.cellsOnPlanDelta || 0} region-days closer to plan.${procClause}`;
}

export { KIND_VALUES };
