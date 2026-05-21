// Agent execution runtime. Builds the ctx object, dynamically imports the
// agent's source from a Blob URL, and streams progress/log updates to the
// caller. Aborts via an internal AbortController + a 5-min watchdog.

import { buildPlatform } from "./agent-platform-sdk.js";
import { buildClaude } from "./agent-claude-sdk.js";

const WATCHDOG_MS = 5 * 60 * 1000;

function newRunId() {
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// Execute a single run. Calls onUpdate after every meaningful state change
// so the UI can stream updates. Returns the final RunRecord.
export function executeRun(agent, input, { onUpdate, appHandles }) {
  const ac = new AbortController();
  const runId = newRunId();
  const startedAt = new Date().toISOString();

  let run = {
    id: runId,
    agentId: agent.id,
    startedAt,
    status: "running",
    logs: [],
    progress: null,
    output: null,
    error: null,
    usage: { input_tokens: 0, output_tokens: 0, calls: 0 },
  };

  function patch(p) {
    run = { ...run, ...p };
    onUpdate?.(run);
  }
  function pushLog(level, message, data) {
    const line = { at: new Date().toISOString(), level, message, data };
    run = { ...run, logs: [...run.logs, line] };
    onUpdate?.(run);
  }

  const ctx = {
    input: input || {},
    signal: ac.signal,
    log: (level, message, data) => {
      const lvl = ["debug", "info", "warn", "error"].includes(level) ? level : "info";
      pushLog(lvl, String(message ?? ""), data);
    },
    progress: (p) => {
      patch({ progress: p && typeof p === "object" ? { ...p } : null });
    },
    claude: buildClaude({
      signal: ac.signal,
      onUsage: (u) => patch({ usage: u }),
    }),
    platform: buildPlatform(agent.grantedScopes || agent.manifest?.scopes || [], appHandles),
  };

  const watchdog = setTimeout(() => {
    if (run.status === "running") {
      pushLog("error", "watchdog timeout (5 min)");
      ac.abort();
    }
  }, WATCHDOG_MS);

  const promise = (async () => {
    let blobUrl = null;
    try {
      const blob = new Blob([agent.source], { type: "text/javascript" });
      blobUrl = URL.createObjectURL(blob);
      const mod = await import(/* @vite-ignore */ blobUrl);
      if (typeof mod.default !== "function") {
        throw new Error("agent module must export a default async function");
      }
      const output = await mod.default(ctx);
      if (ac.signal.aborted) {
        patch({ status: "stopped", endedAt: new Date().toISOString(), error: "stopped by user" });
      } else {
        patch({ status: "succeeded", endedAt: new Date().toISOString(), output: output ?? null });
      }
    } catch (err) {
      if (ac.signal.aborted) {
        patch({ status: "stopped", endedAt: new Date().toISOString(), error: "stopped by user" });
      } else {
        patch({ status: "failed", endedAt: new Date().toISOString(), error: err?.message || String(err) });
      }
    } finally {
      clearTimeout(watchdog);
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    }
    return run;
  })();

  return {
    runId,
    stop: () => ac.abort(),
    promise,
    initial: run,
  };
}
