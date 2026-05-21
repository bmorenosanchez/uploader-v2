// Anthropic client + streaming tool-use loop for the Network Chat. Mirrors the
// pattern in src/lib/claude-explain.js: VITE_ANTHROPIC_API_KEY, dangerouslyAllowBrowser,
// cached system prompt, streamed text deltas via stream.on("text", ...).

import Anthropic from "@anthropic-ai/sdk";
import { SYSTEM_PROMPT } from "./network-chat-summaries.js";
import { TOOLS, dispatchTool } from "./network-chat-tools.js";

const MODEL = "claude-sonnet-4-6";
const MAX_TOOL_ROUNDS = 8;

let cachedClient = null;
function getClient() {
  if (cachedClient) return cachedClient;
  const apiKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error(
      "Anthropic API key not configured. Add VITE_ANTHROPIC_API_KEY to .env.local and restart the dev server."
    );
    err.code = "MISSING_KEY";
    throw err;
  }
  cachedClient = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  return cachedClient;
}

export function isApiKeyConfigured() {
  return !!import.meta.env.VITE_ANTHROPIC_API_KEY;
}

function formatUiState(uiState) {
  if (!uiState) return "";
  const entries = Object.entries(uiState).filter(([, v]) =>
    v != null && !(typeof v === "object" && Object.keys(v).length === 0)
  );
  if (entries.length === 0) return "";
  const body = entries
    .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`)
    .join("\n");
  return "\n\n```current_ui_state\n" + body + "\n```";
}

function buildUserContent(userText, uiState) {
  return userText + formatUiState(uiState);
}

/**
 * Stream a chat turn. Drives a tool-use loop up to MAX_TOOL_ROUNDS rounds,
 * surfacing text deltas via onText and tool starts via onToolUse.
 *
 * @param {Object} opts
 * @param {Array}  opts.history    prior assistant/user turns (Anthropic message format)
 * @param {string} opts.userText   the new user message text. Pass an array of
 *                                 content blocks instead for synthetic turns
 *                                 (e.g. feeding action outcomes back).
 * @param {Object} [opts.uiState]  selection state to attach to the user turn
 * @param {(text: string) => void} [opts.onText]
 * @param {(name: string) => void} [opts.onToolUse]
 * @param {(proposal: Object) => void} [opts.onPropose] called when Claude
 *                                 calls propose_actions; surfaces the proposal
 *                                 to the UI for operator approval.
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{ assistantTurns: Array, finalText: string }>}
 *   assistantTurns is the list of full assistant message contents produced
 *   across rounds (so the caller can persist them as history); finalText is
 *   the concatenated text content of the last assistant message.
 */
export async function streamNetworkChat({
  history = [],
  userText,
  uiState,
  onText,
  onToolUse,
  onPropose,
  signal,
}) {
  const client = getClient();

  // userText may be either a plain string (normal user input) or an array of
  // content blocks (used for synthetic action-outcome turns).
  const userContent = typeof userText === "string"
    ? buildUserContent(userText, uiState)
    : userText;

  const messages = [
    ...history,
    { role: "user", content: userContent },
  ];

  const assistantTurns = [];

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const stream = client.messages.stream(
      {
        model: MODEL,
        max_tokens: 1500,
        system: [
          { type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
        ],
        tools: TOOLS,
        messages,
      },
      { signal }
    );

    if (onText) stream.on("text", (delta) => onText(delta));

    // The SDK emits content blocks as they start/complete; surface tool_use
    // starts so the UI can show "Searching loads…" while the tool runs.
    if (onToolUse) {
      stream.on("contentBlock", (block) => {
        if (block && block.type === "tool_use" && block.name) {
          onToolUse(block.name);
        }
      });
    }

    const final = await stream.finalMessage();
    assistantTurns.push(final.content);
    messages.push({ role: "assistant", content: final.content });

    if (final.stop_reason !== "tool_use") {
      const finalText = final.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("");
      // Return the FULL message log (including any tool_result user turns
      // interleaved with assistant turns). The caller stores this as history
      // so the next call doesn't violate Anthropic's "tool_use must be
      // immediately followed by tool_result" rule.
      return { assistantTurns, finalText, messages };
    }

    const toolUses = final.content.filter((b) => b.type === "tool_use");
    const toolResults = await Promise.all(
      toolUses.map(async (b) => {
        try {
          const result = await dispatchTool(b.name, b.input, { onPropose });
          return {
            type: "tool_result",
            tool_use_id: b.id,
            content: JSON.stringify(result),
          };
        } catch (e) {
          return {
            type: "tool_result",
            tool_use_id: b.id,
            is_error: true,
            content: e && e.message ? e.message : String(e),
          };
        }
      })
    );
    messages.push({ role: "user", content: toolResults });
  }

  throw new Error(`Network chat exceeded ${MAX_TOOL_ROUNDS} tool-use rounds without finishing.`);
}
