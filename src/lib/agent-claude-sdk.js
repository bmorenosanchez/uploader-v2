// Thin wrapper around the Anthropic SDK exposed to agents as `ctx.claude`.
// Threads ctx.signal into every call, clamps max_tokens, and enforces a
// per-run call cap so a runaway agent can't silently burn the user's key.

import Anthropic from "@anthropic-ai/sdk";

const MAX_TOKENS_CAP = 8192;
export const CALL_LIMIT_PER_RUN = 50;

let cachedClient = null;
function getClient() {
  if (cachedClient) return cachedClient;
  const apiKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
  if (!apiKey) {
    const err = new Error("VITE_ANTHROPIC_API_KEY not configured.");
    err.code = "MISSING_KEY";
    throw err;
  }
  cachedClient = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  return cachedClient;
}

export class BudgetExceededError extends Error {
  constructor(limit) {
    super(`Agent exceeded the per-run Claude call limit (${limit}).`);
    this.name = "BudgetExceededError";
  }
}

function clampParams(params) {
  const next = { ...params };
  if (typeof next.max_tokens !== "number" || next.max_tokens > MAX_TOKENS_CAP) {
    next.max_tokens = MAX_TOKENS_CAP;
  }
  if (!next.model) next.model = "claude-sonnet-4-6";
  return next;
}

function addUsage(usage, delta) {
  if (!delta) return;
  usage.input_tokens += delta.input_tokens || 0;
  usage.output_tokens += delta.output_tokens || 0;
  usage.calls += 1;
}

export function buildClaude({ signal, onUsage }) {
  const usage = { input_tokens: 0, output_tokens: 0, calls: 0 };
  const emit = () => { if (onUsage) onUsage({ ...usage }); };

  function guard() {
    if (usage.calls >= CALL_LIMIT_PER_RUN) throw new BudgetExceededError(CALL_LIMIT_PER_RUN);
  }

  return {
    messages: {
      create: async (params) => {
        guard();
        const client = getClient();
        const res = await client.messages.create(clampParams(params), { signal });
        addUsage(usage, res.usage);
        emit();
        return res;
      },
      stream: async (params, { onText } = {}) => {
        guard();
        const client = getClient();
        const stream = client.messages.stream(clampParams(params), { signal });
        for await (const chunk of stream) {
          if (chunk.type === "content_block_delta" && chunk.delta?.type === "text_delta" && onText) {
            onText(chunk.delta.text);
          }
        }
        const final = await stream.finalMessage();
        addUsage(usage, final.usage);
        emit();
        return final;
      },
    },
    _getUsage: () => ({ ...usage }),
  };
}
