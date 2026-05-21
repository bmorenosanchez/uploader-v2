// localStorage persistence for installed agents + their run history.
// Adapter shape mirrors src/lib/trust-progress.js so a future backend can
// swap in without touching the React layer.

const SCHEMA_VERSION = 1;
const AGENTS_KEY = "agentManager.v1.agents";
const RUNS_KEY = "agentManager.v1.runs";

const RUNS_PER_AGENT = 20;
const LOG_LINES_PER_RUN = 500;

function safeParse(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export function loadAgents() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return {};
    const parsed = safeParse(window.localStorage.getItem(AGENTS_KEY));
    if (!parsed || parsed.schemaVersion !== SCHEMA_VERSION) return {};
    return parsed.agents || {};
  } catch { return {}; }
}

export function saveAgents(agents) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const payload = { schemaVersion: SCHEMA_VERSION, agents };
    window.localStorage.setItem(AGENTS_KEY, JSON.stringify(payload));
  } catch { /* quota / disabled — drop silently */ }
}

export function loadRuns() {
  try {
    if (typeof window === "undefined" || !window.localStorage) return {};
    const parsed = safeParse(window.localStorage.getItem(RUNS_KEY));
    if (!parsed || parsed.schemaVersion !== SCHEMA_VERSION) return {};
    // Any record left as "running" after a reload was interrupted by the
    // page unload — rewrite to "stopped" so the UI shows a clean state.
    const out = {};
    Object.entries(parsed.runs || {}).forEach(([agentId, runs]) => {
      out[agentId] = (runs || []).map(r => (
        r.status === "running"
          ? { ...r, status: "stopped", endedAt: r.endedAt || new Date().toISOString(), error: "interrupted by reload" }
          : r
      ));
    });
    return out;
  } catch { return {}; }
}

export function saveRuns(runs) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    // Trim logs + skip in-flight runs to keep payload small.
    const trimmed = {};
    Object.entries(runs).forEach(([agentId, list]) => {
      const filtered = (list || []).filter(r => r.status !== "running");
      trimmed[agentId] = filtered.slice(0, RUNS_PER_AGENT).map(r => ({
        ...r,
        logs: (r.logs || []).slice(-LOG_LINES_PER_RUN),
      }));
    });
    const payload = { schemaVersion: SCHEMA_VERSION, runs: trimmed };
    window.localStorage.setItem(RUNS_KEY, JSON.stringify(payload));
  } catch { /* quota / disabled */ }
}

// Debounce helper used by app.jsx via a useEffect.
export function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
