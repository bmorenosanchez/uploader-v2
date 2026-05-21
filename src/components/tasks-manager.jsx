import React from "react";
import { Icon, Spinner } from "./icons.jsx";
import { LOAD_DATA } from "../data/load-data.js";
import { generateTasks, mockTasks, streamTaskNarrative, mockNarrative, TONE_VALUES } from "../lib/atlas-tasks.js";

const TONE_LABELS = { advanced: "Advanced", normal: "Normal", child: "Child" };
const TONE_DESC = {
  advanced: "Technical, quantitative",
  normal: "Dispatcher-grade",
  child: "Plain words, like to a kid",
};
const NARRATIVE_STAGGER_MS = 250;
const LOADING_MESSAGE_INTERVAL_MS = 2000;

// Shown while Atlas is bundling. 7 grounded messages + 3 winks so the wait
// feels less inert. Shuffled per loading session in startLoadingTicker().
const LOADING_MESSAGES = [
  "Reading the current network state…",
  "Pairing loads to deficit region-days…",
  "Scoring commitment risk on each lane…",
  "Quantifying margin and on-time impact…",
  "Cross-checking surplus capacity…",
  "Ranking bundles by network impact…",
  "Drafting the bundle proposals…",
  // Lighter:
  "Bribing the optimizer with virtual coffee…",
  "Asking the trucks where they want to go…",
  "Pretending to know what 'deadhead' means…",
];

function shuffleCopy(arr) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Module-scope session cache so tasks persist across tab-switch unmount/remount.
// Cleared on full page reload. Refreshed when the user hits Regenerate or
// switches fleet.
let _persistedState = null; // { tasks, narratives, tone, generatedAt, usedMock, fleetId }

// Cumulative impact across the session — separate from _persistedState so it
// survives Regenerate (those wipe the bundle but the past wins stick).
// Time-saved heuristic: 3 min per load handled + 2 min per procurement agent
// launched (roughly the time a dispatcher would spend reading and deciding
// without Atlas pre-bundling the work).
const TIME_SAVED_PER_LOAD_S = 180;
const TIME_SAVED_PER_AGENT_S = 120;
const INITIAL_IMPACT = { tasks: 0, loads: 0, margin: 0, procAgents: 0, regionDays: 0, firstAt: null };
let _impactCache = null;

function addImpact(prev, delta) {
  return {
    tasks: (prev?.tasks || 0) + (delta.tasks || 0),
    loads: (prev?.loads || 0) + (delta.loads || 0),
    margin: (prev?.margin || 0) + (delta.margin || 0),
    procAgents: (prev?.procAgents || 0) + (delta.procAgents || 0),
    regionDays: (prev?.regionDays || 0) + (delta.regionDays || 0),
    firstAt: prev?.firstAt || Date.now(),
  };
}

function timeSavedSeconds(impact) {
  return (impact?.loads || 0) * TIME_SAVED_PER_LOAD_S + (impact?.procAgents || 0) * TIME_SAVED_PER_AGENT_S;
}

function formatDuration(totalSeconds) {
  if (!totalSeconds || totalSeconds < 1) return "—";
  const seconds = Math.floor(totalSeconds);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

// Convert raw Anthropic SDK errors into something a dispatcher can actually
// read. `retryable` controls whether runGenerate's loop should back off and
// try again before surfacing the message.
function classifyError(err) {
  const status = err?.status;
  const msg = String(err?.message || err || "");
  if (status === 529 || /overloaded/i.test(msg)) {
    return { kind: "overloaded", friendly: "Atlas is busy right now — the Anthropic API is overloaded.", retryable: true };
  }
  if (status === 429 || /rate[\s_-]?limit/i.test(msg)) {
    return { kind: "rate_limit", friendly: "Hit the rate limit on the Anthropic API.", retryable: true };
  }
  if (status === 408 || /timeout/i.test(msg)) {
    return { kind: "timeout", friendly: "Atlas took too long to respond.", retryable: true };
  }
  if (status === 401 || status === 403) {
    return { kind: "auth", friendly: "Atlas couldn't authenticate. Check that VITE_ANTHROPIC_API_KEY is set.", retryable: false };
  }
  if (status === 0 || /network|fetch failed|failed to fetch/i.test(msg)) {
    return { kind: "network", friendly: "Couldn't reach Atlas — check your network connection.", retryable: false };
  }
  if (status >= 500) {
    return { kind: "server", friendly: "Atlas hit a server error.", retryable: true };
  }
  return { kind: "unknown", friendly: "Atlas couldn't generate tasks right now.", retryable: false };
}

function freezeNarratives(narratives) {
  // Streams that were in-flight when the user navigated away got aborted in
  // useEffect cleanup. Freeze any "streaming"/"pending" status to "done" so
  // the user sees whatever partial text accumulated (no orphan cursor or
  // forever-loading placeholder). They can hit Regenerate or change tone to
  // get a fresh narrative.
  if (!narratives) return {};
  const out = {};
  Object.entries(narratives).forEach(([id, n]) => {
    if (n && (n.status === "streaming" || n.status === "pending")) {
      out[id] = { text: n.text || "", status: "done" };
    } else {
      out[id] = n;
    }
  });
  return out;
}

const { useState, useEffect, useMemo, useRef } = React;

const KIND_LABEL = {
  "region-flow": "Region flow",
  "lane-allocation": "Lane allocation",
  "commitment-risk": "Commitment risk",
  "surplus-redeploy": "Surplus redeploy",
  "deficit-procurement": "Deficit procurement",
  "implicit-commitment": "Implicit commitment",
};

const MAX_IMPLICIT_TASKS = 3;

function formatUSDFlat(n) {
  if (n == null || Number.isNaN(n)) return "—";
  return "$" + Math.round(n).toLocaleString();
}

function formatUSD(n) {
  if (n == null || Number.isNaN(n)) return "—";
  const sign = n >= 0 ? "+" : "−";
  const abs = Math.abs(Math.round(n));
  return `${sign}$${abs.toLocaleString()}`;
}

function formatPP(n) {
  if (n == null || Number.isNaN(n)) return "—";
  const sign = n > 0 ? "+" : n < 0 ? "−" : "";
  return `${sign}${Math.abs(n)} pp`;
}

function formatRegionDays(n) {
  if (n == null || Number.isNaN(n)) return "—";
  if (n === 0) return "0 region-days";
  const sign = n > 0 ? "+" : "−";
  return `${sign}${Math.abs(n)} region-days`;
}

function toneFor(value, { invert = false } = {}) {
  if (!value) return "neutral";
  const v = invert ? -value : value;
  if (v > 0) return "good";
  if (v < 0) return "bad";
  return "neutral";
}

const ACTION_DEFS = [
  {
    id: "allocate-asset",
    label: "Allocate to asset",
    short: "Allocate to asset",
    icon: "truck",
    match: (l) => l.recommendation?.action === "allocate-asset",
  },
  {
    id: "switch-brokerage",
    label: "Switch to brokerage",
    short: "Switch to brokerage",
    icon: "swap",
    match: (l) => l.recommendation?.action === "switch-brokerage",
  },
  {
    id: "reschedule",
    label: "Reschedule",
    short: "Reschedule",
    icon: "calendar",
    match: (l) => !!l.rescheduleTarget,
  },
];

function buildAgents({ task, loads, data, launched, actionableCell, cellKey }) {
  const loadActions = ACTION_DEFS
    .map((def) => {
      const ls = loads.filter(def.match);
      if (!ls.length) return null;
      const marginSum = ls.reduce((s, l) => s + (l.impact?.marginDelta || 0), 0);
      return { ...def, kind: "load", loads: ls, marginSum };
    })
    .filter(Boolean);

  const cellAgents = [];
  if (data && launched && actionableCell && cellKey) {
    const seen = new Set();
    (task.regionIds || []).forEach((rid) => {
      data.days.forEach((day, di) => {
        if (!actionableCell(rid, di)) return;
        const key = cellKey(rid, di);
        if (launched.has(key) || seen.has(key)) return;
        seen.add(key);
        cellAgents.push({
          id: "procurement-" + key,
          kind: "cell",
          label: "Launch procurement agent",
          regionId: rid,
          dayIdx: di,
          dayLabel: day.label,
          key,
        });
      });
    });
  }
  return { loadActions, cellAgents: cellAgents.slice(0, 4) };
}

// Card variant for the deterministic implicit-commitment task kind. Lighter
// than TaskCard: no KPI tiles, no agents, no LLM narrative — single CTA that
// deep-links into the Commitment Manager's Needs Review tab.
function ImplicitCommitmentCard({ task, onReview }) {
  const c = task._candidate || {};
  return (
    <div className="task-card task-card-implicit">
      <div className="task-card-header">
        <span className="task-kind-pill" data-kind={task.kind}>{KIND_LABEL[task.kind] || task.kind}</span>
        <div className="task-title">{task.title}</div>
        <div className="task-confidence" title="Detector confidence">{task.confidence}%</div>
      </div>

      <div className="task-implicit-stats">
        <span><strong>{c.loadCount || 0}</strong> loads / 90d</span>
        <span><strong>${(c.avgRatePerMile || 0).toFixed(2)}</strong>/mi avg</span>
        <span><strong>{formatUSDFlat(c.totalRevenue || 0)}</strong> revenue</span>
      </div>

      <div className="task-narrative">
        <Icon.sparkle/>
        <span>
          {c.customerName} has run this lane {c.loadCount} times in the trailing 90 days at a near-constant rate. It's behaving like a contract — confirm it should be managed as one, or dismiss if these are genuine one-offs.
        </span>
      </div>

      {task.regionIds?.length > 0 && (
        <div className="task-region-row">
          {task.regionIds.map((rid) => (
            <span key={rid} className="task-region-chip">{rid}</span>
          ))}
        </div>
      )}

      <div className="task-agents">
        <div className="task-agents-label">Review this candidate</div>
        <div className="task-agents-row">
          <div className="task-agents-group"/>
          <div className="task-agents-actions">
            <button
              className="task-agent-btn task-agent-primary"
              onClick={() => onReview && onReview(c)}
              type="button"
              title="Open Commitment Manager on the Needs Review tab focused on this candidate"
            >
              <Icon.contract/>
              <span>Review in Commitment Manager</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function TaskCard({
  task,
  loadIndex,
  regionIndex,
  data,
  launched,
  actionableCell,
  cellKey,
  expanded,
  onToggle,
  onLoadAction,
  onCellAgent,
  onAccept,
  onDismiss,
  onReviewImplicitCommitment,
  accepted,
  dismissed,
  narrative,
  narrativeStatus,
}) {
  if (task.kind === "implicit-commitment") {
    return <ImplicitCommitmentCard task={task} onReview={onReviewImplicitCommitment}/>;
  }
  const loads = task.loadIds.map((id) => loadIndex.get(id)).filter(Boolean);
  const acceptedCount = loads.filter((l) => accepted.has(l.id)).length;
  const dismissedCount = loads.filter((l) => dismissed.has(l.id)).length;
  const allAccepted = loads.length > 0 && acceptedCount === loads.length;
  const allDismissed = loads.length > 0 && dismissedCount === loads.length;
  const statusLabel = allAccepted
    ? `Accepted (${loads.length} loads)`
    : allDismissed
    ? "Dismissed"
    : null;

  const { loadActions, cellAgents } = buildAgents({
    task,
    loads,
    data,
    launched,
    actionableCell,
    cellKey,
  });
  const hasAgents = loadActions.length > 0 || cellAgents.length > 0;

  return (
    <div className={"task-card" + (allAccepted ? " is-accepted" : "") + (allDismissed ? " is-dismissed" : "")}>
      <div className="task-card-header">
        <span className="task-kind-pill" data-kind={task.kind}>{KIND_LABEL[task.kind] || task.kind}</span>
        <div className="task-title">{task.title}</div>
        <div className="task-confidence" title="Atlas confidence">{task.confidence}%</div>
      </div>

      <div className="task-kpi-row">
        <div className={"task-kpi-tile tone-" + toneFor(task.kpis.marginDelta)}>
          <div className="task-kpi-label">Margin Δ</div>
          <div className="task-kpi-value">{formatUSD(task.kpis.marginDelta)}</div>
        </div>
        <div className={"task-kpi-tile tone-" + toneFor(task.kpis.onTimeLift)}>
          <div className="task-kpi-label">On-time lift</div>
          <div className="task-kpi-value">{formatPP(task.kpis.onTimeLift)}</div>
        </div>
        <div className={"task-kpi-tile tone-" + toneFor(task.kpis.cellsOnPlanDelta)}>
          <div className="task-kpi-label">Region-days on plan</div>
          <div className="task-kpi-value">{formatRegionDays(task.kpis.cellsOnPlanDelta)}</div>
        </div>
      </div>

      <div className={"task-narrative" + (narrativeStatus === "streaming" ? " is-streaming" : "") + (narrativeStatus === "pending" ? " is-pending" : "")}>
        <Icon.sparkle/>
        <span>
          {narrative || (narrativeStatus === "error" && !narrative ? "Atlas couldn't generate the explanation." : "")}
          {narrativeStatus === "pending" && !narrative && (
            <span className="task-narrative-placeholder">Atlas is preparing the explanation…</span>
          )}
          {narrativeStatus === "streaming" && <span className="task-narrative-cursor" aria-hidden="true"/>}
        </span>
      </div>

      {task.regionIds?.length > 0 && (
        <div className="task-region-row">
          {task.regionIds.map((rid) => {
            const r = regionIndex.get(rid);
            return (
              <span key={rid} className="task-region-chip" title={r?.name || rid}>
                {r?.code || rid}
              </span>
            );
          })}
        </div>
      )}

      {!allAccepted && !allDismissed && (
        <div className="task-agents">
          <div className="task-agents-label">
            {hasAgents ? "Launch agents" : "Accept this task"}
          </div>
          <div className="task-agents-row">
            <div className="task-agents-group">
              {loadActions.map((a) => {
              const remaining = a.loads.filter((l) => !accepted.has(l.id));
              const done = remaining.length === 0;
              const IconCmp = Icon[a.icon] || Icon.bolt;
              return (
                <button
                  key={a.id}
                  className={"task-agent-btn" + (done ? " is-done" : "")}
                  onClick={() => !done && onLoadAction(task, a)}
                  disabled={done}
                  type="button"
                  title={a.label + " · " + a.loads.length + " load" + (a.loads.length === 1 ? "" : "s")}
                >
                  {done ? <Icon.check/> : <IconCmp/>}
                  <span>{a.short}</span>
                  <span className="task-agent-count">{done ? "done" : remaining.length}</span>
                </button>
              );
            })}
            {cellAgents.map((c) => {
              const region = regionIndex.get(c.regionId);
              const done = launched && launched.has(c.key);
              return (
                <button
                  key={c.id}
                  className={"task-agent-btn task-agent-cell" + (done ? " is-done" : "")}
                  onClick={() => !done && onCellAgent(task, c)}
                  disabled={done}
                  type="button"
                  title={"Launch procurement agent · " + (region?.name || c.regionId) + " · " + c.dayLabel}
                >
                  {done ? <Icon.check/> : <Icon.target/>}
                  <span>Procurement agent</span>
                  <span className="task-agent-count">{region?.code || c.regionId} · {c.dayLabel}</span>
                </button>
              );
            })}
            </div>
            <div className="task-agents-actions">
              <button
                className="task-agent-btn task-agent-dismiss"
                onClick={() => onDismiss(task)}
                type="button"
                title="Dismiss this task"
              >
                <Icon.cross/> Dismiss
              </button>
              <button
                className="task-agent-btn task-agent-primary"
                onClick={() => onAccept(task)}
                type="button"
                title={hasAgents ? "Accept all loads and launch every agent in this task" : "Accept all loads in this task"}
              >
                <Icon.check/>
                <span>Accept &amp; launch all</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="task-card-footer">
        <button className="task-expand-btn" onClick={() => onToggle(task.id)} type="button">
          <Icon.chevronDown style={{ transform: expanded ? "rotate(180deg)" : "none", transition: "transform 120ms" }}/>
          {expanded ? "Hide" : `Show ${loads.length} load${loads.length === 1 ? "" : "s"}`}
        </button>
        <div className="task-card-spacer"/>
        {statusLabel && <div className="task-status-tag">{statusLabel}</div>}
      </div>

      {expanded && (
        <div className="task-load-table">
          {loadGroupsByAction(loads).map((g) => {
            const IconCmp = Icon[g.icon] || Icon.bolt;
            return (
              <div key={g.id} className="task-load-group" data-group={g.id}>
                <div className="task-load-group-header">
                  <IconCmp/>
                  <span className="task-load-group-label">{g.label}</span>
                  <span className="task-load-group-count">{g.loads.length}</span>
                </div>
                <div className="task-load-row task-load-row-head">
                  <span>Load</span>
                  <span>Lane</span>
                  <span>Customer</span>
                  <span>TMS</span>
                  <span className="num">Margin Δ</span>
                  <span className="num">OT</span>
                </div>
                {g.loads.map((l) => (
                  <div
                    key={l.id}
                    className={
                      "task-load-row" +
                      (accepted.has(l.id) ? " is-accepted" : "") +
                      (dismissed.has(l.id) ? " is-dismissed" : "")
                    }
                  >
                    <span className="mono">{l.id}</span>
                    <span>{l.origin.market} → {l.dest.market}</span>
                    <span>{l.customer.name}</span>
                    <span>{l.currentTMS}</span>
                    <span className={"num " + (l.impact?.marginDelta >= 0 ? "tone-good" : "tone-bad")}>
                      {formatUSD(l.impact?.marginDelta || 0)}
                    </span>
                    <span className="num">{formatPP(l.impact?.onTimeLift || 0)}</span>
                  </div>
                ))}
              </div>
            );
          })}
          {cellAgents.length > 0 && (
            <div className="task-load-group task-load-group-cells" data-group="procurement">
              <div className="task-load-group-header">
                <Icon.target/>
                <span className="task-load-group-label">Procurement agents</span>
                <span className="task-load-group-count">{cellAgents.length}</span>
              </div>
              <div className="task-cell-list">
                {cellAgents.map((c) => {
                  const region = regionIndex.get(c.regionId);
                  const isLaunched = launched && launched.has(c.key);
                  return (
                    <div key={c.id} className={"task-cell-item" + (isLaunched ? " is-launched" : "")}>
                      <Icon.pin/>
                      <span className="task-cell-region">{region?.name || c.regionId}</span>
                      <span className="task-cell-day">{c.dayLabel}</span>
                      {isLaunched && <span className="task-cell-tag">launched</span>}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function loadGroupsByAction(loads) {
  const allocate = [];
  const switchB = [];
  const reschedule = [];
  const other = [];
  loads.forEach((l) => {
    const action = l.recommendation?.action;
    if (action === "allocate-asset") allocate.push(l);
    else if (action === "switch-brokerage") switchB.push(l);
    else if (l.rescheduleTarget) reschedule.push(l);
    else other.push(l);
  });
  return [
    allocate.length && { id: "allocate-asset", label: "Allocate to asset", icon: "truck", loads: allocate },
    switchB.length && { id: "switch-brokerage", label: "Switch to brokerage", icon: "swap", loads: switchB },
    reschedule.length && { id: "reschedule", label: "Reschedule", icon: "calendar", loads: reschedule },
    other.length && { id: "other", label: "Keep as-is", icon: "dot", loads: other },
  ].filter(Boolean);
}

export function TasksManager({
  data,
  commitments,
  acceptedLoads,
  dismissedLoads,
  setAcceptedLoads,
  setDismissedLoads,
  launched,
  launchAgent,
  cellKey,
  actionableCell,
  logAction,
  showToast,
  selectedFleet,
  implicitCommitments = [],
  onReviewImplicitCommitment,
}) {
  const cachedForThisFleet = _persistedState && _persistedState.fleetId === selectedFleet?.id ? _persistedState : null;
  const [tasks, setTasks] = useState(() => cachedForThisFleet?.tasks || []);
  const [loading, setLoading] = useState(() => !(cachedForThisFleet?.tasks?.length));
  const [error, setError] = useState(null);
  const [generatedAt, setGeneratedAt] = useState(() => cachedForThisFleet?.generatedAt || null);
  const [expandedId, setExpandedId] = useState(null);
  const [usedMock, setUsedMock] = useState(() => cachedForThisFleet?.usedMock || false);
  const [tone, setTone] = useState(() => cachedForThisFleet?.tone || "normal");
  // Per-task narrative state: { [taskId]: { text, status } } where status is
  // "pending" | "streaming" | "done" | "error".
  const [narratives, setNarratives] = useState(() => freezeNarratives(cachedForThisFleet?.narratives));
  const [loadingMessage, setLoadingMessage] = useState(LOADING_MESSAGES[0]);
  const [retryStatus, setRetryStatus] = useState(null);
  const [impact, setImpact] = useState(() => _impactCache || INITIAL_IMPACT);
  const abortRef = useRef(null);
  const reqIdRef = useRef(0);
  const narrativeAbortsRef = useRef(new Map());

  // Cycle through loading messages every 2s while Atlas is working. Reshuffles
  // each time loading starts so funny lines don't always land at the same spot.
  useEffect(() => {
    if (!loading) return;
    const cycle = shuffleCopy(LOADING_MESSAGES);
    let i = 0;
    setLoadingMessage(cycle[0]);
    const interval = setInterval(() => {
      i = (i + 1) % cycle.length;
      setLoadingMessage(cycle[i]);
    }, LOADING_MESSAGE_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [loading]);

  // Mirror state into the session cache so tab-switch + return restores it.
  useEffect(() => {
    _persistedState = { tasks, narratives, tone, generatedAt, usedMock, fleetId: selectedFleet?.id };
  }, [tasks, narratives, tone, generatedAt, usedMock, selectedFleet?.id]);

  // Persist the cumulative impact separately from _persistedState so it
  // survives Regenerate (which wipes tasks/narratives but should NOT wipe
  // accumulated wins).
  useEffect(() => {
    _impactCache = impact;
  }, [impact]);

  const loadIndex = useMemo(() => {
    const m = new Map();
    LOAD_DATA.loads.forEach((l) => m.set(l.id, l));
    return m;
  }, []);

  // Build synthetic task cards from deterministically-detected implicit
  // commitments. Capped so they don't drown the LLM-bundled tasks. These
  // never go through the narrative-streaming path.
  const implicitTasks = useMemo(() => {
    return (implicitCommitments || []).slice(0, MAX_IMPLICIT_TASKS).map((c) => ({
      id: `implicit-${c.id}`,
      title: `Review ${c.loadCount} repeat ${c.customerName} loads on ${c.origin}→${c.destination}`,
      kind: "implicit-commitment",
      loadIds: c.sampleLoadIds || [],
      regionIds: [c.originRegion, c.destinationRegion].filter(Boolean),
      kpis: { marginDelta: 0, onTimeLift: 0, cellsOnPlanDelta: 0 },
      confidence: c.confidence,
      _candidate: c,
    }));
  }, [implicitCommitments]);

  const regionIndex = useMemo(() => {
    const m = new Map();
    data.regions.forEach((r) => m.set(r.id, r));
    return m;
  }, [data.regions]);

  const cancelAllNarrativeStreams = () => {
    narrativeAbortsRef.current.forEach((c) => c.abort());
    narrativeAbortsRef.current.clear();
  };

  // Compute the agent context for one task — load-action groups + procurement
  // cells — so the narrative call can describe every action the task will
  // trigger, not just the loads.
  const buildAgentsForTask = (task) => {
    const taskLoads = task.loadIds.map((id) => loadIndex.get(id)).filter(Boolean);
    return buildAgents({
      task,
      loads: taskLoads,
      data,
      launched,
      actionableCell,
      cellKey,
    });
  };

  const startNarrativeStreams = (taskList, currentTone, opts = {}) => {
    const { useMock } = opts;
    cancelAllNarrativeStreams();
    // Reset all to pending
    setNarratives((prev) => {
      const next = { ...prev };
      taskList.forEach((t) => { next[t.id] = { text: "", status: "pending" }; });
      return next;
    });

    if (useMock) {
      // Synchronous mock narratives — no stream, just write text after a tiny
      // delay so the UI still gets a "pending → done" transition.
      taskList.forEach((t, i) => {
        setTimeout(() => {
          const text = mockNarrative({ task: t, tone: currentTone, loadIndex, agents: buildAgentsForTask(t) });
          setNarratives((prev) => ({ ...prev, [t.id]: { text, status: "done" } }));
        }, 200 + i * 120);
      });
      return;
    }

    taskList.forEach((t, i) => {
      setTimeout(() => {
        const controller = new AbortController();
        narrativeAbortsRef.current.set(t.id, controller);
        const agents = buildAgentsForTask(t);
        setNarratives((prev) => ({ ...prev, [t.id]: { text: "", status: "streaming" } }));
        streamTaskNarrative({
          task: t,
          tone: currentTone,
          loadIndex,
          agents,
          signal: controller.signal,
          onChunk: (delta) => {
            setNarratives((prev) => {
              const cur = prev[t.id] || { text: "", status: "streaming" };
              return { ...prev, [t.id]: { text: cur.text + delta, status: "streaming" } };
            });
          },
        })
          .then(({ text }) => {
            if (controller.signal.aborted) return;
            setNarratives((prev) => ({ ...prev, [t.id]: { text, status: "done" } }));
          })
          .catch((err) => {
            if (controller.signal.aborted) return;
            // Fall back to mock narrative on per-task error so the card isn't blank.
            const fallback = mockNarrative({ task: t, tone: currentTone, loadIndex, agents });
            setNarratives((prev) => ({ ...prev, [t.id]: { text: fallback, status: "error" } }));
            // eslint-disable-next-line no-console
            console.warn("Atlas narrative failed for task", t.id, err);
          });
      }, i * NARRATIVE_STAGGER_MS);
    });
  };

  const runGenerate = (opts = {}) => {
    const reqId = ++reqIdRef.current;
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);

    const fallbackToMock = () => {
      const mocks = mockTasks({
        network: data,
        loads: LOAD_DATA.loads,
        accepted: acceptedLoads,
        dismissed: dismissedLoads,
      });
      if (reqId !== reqIdRef.current) return;
      setTasks(mocks);
      setUsedMock(true);
      setGeneratedAt(new Date());
      setLoading(false);
      startNarrativeStreams(mocks, tone, { useMock: true });
    };

    const RETRY_BACKOFF_MS = [4000, 10000]; // up to 3 attempts total
    (async () => {
      for (let attempt = 0; attempt <= RETRY_BACKOFF_MS.length; attempt++) {
        try {
          const { tasks: result } = await generateTasks({
            network: data,
            loads: LOAD_DATA.loads,
            commitments,
            accepted: acceptedLoads,
            dismissed: dismissedLoads,
            signal: controller.signal,
          });
          if (reqId !== reqIdRef.current) return;
          setRetryStatus(null);
          setTasks(result);
          setUsedMock(false);
          setGeneratedAt(new Date());
          setLoading(false);
          startNarrativeStreams(result, tone, { useMock: false });
          return;
        } catch (err) {
          if (controller.signal.aborted || reqId !== reqIdRef.current) return;
          if (err?.code === "MISSING_KEY") {
            setRetryStatus(null);
            fallbackToMock();
            return;
          }
          const info = classifyError(err);
          const isLastAttempt = attempt >= RETRY_BACKOFF_MS.length;
          if (!info.retryable || isLastAttempt) {
            setRetryStatus(null);
            setError(info.friendly);
            setLoading(false);
            return;
          }
          const waitMs = RETRY_BACKOFF_MS[attempt];
          setRetryStatus(`${info.friendly} Retrying in ${Math.round(waitMs / 1000)}s (attempt ${attempt + 2} of ${RETRY_BACKOFF_MS.length + 1})…`);
          await new Promise((res) => {
            const id = setTimeout(res, waitMs);
            controller.signal.addEventListener("abort", () => { clearTimeout(id); res(); }, { once: true });
          });
          if (controller.signal.aborted || reqId !== reqIdRef.current) return;
        }
      }
    })();
  };

  useEffect(() => {
    const valid = _persistedState
      && _persistedState.fleetId === selectedFleet?.id
      && _persistedState.tasks?.length;
    if (!valid) {
      runGenerate();
    }
    return () => {
      if (abortRef.current) abortRef.current.abort();
      cancelAllNarrativeStreams();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedFleet?.id]);

  // When the operator switches tone, re-stream every visible task's narrative
  // in the new voice. Uses a ref-compare instead of "first mount" so that
  // React 19 StrictMode's double-invoked effects, and tab-switch remounts that
  // hydrate from cache, don't trigger spurious re-streams.
  const lastToneRef = useRef(tone);
  useEffect(() => {
    if (lastToneRef.current === tone) return;
    lastToneRef.current = tone;
    if (!tasks.length) return;
    startNarrativeStreams(tasks, tone, { useMock: usedMock });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tone]);

  const onAccept = (task) => {
    // Count only the NEW loads/agents this click will add (so re-accepting an
    // already-accepted task doesn't inflate the scoreboard).
    const newLoadIds = task.loadIds.filter((id) => !acceptedLoads.has(id));
    let newCellCount = 0;
    if (data && launched && actionableCell && cellKey) {
      const seen = new Set();
      (task.regionIds || []).forEach((rid) => {
        data.days.forEach((_d, di) => {
          if (!actionableCell(rid, di)) return;
          const key = cellKey(rid, di);
          if (launched.has(key) || seen.has(key)) return;
          seen.add(key);
          newCellCount++;
        });
      });
    }
    // Prorate margin by the share of loads being added this click.
    const totalLoads = task.loadIds.length;
    const proRatedMargin = totalLoads > 0
      ? (task.kpis?.marginDelta || 0) * (newLoadIds.length / totalLoads)
      : 0;
    if (newLoadIds.length > 0 || newCellCount > 0) {
      setImpact((prev) => addImpact(prev, {
        tasks: 1,
        loads: newLoadIds.length,
        margin: proRatedMargin,
        procAgents: newCellCount,
        regionDays: task.kpis?.cellsOnPlanDelta || 0,
      }));
    }

    setAcceptedLoads((prev) => {
      const next = new Set(prev);
      task.loadIds.forEach((id) => next.add(id));
      return next;
    });
    setDismissedLoads((prev) => {
      if (!task.loadIds.some((id) => prev.has(id))) return prev;
      const next = new Set(prev);
      task.loadIds.forEach((id) => next.delete(id));
      return next;
    });
    // Also launch any procurement agents on cells the task touches.
    if (data && launched && actionableCell && cellKey && launchAgent) {
      const seen = new Set();
      (task.regionIds || []).forEach((rid) => {
        data.days.forEach((_d, di) => {
          if (!actionableCell(rid, di)) return;
          const key = cellKey(rid, di);
          if (launched.has(key) || seen.has(key)) return;
          seen.add(key);
          launchAgent(rid, di);
        });
      });
    }
    if (logAction) {
      logAction({
        icon: "sparkle",
        source: "Atlas Tasks",
        title: `Accepted task · ${task.title}`,
        detail: `${task.loadIds.length} loads · ${formatUSD(task.kpis.marginDelta)} margin`,
        count: task.loadIds.length,
      });
    }
    if (showToast) showToast(`Accepted ${task.loadIds.length} loads`, task.loadIds.length);
  };

  const onLoadAction = (task, action) => {
    const ids = action.loads.map((l) => l.id);
    const newLoads = action.loads.filter((l) => !acceptedLoads.has(l.id));
    const marginAdded = newLoads.reduce((s, l) => s + (l.impact?.marginDelta || 0), 0);
    if (newLoads.length > 0) {
      setImpact((prev) => addImpact(prev, {
        tasks: 0,
        loads: newLoads.length,
        margin: marginAdded,
        procAgents: 0,
        regionDays: 0,
      }));
    }
    setAcceptedLoads((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => next.add(id));
      return next;
    });
    setDismissedLoads((prev) => {
      if (!ids.some((id) => prev.has(id))) return prev;
      const next = new Set(prev);
      ids.forEach((id) => next.delete(id));
      return next;
    });
    if (logAction) {
      logAction({
        icon: action.icon,
        source: "Atlas Tasks",
        title: `${action.label} · ${ids.length} load${ids.length === 1 ? "" : "s"}`,
        detail: `${task.title} · ${formatUSD(action.marginSum)} margin`,
        count: ids.length,
      });
    }
    if (showToast) showToast(`${action.label} · ${ids.length} load${ids.length === 1 ? "" : "s"}`, ids.length);
  };

  const onCellAgent = (task, agent) => {
    if (launched && launched.has(agent.key)) return;
    setImpact((prev) => addImpact(prev, { tasks: 0, loads: 0, margin: 0, procAgents: 1, regionDays: 0 }));
    if (launchAgent) launchAgent(agent.regionId, agent.dayIdx);
    if (logAction) {
      logAction({
        icon: "target",
        source: "Atlas Tasks",
        title: `Launched procurement agent · ${agent.regionId} · ${agent.dayLabel}`,
        detail: task.title,
        count: 1,
      });
    }
    if (showToast) showToast(`Procurement agent launched`, 1);
  };

  const onDismiss = (task) => {
    setDismissedLoads((prev) => {
      const next = new Set(prev);
      task.loadIds.forEach((id) => next.add(id));
      return next;
    });
    if (showToast) showToast("Task dismissed");
  };

  const onToggle = (id) => setExpandedId((cur) => (cur === id ? null : id));

  return (
    <div className="tasks-page">
      {(impact.tasks > 0 || impact.loads > 0 || impact.procAgents > 0) && (
        <div className="tasks-impact" role="region" aria-label="Session impact">
          <div className="tasks-impact-head">
            <span className="tasks-impact-title">Session impact</span>
            <span className="tasks-impact-sub">since {impact.firstAt ? new Date(impact.firstAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "now"}</span>
          </div>
          <div className="tasks-impact-tiles">
            <div className="tasks-impact-tile tone-good">
              <div className="tasks-impact-val">{formatUSD(impact.margin)}</div>
              <div className="tasks-impact-label">Margin recovered</div>
            </div>
            <div className="tasks-impact-tile tone-good">
              <div className="tasks-impact-val">{formatDuration(timeSavedSeconds(impact))}</div>
              <div className="tasks-impact-label">Analyst time saved</div>
            </div>
            <div className="tasks-impact-tile">
              <div className="tasks-impact-val">{impact.tasks}</div>
              <div className="tasks-impact-label">Tasks completed</div>
            </div>
            <div className="tasks-impact-tile">
              <div className="tasks-impact-val">{impact.loads}</div>
              <div className="tasks-impact-label">Loads handled</div>
            </div>
            <div className="tasks-impact-tile">
              <div className="tasks-impact-val">{impact.procAgents}</div>
              <div className="tasks-impact-label">Agents launched</div>
            </div>
            <div className="tasks-impact-tile">
              <div className="tasks-impact-val">{impact.regionDays >= 0 ? "+" : ""}{impact.regionDays}</div>
              <div className="tasks-impact-label">Region-days on plan</div>
            </div>
          </div>
        </div>
      )}
      <div className="tasks-header">
        <div className="tasks-header-text">
          <div className="tasks-title">
            <Icon.sparkle/> Atlas tasks
          </div>
          <div className="tasks-sub">
            {loading
              ? (retryStatus || loadingMessage)
              : tasks.length
              ? `${tasks.length} task${tasks.length === 1 ? "" : "s"} · ${usedMock ? "demo bundles (no API key)" : "live from Atlas"}${generatedAt ? ` · generated ${generatedAt.toLocaleTimeString()}` : ""}`
              : "No task-worthy bundles right now."}
          </div>
        </div>
        <div className="tasks-header-actions">
          <div className="tone-toggle" role="tablist" aria-label="Atlas explanation tone">
            {TONE_VALUES.map((v) => (
              <button
                key={v}
                role="tab"
                aria-selected={tone === v}
                className={"tone-toggle-btn" + (tone === v ? " on" : "")}
                onClick={() => setTone(v)}
                type="button"
                title={TONE_DESC[v]}
              >
                {TONE_LABELS[v]}
              </button>
            ))}
          </div>
          <button
            className="btn btn-secondary"
            onClick={() => runGenerate()}
            disabled={loading}
            type="button"
          >
            {loading ? <Spinner/> : <Icon.swap/>}
            Regenerate
          </button>
        </div>
      </div>

      {loading && !tasks.length && (
        <div className="tasks-loading">
          <Spinner/>
          <span>{retryStatus || loadingMessage}</span>
        </div>
      )}

      {!loading && error && (
        <div className="tasks-error">
          <div className="title"><Icon.warn/> Atlas needs a moment</div>
          <div className="detail">{error}</div>
          <button className="btn btn-secondary btn-sm" onClick={() => runGenerate()} type="button">
            <Icon.swap/> Retry
          </button>
        </div>
      )}

      {!loading && !error && !tasks.length && implicitTasks.length === 0 && (
        <div className="tasks-empty">
          <Icon.sparkle/>
          <div>Atlas didn't find any task-worthy bundles right now. The network looks well-aligned, or every promising opportunity has already been actioned.</div>
        </div>
      )}

      <div className="tasks-list">
        {tasks.map((t) => {
          const n = narratives[t.id] || { text: "", status: "pending" };
          return (
            <TaskCard
              key={t.id}
              task={t}
              loadIndex={loadIndex}
              regionIndex={regionIndex}
              data={data}
              launched={launched}
              actionableCell={actionableCell}
              cellKey={cellKey}
              expanded={expandedId === t.id}
              onToggle={onToggle}
              onLoadAction={onLoadAction}
              onCellAgent={onCellAgent}
              onAccept={onAccept}
              onDismiss={onDismiss}
              accepted={acceptedLoads}
              dismissed={dismissedLoads}
              narrative={n.text}
              narrativeStatus={n.status}
            />
          );
        })}
        {implicitTasks.map((t) => (
          <TaskCard
            key={t.id}
            task={t}
            loadIndex={loadIndex}
            regionIndex={regionIndex}
            data={data}
            launched={launched}
            actionableCell={actionableCell}
            cellKey={cellKey}
            expanded={false}
            onToggle={() => {}}
            onLoadAction={() => {}}
            onCellAgent={() => {}}
            onAccept={() => {}}
            onDismiss={() => {}}
            onReviewImplicitCommitment={onReviewImplicitCommitment}
            accepted={acceptedLoads}
            dismissed={dismissedLoads}
            narrative=""
            narrativeStatus="done"
          />
        ))}
      </div>
    </div>
  );
}
