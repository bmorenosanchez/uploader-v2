// Generates a 2-sentence ops summary for a single day of a local fleet.
// Mirrors the Anthropic SDK pattern from parse-commitment-llm.js: same env
// var, same dangerouslyAllowBrowser flag, same Opus 4.7 model.
//
// SECURITY NOTE: VITE_ANTHROPIC_API_KEY is bundled into the client. Fine for
// the local demo; replace with a server proxy before any public deployment.

import Anthropic from "@anthropic-ai/sdk";

export async function explainFleetDay({ fleet, day, dayEntry, weekly, hardcodedNote }) {
  const apiKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error(
      "Anthropic API key not configured. Add VITE_ANTHROPIC_API_KEY to .env.local and restart the dev server."
    );
    err.code = "MISSING_KEY";
    throw err;
  }

  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

  const weekTable = weekly
    .map((e, i) => {
      const isToday = e.dayKey === day.key;
      return `${i + 1}. ${e.dayKey}${isToday ? " (this day)" : ""}: ${e.loads} loads, ${e.miles} mi/truck, util ${e.utilizationPct}%, deadhead ${e.deadheadPct}%, on-time ${e.onTimePct}%, revenue $${e.revenue.toLocaleString()}`;
    })
    .join("\n");

  const prompt =
    `You are a fleet operations analyst writing a brief diagnostic for a fleet manager.\n\n` +
    `Fleet: ${fleet.name} (${fleet.type}, single-region — ${fleet.regionId})\n` +
    `Drivers: ${fleet.drivers}, Tractors: ${fleet.tractors}\n\n` +
    `Selected day: ${day.full}\n` +
    `That day's metrics: ${dayEntry.loads} loads, ${dayEntry.miles} mi/truck, util ${dayEntry.utilizationPct}%, deadhead ${dayEntry.deadheadPct}%, on-time ${dayEntry.onTimePct}%, revenue $${dayEntry.revenue.toLocaleString()}\n\n` +
    `Full 7-day context:\n${weekTable}\n\n` +
    `Internal note from dispatch: "${hardcodedNote || "(no note)"}"\n\n` +
    `Write 2 sentences for the fleet manager: (1) what the numbers say about this day vs the rest of the week, (2) the most likely operational driver of any anomaly. Be specific with numbers. Do not repeat the dispatch note verbatim — synthesize. No preamble, no list, just the 2 sentences.`;

  const response = await client.messages.create({
    model: "claude-opus-4-7",
    max_tokens: 400,
    messages: [{ role: "user", content: prompt }],
  });

  const text = response.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();

  return text;
}
