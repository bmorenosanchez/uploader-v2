// LLM-generated customer briefs for the Commitment Manager insights panel.
//
// Given a customer's active contracts and recent interactions, ask Claude to
// produce a structured brief (summary + pain points / risks / opportunities /
// competition / stakeholders). Mirrors the structured-JSON pattern used in
// parse-commitment-llm.js: strict schema, additionalProperties:false, no
// combinators, ephemeral cache_control on the system prompt.
//
// Per-customer in-memory cache so re-opening the panel resolves instantly.

import Anthropic from "@anthropic-ai/sdk";

const CUSTOMER_BRIEF_SCHEMA = {
  type: "object",
  properties: {
    summary: {
      type: "string",
      description: "Two-sentence executive summary. Every concrete fact (numbers, dates, names, lane mentions) must be directly traceable to the supplied contracts or interactions. Tone may be candid; facts may not be invented.",
    },
    painPoints: {
      type: "array",
      description: "Up to 4 pain points, ordered by importance. Return an empty array if the supplied data does not support any.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          title: { type: "string", description: "Short label for the pain point (3-7 words). Descriptive language is allowed; do not assert facts not in the data." },
          evidence: { type: "string", description: "One-line citation that quotes or paraphrases specific supplied facts. Must reference at least one concrete anchor: an interaction date (YYYY-MM-DD), an interaction subject in quotes, or a contractId. No anchor → do not emit this item." },
        },
        required: ["title", "evidence"],
      },
    },
    risks: {
      type: "array",
      description: "Up to 4 risks, ordered by severity. Return an empty array if no risk can be grounded in the supplied data.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          title: { type: "string", description: "Short label for the risk (3-7 words)." },
          severity: { type: "string", description: "One of: low, medium, high. Calibrate: only use 'high' when the supplied data shows direct evidence of churn, escalation, or failed commitments. Do not inflate." },
          note: { type: "string", description: "One sentence grounded in the supplied data. Must reference an interaction date, interaction subject in quotes, or a contractId. Do not speculate beyond what is shown." },
        },
        required: ["title", "severity", "note"],
      },
    },
    opportunities: {
      type: "array",
      description: "Up to 4 opportunities, ordered by potential. Return an empty array if none are evident in the supplied data.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          title: { type: "string", description: "Short label for the opportunity (3-7 words)." },
          note: { type: "string", description: "One sentence grounded in the supplied data. Must reference an interaction date, interaction subject in quotes, or a contractId." },
        },
        required: ["title", "note"],
      },
    },
    competition: {
      type: "array",
      description: "Up to 3 competitive signals. Return an empty array if no competitor is explicitly mentioned in the supplied interactions. Do NOT infer competitive presence from generic phrasing.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          competitor: { type: "string", description: "Named competitor exactly as it appears in an interaction, or 'unknown carrier' if the interaction references a competitor without naming one. Never invent a competitor name." },
          signal: { type: "string", description: "Quote or paraphrase the specific interaction that surfaced the signal, with the date (YYYY-MM-DD)." },
        },
        required: ["competitor", "signal"],
      },
    },
    stakeholders: {
      type: "array",
      description: "Up to 4 stakeholders. Only include people who actually appear in the supplied interaction participants or contact data. Never invent names, titles, or postures for people not present in the data.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          name: { type: "string", description: "Stakeholder name exactly as it appears in the supplied data." },
          role: { type: "string", description: "Job title exactly as supplied. If no title is provided, use 'unknown'." },
          posture: { type: "string", description: "One of: champion, neutral, skeptic, blocker. If interaction tone is mixed or absent, use 'neutral' — do not guess." },
        },
        required: ["name", "role", "posture"],
      },
    },
  },
  required: ["summary", "painPoints", "risks", "opportunities", "competition", "stakeholders"],
  additionalProperties: false,
};

const SYSTEM_PROMPT =
  "You are a freight CSM analyst writing a pre-meeting brief for an account manager. " +
  "GROUNDING RULES (non-negotiable): " +
  "(1) Every concrete fact — numbers, dates, percentages, names, competitor names, lane names, dollar amounts, commitments — MUST be directly present in the supplied contracts or interactions. " +
  "(2) Do not infer numbers that are not stated. Do not extrapolate trends from a single data point. Do not invent contacts, competitors, RFPs, deadlines, or events. " +
  "(3) Every item in painPoints, risks, opportunities, and competition must cite at least one anchor: an interaction date (YYYY-MM-DD), an interaction subject in quotes, or a contractId. If you cannot cite an anchor, omit the item — prefer a shorter brief over fabrication. " +
  "(4) For stakeholders, only include people who appear in the supplied interactions or contact data. Never guess names or titles. " +
  "(5) For competition, only name a competitor that is explicitly named in an interaction. Generic phrases like 'cheaper option' do not justify a named competitor. Use 'unknown carrier' when a threat is referenced without a name. " +
  "(6) Calibrate severity honestly: 'high' requires direct evidence of churn signals, escalation, or missed commitments; 'medium' for unresolved-but-non-critical issues; 'low' otherwise. Do not inflate. " +
  "(7) If the supplied data is thin or silent on a section, return an empty array for that section. An empty section is correct; a fabricated section is wrong. " +
  "STYLE: candid, direct, useful color and framing are encouraged — but color may only dress up facts that are actually in the supplied data. Tone freedom is not factual freedom. " +
  "ENUMS: severity ∈ {low, medium, high}. posture ∈ {champion, neutral, skeptic, blocker}.";

const briefCache = new Map(); // customerId → Promise<brief>

function isApiKeyConfigured() {
  return Boolean(import.meta.env?.VITE_ANTHROPIC_API_KEY);
}

function buildUserMessage(customerName, customerId, contracts, interactions) {
  const contractLines = contracts.map(c => {
    const progress = c.progress ? `${c.progress.delivered || 0}/${c.progress.target || 0}` : "—";
    return `- ${c.contractId} | ${c.startDate}–${c.endDate} | lanes ${c.totalLanes ?? c.lanes?.length ?? 0} | progress ${progress} | type ${c.contractType || "?"} | source ${c.internalSource || "?"}`;
  }).join("\n");

  const recent = interactions.slice(0, 20);
  const interactionLines = recent.map(it => {
    const date = it.ts ? it.ts.slice(0, 10) : "";
    const dir = it.direction === "in" ? "←" : "→";
    const subject = it.subject || it.summary || "(no subject)";
    const topics = it.topics?.length ? ` [${it.topics.join(",")}]` : "";
    return `- ${date} ${dir} ${it.kind.toUpperCase()} | ${it.sentiment} | "${subject}"${topics}\n    ${it.summary || ""}`;
  }).join("\n");

  return (
    `CUSTOMER: ${customerName} (${customerId})\n\n` +
    `ACTIVE CONTRACTS (${contracts.length}):\n${contractLines || "(none)"}\n\n` +
    `RECENT INTERACTIONS (${recent.length} of ${interactions.length} total, newest first):\n${interactionLines || "(none)"}\n\n` +
    `Produce the structured brief now.`
  );
}

export function getCustomerBrief(customerId, { customerName, contracts, interactions, signal } = {}) {
  if (briefCache.has(customerId)) return briefCache.get(customerId);

  if (!isApiKeyConfigured()) {
    const err = new Error("Anthropic API key not configured. Add VITE_ANTHROPIC_API_KEY to .env.local and restart the dev server.");
    err.code = "MISSING_KEY";
    return Promise.reject(err);
  }

  const apiKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

  const userText = buildUserMessage(customerName || customerId, customerId, contracts || [], interactions || []);

  const promise = client.messages.create(
    {
      model: "claude-opus-4-7",
      max_tokens: 2000,
      system: [{
        type: "text",
        text: SYSTEM_PROMPT,
        cache_control: { type: "ephemeral" },
      }],
      output_config: { format: { type: "json_schema", schema: CUSTOMER_BRIEF_SCHEMA } },
      messages: [{ role: "user", content: userText }],
    },
    signal ? { signal } : undefined,
  ).then(response => {
    const textBlock = response.content.find(b => b.type === "text");
    if (!textBlock?.text) throw new Error("Empty brief response from model.");
    return JSON.parse(textBlock.text);
  }).catch(err => {
    // Don't poison the cache on transient errors — clear so a retry can fetch.
    briefCache.delete(customerId);
    throw err;
  });

  briefCache.set(customerId, promise);
  return promise;
}

export function clearBriefCache(customerId) {
  if (customerId) briefCache.delete(customerId);
  else briefCache.clear();
}

export { isApiKeyConfigured };
