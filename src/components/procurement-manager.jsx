import React from "react";
import { Icon, Spinner } from "./icons.jsx";
import { recommendationScore, ConfidencePill } from "./explainer.jsx";
import { isAllFleets } from "../data/fleets.js";
import { FleetScopeBanner } from "./fleet-scope-banner.jsx";

const { useState, useEffect, useMemo, useRef } = React;

// ——— Mock agent pacing (matches app.jsx) ———
const AGENT_STEP_MS = 4000;

// Deterministic pseudo-random so agent "activity" is stable across re-renders.
function hash32(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0);
}
function pick(seed, arr) { return arr[seed % arr.length]; }

const CARRIERS = [
  "DSV", "Schneider", "Knight-Swift", "Werner", "J.B. Hunt",
  "Landstar", "XPO", "Old Dominion", "Hub Group", "C.H. Robinson",
  "ArcBest", "Ryder", "Estes", "Saia",
];
const LANES_HINT = [
  "Spot market", "Dedicated contract", "EDI tender", "Broker network",
  "Partner fleet", "Load board", "Direct carrier",
];

// Format seconds as "1m 23s" / "12s"
function formatDur(sec) {
  if (sec < 60) return Math.max(0, Math.round(sec)) + "s";
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m + "m " + (s < 10 ? "0" : "") + s + "s";
}
function formatAgo(ts, now) {
  const s = Math.max(1, Math.floor((now - ts) / 1000));
  if (s < 60) return s + "s ago";
  const m = Math.floor(s / 60);
  if (m < 60) return m + "m ago";
  return Math.floor(m / 60) + "h ago";
}

// ——— Derive a single agent's state from launched timestamp + cell ———
function deriveAgent({ regionId, dayIdx, launchTs, data, now, paused, cancelled, pausedElapsed }) {
  const region = data.regions.find(r => r.id === regionId);
  const day = data.days[dayIdx];
  const cell = data.cells[regionId][dayIdx];
  const short = Math.max(0, cell.target - cell.balance);
  const committed = Math.min(cell.customerLoadsIncoming || 0, short);
  const toProcure = Math.max(0, short - committed);
  const surplus = Math.max(0, cell.balance - cell.target);
  const mode = toProcure > 0 ? "procure" : "rebalance";
  const totalUnits = mode === "procure" ? toProcure : surplus;

  const rawElapsed = now - launchTs;
  const effectiveElapsed = paused ? pausedElapsed : rawElapsed;
  const securedUnits = cancelled
    ? Math.min(totalUnits, Math.floor(effectiveElapsed / AGENT_STEP_MS))
    : Math.min(totalUnits, Math.floor(effectiveElapsed / AGENT_STEP_MS));
  const done = !cancelled && !paused && securedUnits >= totalUnits && totalUnits > 0;
  const etaSec = paused || cancelled ? 0 : Math.max(0, (totalUnits - securedUnits) * AGENT_STEP_MS / 1000);
  const pct = totalUnits > 0 ? (securedUnits / totalUnits) : 1;

  // Status state machine
  let status;
  if (cancelled) status = "cancelled";
  else if (paused) status = "paused";
  else if (done) status = "complete";
  else if (securedUnits === 0) status = "scanning";
  else if (securedUnits < totalUnits) status = "bidding";
  else status = "complete";

  // Current activity line — deterministic by agent key + step
  const seed = hash32(regionId + ":" + dayIdx + ":" + securedUnits);
  const carrier = pick(seed, CARRIERS);
  const lane = pick(seed >> 3, LANES_HINT);
  const nextStepSec = paused || cancelled || done ? 0 : Math.max(0, AGENT_STEP_MS - (effectiveElapsed % AGENT_STEP_MS)) / 1000;

  let activity;
  if (status === "cancelled") activity = "Agent cancelled · " + securedUnits + " of " + totalUnits + " secured before stop";
  else if (status === "paused") activity = "Paused · waiting to resume · " + securedUnits + " / " + totalUnits + " secured";
  else if (status === "complete") activity = "All " + totalUnits + " lane" + (totalUnits !== 1 ? "s" : "") + " secured · awaiting tender confirmation";
  else if (status === "scanning") activity = "Scanning " + lane.toLowerCase() + " · shortlisting carriers";
  else activity = "Bid accepted · " + carrier + " · next lane in " + Math.ceil(nextStepSec) + "s";

  const rate = mode === "procure" ? (1.72 + ((seed % 27) / 100)) : (1.95 + ((seed % 19) / 100));

  // Upstream per-lane confidence (mirror of
  // network_management_recommendations.score). Sourced via the shared
  // helper so the Balance-Manager deep-dive and Procurement agents show
  // the same number for the same region-day.
  const confidence = recommendationScore(region, day, mode === "procure" ? "procure" : "broker");

  return {
    key: regionId + ":" + dayIdx,
    regionId,
    region,
    dayIdx,
    day,
    cell,
    mode,
    launchTs,
    status,
    securedUnits,
    totalUnits,
    pct,
    done,
    etaSec,
    activity,
    carrier,
    lane,
    rate,
    confidence,
  };
}

// ——— Per-agent event log (synthetic, deterministic) ———
function buildEventLog(agent) {
  const events = [];
  events.push({
    t: agent.launchTs,
    kind: "launch",
    title: "Agent launched",
    detail: agent.mode === "procure"
      ? "Target " + agent.totalUnits + " load" + (agent.totalUnits !== 1 ? "s" : "") + " · " + agent.region.name + " · " + agent.day.full
      : "Redeploy " + agent.totalUnits + " surplus driver" + (agent.totalUnits !== 1 ? "s" : "") + " · " + agent.region.name,
  });
  for (let i = 0; i < agent.securedUnits; i++) {
    const stepTs = agent.launchTs + (i + 1) * AGENT_STEP_MS;
    const seed = hash32(agent.key + ":evt:" + i);
    const carrier = pick(seed, CARRIERS);
    const rate = (1.72 + ((seed % 27) / 100)).toFixed(2);
    events.push({
      t: stepTs,
      kind: agent.mode === "procure" ? "won" : "redeploy",
      title: agent.mode === "procure"
        ? "Bid accepted · " + carrier
        : "Driver redeployed · lane " + agent.region.code + " → adjacent",
      detail: agent.mode === "procure"
        ? "Lane secured · $" + rate + "/mi · asset carrier"
        : "Utilization + 1 · broker load pulled in-house",
    });
  }
  if (agent.status === "complete") {
    events.push({
      t: agent.launchTs + agent.totalUnits * AGENT_STEP_MS,
      kind: "complete",
      title: "All lanes secured",
      detail: "Tender confirmations pending",
    });
  }
  return events.reverse();
}

// ——— Mock "idle agents": planning / monitoring agents always running in background.
// These aren't per-cell procurement agents, they're other agents in the system the
// operator wants to see in one place.
function buildIdleAgents(data, now) {
  const seedTs = now - 12 * 60 * 1000;
  return [
    {
      key: "idle:optimizer",
      kind: "idle",
      title: "Network Optimizer",
      subtitle: "Re-solves plan on new tender / telematics input",
      status: "active",
      mode: "system",
      activity: "Next solve in 4m · last run processed " + data.meta.totalLoads + " loads",
      launchTs: seedTs - 47 * 60 * 1000,
      icon: "bolt",
      throughput: "12 runs / hr",
    },
    {
      key: "idle:ediwatch",
      kind: "idle",
      title: "EDI Tender Watcher",
      subtitle: "Scores inbound customer tenders in real time",
      status: "active",
      mode: "system",
      activity: "Streaming · 3 new tenders in last 5 min",
      launchTs: seedTs - 2 * 60 * 60 * 1000,
      icon: "edi",
      throughput: "avg 28/hr",
    },
    {
      key: "idle:ratesense",
      kind: "idle",
      title: "Spot-Rate Sensor",
      subtitle: "Monitors lane rates · alerts on >8% moves",
      status: "active",
      mode: "system",
      activity: "Stable · 14 lanes tracked",
      launchTs: seedTs - 4 * 60 * 60 * 1000,
      icon: "trend",
      throughput: "24 samples / hr",
    },
    {
      key: "idle:hos",
      kind: "idle",
      title: "HOS Compliance",
      subtitle: "Tracks driver hours · flags risk",
      status: "warn",
      mode: "system",
      activity: "3 drivers approaching HOS limit within 4h",
      launchTs: seedTs - 30 * 60 * 1000,
      icon: "shield",
      throughput: "67 drivers tracked",
    },
  ];
}

// ——— Small UI atoms ———
function StatusPill({ status }) {
  const map = {
    scanning:  { cls: "info",   lbl: "Scanning",  anim: true  },
    bidding:   { cls: "accent", lbl: "Bidding",   anim: true  },
    complete:  { cls: "ok",     lbl: "Complete",  anim: false },
    paused:    { cls: "warn",   lbl: "Paused",    anim: false },
    cancelled: { cls: "muted",  lbl: "Cancelled", anim: false },
    active:    { cls: "ok",     lbl: "Active",    anim: true  },
    warn:      { cls: "warn",   lbl: "Attention", anim: true  },
  };
  const m = map[status] || map.scanning;
  return (
    <span className={"pm-status pm-status-" + m.cls + (m.anim ? " live" : "")}>
      <span className="pm-status-dot"/>
      {m.lbl}
    </span>
  );
}

function ModeChip({ mode }) {
  if (mode === "procure")    return <span className="pm-mode-chip procure"><Icon.target/>Procure</span>;
  if (mode === "rebalance")  return <span className="pm-mode-chip rebalance"><Icon.swap/>Rebalance</span>;
  return <span className="pm-mode-chip system"><Icon.bolt/>System</span>;
}

function ProgressBar({ pct, status }) {
  const toneClass =
    status === "complete" ? "ok" :
    status === "cancelled" ? "muted" :
    status === "paused" ? "warn" : "primary";
  return (
    <div className="pm-progress">
      <div className={"pm-progress-fill tone-" + toneClass} style={{ width: (Math.min(1, Math.max(0, pct)) * 100) + "%" }}/>
    </div>
  );
}

// ——— Inspect drawer (per-agent timeline) ———
function InspectDrawer({ agent, onClose, onPause, onResume, onCancel, onRelaunch }) {
  if (!agent) return null;
  const events = buildEventLog(agent);
  return (
    <div className="lm-drawer-wrap" onClick={onClose}>
      <div className="pm-drawer" onClick={e => e.stopPropagation()}>
        <div className="pm-drawer-head">
          <div>
            <div className="pm-drawer-kicker">
              <code>{agent.region.code}</code>
              <span className="pm-sep">·</span>
              <span>{agent.day.full}</span>
              <span className="pm-sep">·</span>
              <ModeChip mode={agent.mode}/>
            </div>
            <div className="pm-drawer-title">
              {agent.mode === "procure"
                ? `Procure ${agent.totalUnits} load${agent.totalUnits !== 1 ? "s" : ""} into ${agent.region.name}`
                : `Redeploy ${agent.totalUnits} surplus driver${agent.totalUnits !== 1 ? "s" : ""} from ${agent.region.name}`}
            </div>
            <div className="pm-drawer-sub">
              Target ${agent.rate.toFixed(2)}/mi · started {formatAgo(agent.launchTs, Date.now())}
            </div>
          </div>
          <button className="lm-drawer-close" onClick={onClose}><Icon.cross/></button>
        </div>

        <div className="pm-drawer-body">
          {/* Live status banner */}
          <div className="pm-banner pm-drawer-banner">
            <div className="pm-banner-l">
              <div className={"pm-banner-icon tone-" + (agent.status === "complete" ? "success" : agent.status === "cancelled" ? "neutral" : "primary")}>
                {agent.status === "complete" ? <Icon.check/> : agent.status === "cancelled" ? <Icon.cross/> : <Spinner/>}
              </div>
              <div>
                <div className="pm-banner-title">
                  <StatusPill status={agent.status}/>
                  <span className="pm-drawer-activity">{agent.activity}</span>
                </div>
                <div className="pm-banner-sub">
                  {agent.securedUnits} of {agent.totalUnits} lane{agent.totalUnits !== 1 ? "s" : ""} secured
                  {agent.status !== "complete" && agent.status !== "cancelled" && " · ETA " + formatDur(agent.etaSec)}
                </div>
              </div>
            </div>
            <div className="pm-banner-r">
              {agent.status === "paused" && (
                <button className="btn btn-primary" onClick={() => onResume(agent.key)}>
                  <Icon.check/> Resume
                </button>
              )}
              {(agent.status === "scanning" || agent.status === "bidding") && (
                <>
                  <button className="btn btn-secondary" onClick={() => onPause(agent.key)}>Pause</button>
                  <button className="btn btn-secondary" style={{color:"var(--danger)"}} onClick={() => onCancel(agent.key)}>Cancel</button>
                </>
              )}
              {(agent.status === "cancelled" || agent.status === "complete") && (
                <button className="btn btn-secondary" onClick={() => onRelaunch(agent.key)}>
                  <Icon.bolt/> Relaunch
                </button>
              )}
            </div>
          </div>

          <div className="pm-progress pm-drawer-progress">
            <div className={"pm-progress-fill tone-" + (agent.status === "complete" ? "ok" : agent.status === "cancelled" ? "muted" : "primary")}
                 style={{width: (agent.pct * 100) + "%"}}/>
          </div>

          <div className="pm-drawer-grid">
            <div><div className="pm-dd-l">Region</div><div className="pm-dd-v">{agent.region.name}{agent.region.hub && <span className="hub-tag">HUB</span>}</div></div>
            <div><div className="pm-dd-l">Cluster</div><div className="pm-dd-v">{agent.region.cluster}</div></div>
            <div><div className="pm-dd-l">Day</div><div className="pm-dd-v">{agent.day.full}</div></div>
            <div><div className="pm-dd-l">Target capacity</div><div className="pm-dd-v">{agent.cell.target}</div></div>
            <div><div className="pm-dd-l">In-plan balance</div><div className="pm-dd-v">{agent.cell.balance}</div></div>
            <div><div className="pm-dd-l">Customer tenders</div><div className="pm-dd-v">{agent.cell.customerLoadsIncoming || 0}</div></div>
            <div><div className="pm-dd-l">Target rate</div><div className="pm-dd-v">${agent.rate.toFixed(2)}/mi</div></div>
            <div><div className="pm-dd-l">Source</div><div className="pm-dd-v">{agent.lane}</div></div>
          </div>

          <div className="pm-timeline">
            <div className="pm-timeline-head">Activity timeline</div>
            {events.map((e, i) => (
              <div key={i} className={"pm-timeline-row pm-tl-" + e.kind}>
                <div className="pm-timeline-dot"/>
                <div className="pm-timeline-body">
                  <div className="pm-timeline-title">{e.title}</div>
                  <div className="pm-timeline-detail">{e.detail}</div>
                </div>
                <div className="pm-timeline-time">{formatAgo(e.t, Date.now())}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ——— Main component ———
function ProcurementManager({ data: rawData, launched, setLaunched, logAction, showToast, updateTweak, actionableCell, selectedFleet, extraBackgroundAgents = [] }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Phase 2 fleet scope. Mirror CommandCenter — narrow regions for local
  // fleets so agents/idle queues only show the fleet's home region.
  const data = useMemo(() => {
    if (isAllFleets(selectedFleet) || selectedFleet?.scope !== "local") return rawData;
    return {
      ...rawData,
      regions: rawData.regions.filter(r => r.id === selectedFleet.regionId),
    };
  }, [rawData, selectedFleet]);

  const [tab, setTab] = useState("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(new Set());
  const [pausedKeys, setPausedKeys] = useState(new Map());   // key → { pausedAt, pausedElapsed }
  const [cancelledKeys, setCancelledKeys] = useState(new Set());
  const [inspectKey, setInspectKey] = useState(null);
  const [sortBy, setSortBy] = useState("progress"); // progress | eta | region | launched

  // Derive all per-cell procurement agents
  const agents = useMemo(() => {
    const arr = [];
    launched.forEach((launchTs, key) => {
      const [regionId, dayIdxStr] = key.split(":");
      const dayIdx = parseInt(dayIdxStr, 10);
      const paused = pausedKeys.has(key);
      const pausedInfo = pausedKeys.get(key);
      const cancelled = cancelledKeys.has(key);
      arr.push(deriveAgent({
        regionId, dayIdx, launchTs, data, now,
        paused, cancelled,
        pausedElapsed: pausedInfo ? pausedInfo.pausedElapsed : 0,
      }));
    });
    return arr;
  }, [launched, now, pausedKeys, cancelledKeys, data]);

  const idleAgents = useMemo(() => buildIdleAgents(data, now), [data, now]);

  // KPIs
  const kpis = useMemo(() => {
    const running = agents.filter(a => a.status === "scanning" || a.status === "bidding").length;
    const complete = agents.filter(a => a.status === "complete").length;
    const paused = agents.filter(a => a.status === "paused").length;
    const cancelled = agents.filter(a => a.status === "cancelled").length;
    const secured = agents.reduce((s, a) => s + a.securedUnits, 0);
    const outstanding = agents.reduce((s, a) => s + Math.max(0, a.totalUnits - a.securedUnits), 0);
    const avgEta = running > 0
      ? agents.filter(a => a.status === "scanning" || a.status === "bidding")
              .reduce((s, a) => s + a.etaSec, 0) / running
      : 0;
    return { running, complete, paused, cancelled, secured, outstanding, avgEta, total: agents.length };
  }, [agents]);

  // Filtered agents for current tab + search
  const filtered = useMemo(() => {
    let list = agents;
    if (tab === "running")   list = list.filter(a => a.status === "scanning" || a.status === "bidding");
    if (tab === "complete")  list = list.filter(a => a.status === "complete");
    if (tab === "paused")    list = list.filter(a => a.status === "paused" || a.status === "cancelled");
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(a =>
        a.region.name.toLowerCase().includes(q) ||
        a.region.code.toLowerCase().includes(q) ||
        a.day.full.toLowerCase().includes(q) ||
        a.activity.toLowerCase().includes(q)
      );
    }
    const arr = [...list];
    arr.sort((a, b) => {
      if (sortBy === "progress")   return b.pct - a.pct;
      if (sortBy === "eta")        return (a.etaSec || 99999) - (b.etaSec || 99999);
      if (sortBy === "region")     return a.region.name.localeCompare(b.region.name);
      if (sortBy === "launched")   return b.launchTs - a.launchTs;
      if (sortBy === "confidence") return (b.confidence || 0) - (a.confidence || 0);
      return 0;
    });
    return arr;
  }, [agents, tab, search, sortBy]);

  // ——— Actions ———
  const pauseOne = (key) => {
    const a = agents.find(x => x.key === key);
    if (!a || a.status === "complete" || a.status === "cancelled") return;
    const next = new Map(pausedKeys);
    next.set(key, { pausedAt: now, pausedElapsed: now - a.launchTs });
    setPausedKeys(next);
    logAction && logAction({
      icon: "clock", source: "Procurement Manager",
      title: "Paused agent · " + a.region.name,
      detail: a.day.full + " · " + a.securedUnits + "/" + a.totalUnits + " secured",
      count: 1,
    });
  };
  const resumeOne = (key) => {
    const a = agents.find(x => x.key === key);
    if (!a) return;
    const info = pausedKeys.get(key);
    if (!info) return;
    // Shift launchTs forward so the agent resumes where it paused
    const pauseDuration = now - info.pausedAt;
    const nextLaunched = new Map(launched);
    const origTs = launched.get(key);
    nextLaunched.set(key, origTs + pauseDuration);
    setLaunched(nextLaunched);
    const nextPaused = new Map(pausedKeys);
    nextPaused.delete(key);
    setPausedKeys(nextPaused);
    logAction && logAction({
      icon: "bolt", source: "Procurement Manager",
      title: "Resumed agent · " + a.region.name,
      detail: a.day.full, count: 1,
    });
  };
  const cancelOne = (key) => {
    const a = agents.find(x => x.key === key);
    if (!a) return;
    const next = new Set(cancelledKeys);
    next.add(key);
    setCancelledKeys(next);
    showToast && showToast("Cancelled agent · " + a.region.code + " " + a.day.label, 1);
    logAction && logAction({
      icon: "cross", source: "Procurement Manager",
      title: "Cancelled agent · " + a.region.name,
      detail: a.day.full + " · " + a.securedUnits + "/" + a.totalUnits + " secured before stop",
      count: 1,
    });
  };
  const relaunchOne = (key) => {
    const a = agents.find(x => x.key === key);
    if (!a) return;
    const nextLaunched = new Map(launched);
    nextLaunched.set(key, Date.now());
    setLaunched(nextLaunched);
    const nextCancelled = new Set(cancelledKeys);
    nextCancelled.delete(key);
    setCancelledKeys(nextCancelled);
    const nextPaused = new Map(pausedKeys);
    nextPaused.delete(key);
    setPausedKeys(nextPaused);
    showToast && showToast("Relaunched agent · " + a.region.code, 1);
    logAction && logAction({
      icon: "bolt", source: "Procurement Manager",
      title: "Relaunched agent · " + a.region.name,
      detail: a.day.full, count: 1,
    });
  };

  const bulkPause = () => {
    const next = new Map(pausedKeys);
    let n = 0;
    selected.forEach(key => {
      const a = agents.find(x => x.key === key);
      if (!a || a.status === "complete" || a.status === "cancelled" || next.has(key)) return;
      next.set(key, { pausedAt: now, pausedElapsed: now - a.launchTs });
      n++;
    });
    if (n === 0) return;
    setPausedKeys(next);
    setSelected(new Set());
    showToast && showToast("Paused " + n + " agent" + (n !== 1 ? "s" : ""), n);
    logAction && logAction({
      icon: "clock", source: "Procurement Manager",
      title: "Paused " + n + " agent" + (n !== 1 ? "s" : ""),
      detail: "Bulk action", count: n,
    });
  };
  const bulkCancel = () => {
    const next = new Set(cancelledKeys);
    let n = 0;
    selected.forEach(key => {
      const a = agents.find(x => x.key === key);
      if (!a || a.status === "complete" || a.status === "cancelled") return;
      next.add(key);
      n++;
    });
    if (n === 0) return;
    setCancelledKeys(next);
    setSelected(new Set());
    showToast && showToast("Cancelled " + n + " agent" + (n !== 1 ? "s" : ""), n);
    logAction && logAction({
      icon: "cross", source: "Procurement Manager",
      title: "Cancelled " + n + " agent" + (n !== 1 ? "s" : ""),
      detail: "Bulk action", count: n,
    });
  };

  const toggleSel = (key) => {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key); else next.add(key);
    setSelected(next);
  };
  const toggleAllSel = () => {
    const keys = filtered.filter(a => a.status !== "cancelled" && a.status !== "complete").map(a => a.key);
    const allOn = keys.length > 0 && keys.every(k => selected.has(k));
    setSelected(allOn ? new Set() : new Set(keys));
  };

  // ——— Tabs definition ———
  const tabCounts = {
    all: kpis.total,
    running: kpis.running,
    complete: kpis.complete,
    paused: kpis.paused + kpis.cancelled,
  };
  const tabs = [
    { id: "all",      label: "All",        icon: "grid",   subtle: "All agents in view" },
    { id: "running",  label: "Running",    icon: "bolt",   subtle: "Actively working"   },
    { id: "complete", label: "Completed",  icon: "check",  subtle: "Lanes secured"      },
    { id: "paused",   label: "Paused",     icon: "clock",  subtle: "Halted or cancelled"},
  ];

  const inspectAgent = inspectKey ? agents.find(a => a.key === inspectKey) : null;

  // Empty state (no agents launched yet)
  if (kpis.total === 0) {
    return (
      <>
        <FleetScopeBanner
          fleet={selectedFleet}
          count={data.regions.length}
          total={rawData.regions.length}
          noun="regions"
        />
        <div className="pm-banner">
          <div className="pm-banner-l">
            <div className="pm-banner-icon tone-primary"><Icon.target/></div>
            <div>
              <div className="pm-banner-title">Procurement Manager</div>
              <div className="pm-banner-sub">Monitor every agent working the network · no agents active right now</div>
            </div>
          </div>
        </div>

        <div className="pm-empty">
          <div className="pm-empty-icon"><Icon.target/></div>
          <div className="pm-empty-title">No agents are running</div>
          <div className="pm-empty-sub">
            Launch procurement agents from the Balance Manager or Command Center to start securing capacity.
            <br/>They'll show up here with live status, progress, and controls.
          </div>
          <div className="pm-empty-actions">
            <button className="btn btn-primary" onClick={() => updateTweak && updateTweak("topTab", "balance")}>
              <Icon.pin/> Open Balance Manager
            </button>
            <button className="btn btn-secondary" onClick={() => updateTweak && updateTweak("topTab", "overall")}>
              <Icon.bolt/> Open Command Center
            </button>
          </div>
        </div>

        {/* Idle / system agents */}
        <div className="pm-idle-section">
          <div className="pm-section-head">
            <h4>Background agents</h4>
            <span className="pm-section-sub">Always-on system workers · not tied to a specific region/day</span>
          </div>
          <div className="pm-idle-grid">
            {[...idleAgents, ...extraBackgroundAgents].map(a => {
              const IconC = Icon[a.icon] || Icon.bolt;
              const clickable = typeof a.onClick === "function";
              return (
                <div
                  key={a.key}
                  className={"pm-idle-card" + (clickable ? " pm-idle-card-clickable" : "")}
                  onClick={clickable ? a.onClick : undefined}
                  role={clickable ? "button" : undefined}
                  tabIndex={clickable ? 0 : undefined}
                >
                  <div className="pm-idle-card-top">
                    <div className="pm-idle-card-icon"><IconC/></div>
                    <StatusPill status={a.status}/>
                  </div>
                  <div className="pm-idle-card-title">{a.title}</div>
                  <div className="pm-idle-card-sub">{a.subtitle}</div>
                  <div className="pm-idle-card-activity">{a.activity}</div>
                  <div className="pm-idle-card-foot">
                    <span>{a.throughput}</span>
                    <span>Up {a.launchTs ? formatAgo(a.launchTs, now).replace(" ago", "") : "—"}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <FleetScopeBanner
        fleet={selectedFleet}
        count={data.regions.length}
        total={rawData.regions.length}
        noun="regions"
      />
      {/* ——— Banner ——— */}
      <div className="pm-banner">
        <div className="pm-banner-l">
          <div className="pm-banner-icon tone-primary">
            {kpis.running > 0 ? <Spinner/> : <Icon.target/>}
          </div>
          <div>
            <div className="pm-banner-title">Procurement Manager</div>
            <div className="pm-banner-sub">
              {kpis.running} agent{kpis.running !== 1 ? "s" : ""} currently working · {kpis.secured} load{kpis.secured !== 1 ? "s" : ""} secured · {kpis.outstanding} still to procure
            </div>
          </div>
        </div>
        <div className="pm-banner-r">
          <div className="pm-banner-stat">
            <div className="pm-banner-stat-label">Running</div>
            <div className="pm-banner-stat-val">
              {kpis.running}
              {kpis.running > 0 && <span className="pm-live-dot"/>}
            </div>
          </div>
          <div className="pm-banner-stat">
            <div className="pm-banner-stat-label">Completed</div>
            <div className="pm-banner-stat-val ok">{kpis.complete}</div>
          </div>
          <div className="pm-banner-stat">
            <div className="pm-banner-stat-label">Paused</div>
            <div className="pm-banner-stat-val warn">{kpis.paused + kpis.cancelled}</div>
          </div>
          <div className="pm-banner-stat highlight">
            <div className="pm-banner-stat-label">Avg ETA</div>
            <div className="pm-banner-stat-val">
              {kpis.avgEta > 0 ? formatDur(kpis.avgEta) : "—"}
            </div>
          </div>
        </div>
      </div>

      {/* ——— Progress summary bar ——— */}
      <div className="pm-summary">
        <div className="pm-summary-label">
          <span>Total progress</span>
          <span>{kpis.secured} of {kpis.secured + kpis.outstanding} loads secured</span>
        </div>
        <div className="pm-progress pm-progress-lg">
          <div className="pm-progress-fill tone-primary"
               style={{width: ((kpis.secured / Math.max(1, kpis.secured + kpis.outstanding)) * 100) + "%"}}/>
        </div>
      </div>

      {/* ——— Tabs ——— */}
      <div className="lm-tabs" role="tablist" aria-label="Agent view">
        {tabs.map(t => {
          const IconC = Icon[t.icon] || Icon.grid;
          const on = tab === t.id;
          return (
            <button
              key={t.id}
              role="tab"
              aria-selected={on}
              className={"lm-tab" + (on ? " on" : "")}
              onClick={() => { setTab(t.id); setSelected(new Set()); }}
            >
              <div className="lm-tab-icon"><IconC/></div>
              <div className="lm-tab-body">
                <div className="lm-tab-label">{t.label}</div>
                <div className="lm-tab-sub">{t.subtle}</div>
              </div>
              <div className="lm-tab-count">{tabCounts[t.id]}</div>
            </button>
          );
        })}
      </div>

      {/* ——— Toolbar ——— */}
      <div className="lm-toolbar">
        <div className="lm-search">
          <Icon.search/>
          <input
            type="text"
            placeholder="Search region, day, activity…"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          {search && <button className="lm-search-clear" onClick={() => setSearch("")}><Icon.cross/></button>}
        </div>
        <div className="pm-sort">
          <label>Sort</label>
          <select value={sortBy} onChange={e => setSortBy(e.target.value)}>
            <option value="progress">Most progress</option>
            <option value="eta">Soonest ETA</option>
            <option value="region">Region</option>
            <option value="launched">Recently launched</option>
            <option value="confidence">Highest confidence</option>
          </select>
        </div>
        <div style={{flex:1}}/>
        {selected.size > 0 && (
          <div className="pm-bulk">
            <span className="pm-bulk-count">{selected.size} selected</span>
            <button className="btn btn-secondary btn-sm" onClick={bulkPause}>
              <Icon.clock/> Pause
            </button>
            <button className="btn btn-secondary btn-sm" style={{color: "var(--danger)"}} onClick={bulkCancel}>
              <Icon.cross/> Cancel
            </button>
          </div>
        )}
        <span className="lm-toolbar-meta">
          {filtered.length} agent{filtered.length !== 1 ? "s" : ""} in view
        </span>
      </div>

      {/* ——— Agents table ——— */}
      <div className="lm-table-wrap">
        <table className="pm-table">
          <colgroup>
            <col style={{width:40}}/>
            <col style={{width:"18%"}}/>
            <col style={{width:"10%"}}/>
            <col style={{width:"13%"}}/>
            <col style={{width:"22%"}}/>
            <col style={{width:"14%"}}/>
            <col style={{width:"10%"}}/>
            <col style={{width:"13%"}}/>
          </colgroup>
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  aria-label="Select all agents"
                  checked={
                    filtered.length > 0 &&
                    filtered.filter(a => a.status !== "complete" && a.status !== "cancelled")
                            .every(a => selected.has(a.key)) &&
                    selected.size > 0
                  }
                  onChange={toggleAllSel}
                />
              </th>
              <th>Region · Day</th>
              <th>Mode</th>
              <th>Status</th>
              <th>Progress</th>
              <th>Activity</th>
              <th>Elapsed</th>
              <th>ETA · Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr><td colSpan={8}>
                <div className="pm-table-empty">
                  <Icon.search/>
                  No agents match this view.
                </div>
              </td></tr>
            )}
            {filtered.map(a => {
              const running = a.status === "scanning" || a.status === "bidding";
              const finishedOrCancelled = a.status === "complete" || a.status === "cancelled";
              return (
                <tr key={a.key} className={"pm-row pm-row-" + a.status + (selected.has(a.key) ? " selected" : "")}>
                  <td onClick={e => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={selected.has(a.key)}
                      disabled={finishedOrCancelled}
                      onChange={() => toggleSel(a.key)}
                      aria-label={"Select agent " + a.region.code}
                    />
                  </td>
                  <td className="pm-cell-region" onClick={() => setInspectKey(a.key)}>
                    <div className="pm-region-line">
                      <span className="pm-region-code">{a.region.code}</span>
                      {a.region.hub && <span className="hub-tag">HUB</span>}
                    </div>
                    <div className="pm-region-sub">
                      {a.region.name} · {a.day.label} {a.day.date}
                    </div>
                  </td>
                  <td><ModeChip mode={a.mode}/></td>
                  <td><StatusPill status={a.status}/></td>
                  <td>
                    <div className="pm-progress-cell">
                      <ProgressBar pct={a.pct} status={a.status}/>
                      <div className="pm-progress-label">
                        <strong>{a.securedUnits}</strong> / {a.totalUnits} load{a.totalUnits !== 1 ? "s" : ""}
                        <span className="pm-progress-pct">{Math.round(a.pct * 100)}%</span>
                      </div>
                    </div>
                  </td>
                  <td className="pm-cell-activity">
                    <div className="pm-activity-line">{a.activity}</div>
                    <div className="pm-activity-sub">
                      {a.lane} · ${a.rate.toFixed(2)}/mi target · <span style={{color:"var(--text-dim)"}}>solver {Math.round(a.confidence * 100)}% confidence</span>
                    </div>
                  </td>
                  <td className="pm-cell-elapsed">
                    <div>{formatAgo(a.launchTs, now).replace(" ago", "")}</div>
                    <div className="pm-elapsed-sub">elapsed</div>
                  </td>
                  <td className="pm-cell-actions">
                    {running && (
                      <div className="pm-eta">
                        <div className="pm-eta-val">{formatDur(a.etaSec)}</div>
                        <div className="pm-eta-sub">est. remaining</div>
                      </div>
                    )}
                    {a.status === "paused" && (
                      <button className="btn btn-primary btn-sm" onClick={(e) => { e.stopPropagation(); resumeOne(a.key); }}>
                        <Icon.check/> Resume
                      </button>
                    )}
                    {a.status === "cancelled" && (
                      <button className="btn btn-secondary btn-sm" onClick={(e) => { e.stopPropagation(); relaunchOne(a.key); }}>
                        <Icon.bolt/> Relaunch
                      </button>
                    )}
                    <div className="pm-action-icons">
                      {running && (
                        <>
                          <button className="pm-icon-btn" title="Pause agent" onClick={(e) => { e.stopPropagation(); pauseOne(a.key); }}>
                            <Icon.clock/>
                          </button>
                          <button className="pm-icon-btn pm-icon-danger" title="Cancel agent" onClick={(e) => { e.stopPropagation(); cancelOne(a.key); }}>
                            <Icon.cross/>
                          </button>
                        </>
                      )}
                      <button className="pm-icon-btn" title="Inspect" onClick={(e) => { e.stopPropagation(); setInspectKey(a.key); }}>
                        <Icon.info/>
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* ——— Background/idle agents ——— */}
      <div className="pm-idle-section">
        <div className="pm-section-head">
          <h4>Background agents</h4>
          <span className="pm-section-sub">Always-on system workers · not tied to a specific region/day</span>
        </div>
        <div className="pm-idle-grid">
          {idleAgents.map(a => {
            const IconC = Icon[a.icon] || Icon.bolt;
            return (
              <div key={a.key} className="pm-idle-card">
                <div className="pm-idle-card-top">
                  <div className="pm-idle-card-icon"><IconC/></div>
                  <StatusPill status={a.status}/>
                </div>
                <div className="pm-idle-card-title">{a.title}</div>
                <div className="pm-idle-card-sub">{a.subtitle}</div>
                <div className="pm-idle-card-activity">{a.activity}</div>
                <div className="pm-idle-card-foot">
                  <span>{a.throughput}</span>
                  <span>Up {formatAgo(a.launchTs, now).replace(" ago", "")}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ——— Inspect drawer ——— */}
      {inspectAgent && (
        <InspectDrawer
          agent={inspectAgent}
          onClose={() => setInspectKey(null)}
          onPause={pauseOne}
          onResume={resumeOne}
          onCancel={cancelOne}
          onRelaunch={relaunchOne}
        />
      )}
    </>
  );
}

export { ProcurementManager };
