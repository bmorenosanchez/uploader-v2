import React from "react";
import { Icon, Spinner, cellStatus, cellPrimary } from "./icons.jsx";
import { Tooltip, DetailDrawer, buildSurplusRec } from "./explainer.jsx";
import { MapView } from "./mapview.jsx";
import { CustomerManager } from "./customer-manager.jsx";
import { LoadManager } from "./load-manager.jsx";
import { CommitmentManager } from "./commitment-manager.jsx";
import { CommandCenterOverall } from "./command-center-overall.jsx";
import { TasksManager } from "./tasks-manager.jsx";
import { ConfirmModal, useHoldToConfirm } from "./confirm-modal.jsx";
import { DataInaccuraciesModal } from "./data-inaccuracies-modal.jsx";
import { AccountClassificationDrawer } from "./account-classification-drawer.jsx";
import { NETWORK_DATA } from "../data/network-data.js";
import { CUSTOMER_DATA } from "../data/customer-data.js";
import { COMMITMENT_DATA } from "../data/commitment-data.js";
import { LOAD_DATA } from "../data/load-data.js";
import { FLEETS, fleetById, DEFAULT_KPI_THRESHOLDS } from "../data/fleets.js";
import { FleetOperations } from "./fleet-operations.jsx";
import { useTrustProgress } from "../hooks/use-trust-progress.js";
import { TrustProgressPanel } from "./trust-progress-panel.jsx";
import { SIGNALS } from "../lib/trust-progress.js";
import { detectImplicitCommitments } from "../lib/detect-implicit-commitments.js";
import { AgentsHub } from "./agents-hub.jsx";
import { executeRun } from "../lib/agent-runtime.js";
import { loadAgents, saveAgents, loadRuns, saveRuns } from "../lib/agent-storage.js";
const { useState, useEffect, useRef, useMemo, useCallback } = React;

function App() {
  const baseData = NETWORK_DATA;

  // Session-local custom regions created from the Region Builder. Each entry
  // mirrors a baseData.regions entry (id/code/name/cluster/hub) plus a
  // `custom: true` marker so the UI can label them. They have no real cell
  // data, so we synthesize zero-filled cells on the fly so downstream code
  // (table grid, map markers) can iterate them without special-casing.
  const [customRegions, setCustomRegions] = useState([]);
  // Region-builder county overrides — lifted up so painted geometry survives
  // tab switches (Map → Table → Map). The MapView reads/writes via props.
  const [regionOverrideMap, setRegionOverrideMap] = useState({});

  const addCustomRegion = (rawName) => {
    const name = String(rawName || "").trim();
    if (!name) return;
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    const id = "custom-" + (slug || Date.now().toString(36));
    const existing = new Set([
      ...baseData.regions.map(r => r.id),
      ...customRegions.map(r => r.id),
    ]);
    if (existing.has(id)) return;
    setCustomRegions(prev => [...prev, {
      id,
      code: name.length > 14 ? name.slice(0, 13) + "…" : name,
      name,
      cluster: "Custom",
      hub: false,
      custom: true,
    }]);
  };

  const customCells = useMemo(() => {
    const out = {};
    customRegions.forEach(r => {
      out[r.id] = baseData.days.map(() => ({
        target: 0, balance: 0, toProcure: 0,
        customerLoadsIncoming: 0, empties: 0,
        outLanes: [], inLanes: [],
      }));
    });
    return out;
  }, [customRegions, baseData.days]);

  // Effective dataset including custom regions. Used by the table grid and
  // the map view; other tabs (Command Center, Procurement, etc.) keep using
  // baseData since custom regions have no operational data attached.
  const dataWithCustom = useMemo(() => ({
    ...baseData,
    regions: customRegions.length ? [...baseData.regions, ...customRegions] : baseData.regions,
    cells: customRegions.length ? { ...baseData.cells, ...customCells } : baseData.cells,
  }), [baseData, customRegions, customCells]);

  // Tweakable config
  const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
    "tooltipVariant": "combined",
    "colorMode": "redGreen",
    "density": "balanced",
    "showDeltaBadge": true,
    "showSecondary": true,
    "primaryMetric": "toProcure",
    "selectedDay": 1,
    "view": "table",
    "topTab": "overall",
    "mapVisualization": "circles",
    "fleetId": "all",
    "kpiThresholds": { ...DEFAULT_KPI_THRESHOLDS }
  }/*EDITMODE-END*/;
  const [tweaks, setTweaks] = useState(TWEAK_DEFAULTS);
  const [tweaksOpen, setTweaksOpen] = useState(false);

  // Selection state
  const [selectedCell, setSelectedCell] = useState(null);
  const [expandedRegion, setExpandedRegion] = useState(null);
  const [hoverCell, setHoverCell] = useState(null);
  const [hoverPos, setHoverPos] = useState({x:0,y:0});
  const hoverLeaveTimer = useRef(null);
  // Launched agents: Map<"regionId:dayIdx", launchTimestamp>
  const [launched, setLaunched] = useState(new Map());
  // 1s ticker drives the "N of X completed" progress readout on launched cells.
  const [nowTick, setNowTick] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  // ~4s per unit secured — cosmetic pacing for the mock agent progress.
  const AGENT_STEP_MS = 4000;
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);
  const [lastAction, setLastAction] = useState(null); // {kind:'cell'|'day', regionId?, dayIdx?}
  const [dismissedSuggest, setDismissedSuggest] = useState(new Set());
  // Action history: chronological log of every action taken. Newest first.
  const [actionHistory, setActionHistory] = useState([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Data-quality modal — opened from cell badge or drawer strip. When
  // `filterCell` is set, the modal pre-filters to rows touching that cell.
  const [dqModal, setDqModal] = useState({ open: false, filterCell: null });
  // Commitment Manager — full-screen overlay launched from the header icon.
  // Hosts the contract list, contract detail, and the LLM-assisted upload flow.
  const [commitmentMgrOpen, setCommitmentMgrOpen] = useState(false);
  const [commitmentContracts, setCommitmentContracts] = useState(COMMITMENT_DATA.contracts);
  // Audit log — every commitment edit (and upload-created record) appends an
  // entry here. Powers the per-contract "Change history" panel in the detail
  // view and is the seed for downstream auditability per the product strategy.
  const [commitmentAuditLog, setCommitmentAuditLog] = useState([]);
  const appendCommitmentAudit = useCallback((entry) => {
    setCommitmentAuditLog(prev => [{ id: `AUD-${Date.now()}-${Math.random().toString(36).slice(2,6)}`, ...entry }, ...prev]);
  }, []);

  // New-account classification — keyed by customer row id. Seeded from
  // CUSTOMER_DATA so any row marked "unclassified" surfaces in the prompt.
  // Reclassifying a row overlays its pendingDemand onto the cell grid via
  // the adjustedCells memo below.
  const [classifications, setClassifications] = useState(() =>
    Object.fromEntries(CUSTOMER_DATA.rows.map(r => [r.id, r.classification]))
  );
  const [classifyDrawerOpen, setClassifyDrawerOpen] = useState(false);
  // Load Manager accept/dismiss state lifted up so the Network Chat can drive
  // load acceptance from Command Center. LoadManager reads from these props
  // instead of owning its own Sets.
  const [acceptedLoads, setAcceptedLoads] = useState(new Set());
  const [dismissedLoads, setDismissedLoads] = useState(new Set());
  // When confirming a classification batch, any rows marked "passive" get
  // forwarded to the Commitment Manager's upload flow so the dispatcher can
  // create the contract that should back the incoming loads. Null when no
  // hand-off is pending.
  const [passiveSeedAccounts, setPassiveSeedAccounts] = useState(null);
  // When the operator clicks "Review in Commitment Manager" on an Atlas
  // implicit-commitment task, store the candidate id so the manager opens
  // directly on the Needs Review tab focused on that row.
  const [reviewCandidateId, setReviewCandidateId] = useState(null);
  // Detected implicit-commitment candidates — fed to both TasksManager (so
  // Atlas surfaces them as a task kind) and CommitmentManager (which re-runs
  // its own detection internally; kept here for the Atlas hand-off).
  const implicitCommitmentCandidates = useMemo(
    () => detectImplicitCommitments(LOAD_DATA.loads, commitmentContracts),
    [commitmentContracts]
  );

  // ── Agent Manager state ──────────────────────────────────────────────
  // Installed agents (keyed by id), per-agent run history (logs etc.), and
  // the in-flight run (only one global concurrent run on day 1).
  const [agents, setAgents] = useState(() => loadAgents());
  const [agentRuns, setAgentRuns] = useState(() => loadRuns());
  // { agentId, runId, stop, run } — kept in-memory only (AbortController is
  // not serializable, and a run can't survive a page reload anyway).
  const [activeAgentRun, setActiveAgentRun] = useState(null);

  // Persist agents + runs to localStorage, debounced.
  useEffect(() => {
    const t = setTimeout(() => saveAgents(agents), 500);
    return () => clearTimeout(t);
  }, [agents]);
  useEffect(() => {
    const t = setTimeout(() => saveRuns(agentRuns), 500);
    return () => clearTimeout(t);
  }, [agentRuns]);

  // Read-only getters so agents see live data, not a stale closure.
  const commitmentContractsRef = useRef(commitmentContracts);
  useEffect(() => { commitmentContractsRef.current = commitmentContracts; }, [commitmentContracts]);
  const dataRef = useRef(null);

  const appendAgentRun = useCallback((agentId, run) => {
    setAgentRuns(prev => {
      const list = prev[agentId] || [];
      const idx = list.findIndex(r => r.id === run.id);
      const nextList = idx === -1 ? [run, ...list] : list.map((r, i) => i === idx ? run : r);
      return { ...prev, [agentId]: nextList };
    });
  }, []);

  const handleAgentInstall = useCallback(({ manifest, source, grantedScopes }) => {
    const record = {
      id: manifest.id,
      manifest,
      source,
      grantedScopes,
      installedAt: new Date().toISOString(),
    };
    setAgents(prev => ({ ...prev, [manifest.id]: record }));
  }, []);

  const handleAgentUninstall = useCallback((id) => {
    setAgents(prev => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setAgentRuns(prev => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const handleAgentRun = useCallback((agent, input) => {
    if (activeAgentRun) return;
    const appHandles = {
      getContracts: () => commitmentContractsRef.current,
      setContracts: (updater) => setCommitmentContracts(updater),
      getLoads: () => LOAD_DATA.loads,
      setAcceptedLoads: (updater) => setAcceptedLoads(updater),
      getCustomers: () => CUSTOMER_DATA.rows,
      getNetworkSnapshot: () => ({
        regions: dataRef.current?.regions || [],
        days: dataRef.current?.days || [],
        cells: dataRef.current?.cells || {},
      }),
    };
    const handle = executeRun(agent, input, {
      onUpdate: (run) => {
        appendAgentRun(agent.id, run);
        setActiveAgentRun(prev => prev && prev.runId === handle.runId ? { ...prev, run } : prev);
      },
      appHandles,
    });
    setActiveAgentRun({ agentId: agent.id, runId: handle.runId, stop: handle.stop, run: handle.initial });
    appendAgentRun(agent.id, handle.initial);
    handle.promise.finally(() => {
      setActiveAgentRun(prev => (prev && prev.runId === handle.runId ? null : prev));
    });
  }, [activeAgentRun, appendAgentRun]);

  const handleAgentStop = useCallback((runId) => {
    if (activeAgentRun && activeAgentRun.runId === runId) {
      activeAgentRun.stop();
    }
  }, [activeAgentRun]);
  // After confirming, if there are passive accounts we don't auto-route — we
  // ask the dispatcher whether they want to create the contracts now or
  // jump back to Balance Manager. Holds the candidate passive rows until the
  // dispatcher decides.
  const [postClassifyPrompt, setPostClassifyPrompt] = useState(null);
  const unclassifiedRows = useMemo(
    () => CUSTOMER_DATA.rows.filter(r => classifications[r.id] === "unclassified"),
    [classifications]
  );

  // Overlay classification adjustments onto cells. For each row originally
  // seeded as "unclassified" that the dispatcher has now resolved, walk
  // pendingDemand and bump customerLoadsIncoming (passive) or target
  // (active) on the referenced cell. Rows that remain unclassified
  // contribute nothing — their demand is invisible until decided.
  const classificationAdjustments = useMemo(() => {
    const adj = {};
    CUSTOMER_DATA.rows.forEach(r => {
      if (r.classification !== "unclassified") return;
      const choice = classifications[r.id];
      if (choice !== "passive" && choice !== "active") return;
      (r.pendingDemand || []).forEach(({ regionId, dayIdx, units }) => {
        if (!adj[regionId]) adj[regionId] = {};
        if (!adj[regionId][dayIdx]) adj[regionId][dayIdx] = { customerLoadsIncoming: 0, target: 0 };
        if (choice === "passive") adj[regionId][dayIdx].customerLoadsIncoming += units;
        else adj[regionId][dayIdx].target += units;
      });
    });
    return adj;
  }, [classifications]);

  // Final data view passed everywhere — dataWithCustom + classification overlay.
  const data = useMemo(() => {
    const adjKeys = Object.keys(classificationAdjustments);
    if (adjKeys.length === 0) return dataWithCustom;
    const newCells = { ...dataWithCustom.cells };
    adjKeys.forEach(rid => {
      const original = dataWithCustom.cells[rid];
      if (!original) return;
      newCells[rid] = original.map((c, di) => {
        const bump = classificationAdjustments[rid][di];
        if (!bump) return c;
        return {
          ...c,
          customerLoadsIncoming: (c.customerLoadsIncoming || 0) + bump.customerLoadsIncoming,
          target: (c.target || 0) + bump.target,
        };
      });
    });
    return { ...dataWithCustom, cells: newCells };
  }, [dataWithCustom, classificationAdjustments]);

  // Keep dataRef in sync so agent runs see live network state via getter.
  useEffect(() => { dataRef.current = data; }, [data]);

  // Index of upstream data-quality issues touching each (regionId, dayKey)
  // cell. A record counts against a cell if it lists that region-day as
  // either its origin or its destination space-time id.
  const cellIssueIndex = useMemo(() => {
    const idx = {};
    const rows = data.dataInaccuracies || [];
    const add = (regionId, dayKey, outcome) => {
      if (!regionId || !dayKey) return;
      const k = regionId + ":" + dayKey;
      if (!idx[k]) idx[k] = { dropped: 0, warnings: 0 };
      if (outcome === "dropped") idx[k].dropped++;
      else if (outcome === "warning") idx[k].warnings++;
    };
    rows.forEach(r => {
      add(r.origRegion, r.origDayKey, r.outcome);
      if (r.destRegion !== r.origRegion || r.destDayKey !== r.origDayKey) {
        add(r.destRegion, r.destDayKey, r.outcome);
      }
    });
    return idx;
  }, [data.dataInaccuracies]);
  const logAction = (entry) => {
    setActionHistory(prev => [
      {
        id: Date.now() + "-" + Math.random().toString(36).slice(2, 7),
        ts: Date.now(),
        ...entry,
      },
      ...prev,
    ]);
  };
  // Load Manager accept/dismiss handlers. Lifted from LoadManager so both
  // LoadManager itself and the Network Chat's action card can drive them.
  const acceptLoad = (id) => {
    setAcceptedLoads(prev => {
      if (prev.has(id)) return prev;
      const next = new Set(prev); next.add(id); return next;
    });
    const load = LOAD_DATA.loads.find(x => x.id === id);
    if (load) {
      logAction({
        icon: "truck",
        source: "Load Manager",
        title: `Accepted · ${load.recommendation.label}`,
        detail: `${load.id} · ${load.origin.state}→${load.dest.state} · ${load.customer.name}`,
        count: 1,
      });
    }
    if (recordTrustSignal) recordTrustSignal("loadAccept");
  };
  const dismissLoad = (id) => {
    setDismissedLoads(prev => {
      if (prev.has(id)) return prev;
      const next = new Set(prev); next.add(id); return next;
    });
  };

  const showToast = (msg, count, onClick, actions) => {
    clearTimeout(toastTimer.current);
    // `actions` is an optional array of { label, onClick, primary? } buttons.
    // Backward-compat: a single object is normalized to a one-item array.
    const arr = !actions ? null : Array.isArray(actions) ? actions : [actions];
    setToast({msg, count, onClick, actions: arr});
    // Stickier when there are action buttons so the user has time to click.
    const ttl = arr && arr.length ? 6500 : 2600;
    toastTimer.current = setTimeout(()=>setToast(null), ttl);
  };

  // Trust Progress — the gamified delegation ladder. recordTrustSignal fires
  // a level-up toast when the action unlocks a new tier. Signals are wired at
  // the same call sites as logAction (see launchAgent/launchDay/launchAll
  // below, plus the LoadManager/CustomerManager mounts).
  const trust = useTrustProgress();
  const recordTrustSignal = (kind) => {
    const r = trust.recordAction(kind);
    if (r && r.leveledUp) {
      // Find the tier title for the toast message.
      const t = trust.tiers.find(x => x.id === r.newTier);
      if (t) {
        // Two-button toast:
        //   1. primary  — navigate to the new tier's action surface
        //   2. secondary — reset progression for demos
        // At the terminal tier, navigation is meaningless — surface only "Restart".
        const isTerminal = !trust.tiers.find(x => x.id === r.newTier + 1);
        const actions = [];
        if (!isTerminal && t.cta?.tab) {
          actions.push({
            label: `Show me · ${t.cta.label}`,
            primary: true,
            onClick: () => updateTweak("topTab", t.cta.tab),
          });
        }
        actions.push({ label: "Restart demo", onClick: () => trust.reset() });
        showToast(`Tier unlocked · ${t.title}`, 1, undefined, actions);
      }
    }
  };

  // Classify a new-account row as passive ("comes to us") or active
  // ("we source it"). Updates the classification map (which feeds the
  // adjustedCells overlay), logs to action history, and confirms via toast.
  const classifyAccount = (rowId, choice) => {
    const row = CUSTOMER_DATA.rows.find(r => r.id === rowId);
    if (!row) return;
    setClassifications(prev => ({ ...prev, [rowId]: choice }));
    const pending = (row.pendingDemand || []).reduce((s, d) => s + d.units, 0);
    logAction({
      icon: choice === "passive" ? "bell" : "target",
      source: "Account Classification",
      title: `Marked ${row.customerName} as ${choice}`,
      detail: choice === "passive"
        ? `${pending} loads now counted as incoming`
        : `${pending} loads added to procure target`,
      count: pending,
    });
    showToast(`Marked ${row.customerName} as ${choice}`, 1);
  };

  // One-time mount toast — only fires if there's something to classify.
  // Clicking the toast opens the drawer.
  const classifyToastFiredRef = useRef(false);
  useEffect(() => {
    if (classifyToastFiredRef.current) return;
    if (CUSTOMER_DATA.meta.unclassifiedCount > 0) {
      classifyToastFiredRef.current = true;
      const n = CUSTOMER_DATA.meta.unclassifiedCount;
      showToast(`${n} new account${n!==1?"s":""} to classify · click to review`, n, () => setClassifyDrawerOpen(true));
    }
  }, []);

  // Edit-mode protocol
  useEffect(() => {
    const handler = (e) => {
      const d = e.data || {};
      if (d.type === "__activate_edit_mode") setTweaksOpen(true);
      if (d.type === "__deactivate_edit_mode") setTweaksOpen(false);
    };
    window.addEventListener("message", handler);
    window.parent.postMessage({ type: "__edit_mode_available" }, "*");
    return () => window.removeEventListener("message", handler);
  }, []);

  const updateTweak = (key, val) => {
    // Functional update so two updateTweak calls in the same handler don't
    // clobber each other (each was previously reading a stale `tweaks`
    // snapshot, so the second setTweaks overrode the first).
    setTweaks(prev => ({ ...prev, [key]: val }));
    try {
      window.parent.postMessage({ type: "__edit_mode_set_keys", edits: { [key]: val } }, "*");
    } catch {}
  };

  // Summary totals per region across 7 days
  const regionSummary = (r) => {
    const cells = data.cells[r.id];
    const totalTarget = cells.reduce((s,c)=>s+c.target,0);
    const totalBalance = cells.reduce((s,c)=>s+c.balance,0);
    const deficits = cells.filter(c=>c.target > c.balance).length;
    return { totalTarget, totalBalance, deficits, diff: totalTarget-totalBalance };
  };

  const onCellEnter = (regionId, dayIdx, ev) => {
    clearTimeout(hoverLeaveTimer.current);
    const rect = ev.currentTarget.getBoundingClientRect();
    setHoverPos({ x: rect.right, y: rect.top, cellLeft: rect.left });
    setHoverCell({ regionId, day: dayIdx });
  };
  const onCellLeave = () => {
    clearTimeout(hoverLeaveTimer.current);
    hoverLeaveTimer.current = setTimeout(() => setHoverCell(null), 180);
  };
  const onTooltipEnter = () => clearTimeout(hoverLeaveTimer.current);
  const onTooltipLeave = () => {
    clearTimeout(hoverLeaveTimer.current);
    hoverLeaveTimer.current = setTimeout(() => setHoverCell(null), 120);
  };
  const onCellClick = (regionId, dayIdx) => {
    if (expandedRegion === regionId && selectedCell && selectedCell.day === dayIdx) {
      setExpandedRegion(null);
      setSelectedCell(null);
    } else {
      setExpandedRegion(regionId);
      setSelectedCell({ regionId, day: dayIdx });
    }
  };

  const cellKey = (rId, dI) => rId + ":" + dI;
  const isLaunched = (rId, dI) => launched.has(cellKey(rId, dI));

  // Cells that aren't on-plan AND have something for an agent to do
  // - deficit cells where all "short" loads are already customer commitments → nothing to procure → NOT actionable
  // - surplus cells are always actionable (need to broker / reallocate)
  const actionableCell = (regionId, dayIdx) => {
    const c = data.cells[regionId][dayIdx];
    if (c.target === c.balance) return false;
    if (c.target > c.balance) {
      const shortCount = c.target - c.balance;
      const committedShort = Math.min(c.customerLoadsIncoming, shortCount);
      const toProcure = Math.max(0, shortCount - committedShort);
      return toProcure > 0;
    }
    return true; // surplus
  };
  const deficitCountForDay = (dayIdx) =>
    data.regions.filter(r => actionableCell(r.id, dayIdx) && !isLaunched(r.id, dayIdx)).length;
  const totalDeficit = data.regions.reduce((s,r) =>
    s + data.days.reduce((ss,_,di) => ss + (actionableCell(r.id, di) && !isLaunched(r.id, di) ? 1 : 0), 0)
  , 0);

  const launchAgent = (regionId, dayIdx, ev) => {
    ev && ev.stopPropagation();
    const next = new Map(launched);
    next.set(cellKey(regionId, dayIdx), Date.now());
    setLaunched(next);
    const r = data.regions.find(x=>x.id===regionId);
    showToast(`Agent launched — ${r.name} · ${data.days[dayIdx].full}`, 1);
    setLastAction({ kind: "cell", regionId, dayIdx, ts: Date.now() });
    setDismissedSuggest(new Set());
    logAction({
      icon: "target",
      source: "Procurement Agent",
      title: `Launched agent — ${r.name}`,
      detail: data.days[dayIdx].full,
      count: 1,
    });
    recordTrustSignal(SIGNALS.cellLaunch);
  };
  const launchDay = (dayIdx, ev) => {
    ev && ev.stopPropagation();
    const next = new Map(launched);
    const now = Date.now();
    let n = 0;
    data.regions.forEach(r => {
      if (actionableCell(r.id, dayIdx) && !next.has(cellKey(r.id, dayIdx))) {
        next.set(cellKey(r.id, dayIdx), now);
        n++;
      }
    });
    if (n === 0) return;
    setLaunched(next);
    showToast(`Launched ${n} agent${n!==1?"s":""} for ${data.days[dayIdx].full}`, n);
    setLastAction({ kind: "day", dayIdx, ts: Date.now() });
    setDismissedSuggest(new Set());
    logAction({
      icon: "target",
      source: "Procurement Agent",
      title: `Launched ${n} agent${n!==1?"s":""} — ${data.days[dayIdx].full}`,
      detail: `Day-wide coverage`,
      count: n,
    });
    recordTrustSignal(SIGNALS.dayLaunch);
  };
  const launchAll = (ev) => {
    ev && ev.stopPropagation();
    const next = new Map(launched);
    const now = Date.now();
    let n = 0;
    data.regions.forEach(r => data.days.forEach((_,di) => {
      if (actionableCell(r.id, di) && !next.has(cellKey(r.id, di))) {
        next.set(cellKey(r.id, di), now);
        n++;
      }
    }));
    if (n === 0) return;
    setLaunched(next);
    showToast(`Launched ${n} agents across 7 days`, n);
    setLastAction({ kind: "all", ts: Date.now() });
    setDismissedSuggest(new Set());
    logAction({
      icon: "target",
      source: "Procurement Agent",
      title: `Launched ${n} agents across 7 days`,
      detail: `Full-week sweep`,
      count: n,
    });
    recordTrustSignal(SIGNALS.weekLaunch);
  };

  // ——— Confirm-before-launch payload builders ———
  // Day-level and week-level launches go through the same explainability modal
  // the Command Center uses for its broad actions. Per-cell quick launch still
  // fires immediately — the modal is reserved for actions with wide blast radius.
  const actionableKeysForDay = (dayIdx) =>
    data.regions
      .filter(r => actionableCell(r.id, dayIdx) && !isLaunched(r.id, dayIdx))
      .map(r => ({ region: r, key: cellKey(r.id, dayIdx) }));

  const toProcureForCell = (regionId, dayIdx) => {
    const c = data.cells[regionId][dayIdx];
    const short = Math.max(0, c.target - c.balance);
    const committed = Math.min(c.customerLoadsIncoming || 0, short);
    return Math.max(0, short - committed);
  };

  const buildDayPayload = (dayIdx) => {
    const day = data.days[dayIdx];
    const actionable = actionableKeysForDay(dayIdx);
    const n = actionable.length;
    const regions = actionable.map(a => a.region);
    const regionCodes = regions.slice(0, 3).map(r => r.code).join(" · ")
      + (regions.length > 3 ? ` + ${regions.length - 3} more` : "");
    const totalToProcure = regions.reduce((s, r) => s + toProcureForCell(r.id, dayIdx), 0);
    const dayActionableTotal = data.regions.filter(r => actionableCell(r.id, dayIdx)).length;
    const onPlanToday = data.regions.length - data.regions.filter(r =>
      actionableCell(r.id, dayIdx) && !isLaunched(r.id, dayIdx)
    ).length;
    return {
      id: `day:${dayIdx}`,
      icon: "target",
      tone: "primary",
      severity: "medium",
      count: n,
      title: `Launch ${n} agent${n!==1?"s":""} · ${day.full}`,
      sub: "Launch a procurement agent for every region with a remaining gap on this day",
      explain: {
        auth: "Level 2 — Network Operations",
        why: `${n} region${n!==1?"s":""} on ${day.label} still ${n!==1?"have":"has"} unfilled procurement gaps after customer commitments absorb. Launching now secures spot capacity before the evening rate curve tightens.`,
        scope: [
          { k: "Agents to launch", v: `${n} agent${n!==1?"s":""}` },
          { k: "Loads to procure (est.)", v: `~${totalToProcure} loads` },
          { k: "Day", v: day.full },
          { k: "Regions touched", v: regionCodes || "—" },
        ],
        impact: [
          { k: "On-plan (today)", from: `${onPlanToday}/${data.regions.length}`, to: `${data.regions.length}/${data.regions.length}`, tone: "good" },
          { k: "Loads at risk (day)", from: totalToProcure, to: 0, tone: "good" },
          { k: "Agents active", from: dayActionableTotal - n, to: dayActionableTotal, tone: "neutral" },
        ],
        risks: [
          "Agents acquire spot capacity at prevailing rates — cost tied to market.",
          "If market rate spikes >12%, agent escalates for manual approval on individual regions.",
        ],
        reversible: "partial",
      },
      run: (e) => launchDay(dayIdx, e),
    };
  };

  const buildAllPayload = () => {
    const regionsTouched = new Set();
    let totalToProcure = 0;
    let n = 0;
    data.regions.forEach(r => data.days.forEach((_, di) => {
      if (actionableCell(r.id, di) && !isLaunched(r.id, di)) {
        n++;
        regionsTouched.add(r.id);
        totalToProcure += toProcureForCell(r.id, di);
      }
    }));
    const totalCells = data.regions.length * data.days.length;
    const actionableLaunchedCount = data.regions.reduce((s, r) => s + data.days.reduce((ss, _, di) =>
      ss + (actionableCell(r.id, di) && isLaunched(r.id, di) ? 1 : 0), 0), 0);
    const onPlanNow = totalCells - n - actionableLaunchedCount;
    return {
      id: "all",
      icon: "target",
      tone: "warn",
      severity: "high",
      count: n,
      title: `Launch ${n} agent${n!==1?"s":""} · week`,
      sub: "Launch a procurement agent for every open deficit across the next 7 days",
      explain: {
        auth: "Level 3 — Network Operations",
        why: `${n} region-day${n!==1?"s":""} across the planning horizon still ${n!==1?"have":"has"} unfilled procurement gaps. Launching now locks spot capacity ahead of the evening rate curve — historically the best window to capture the ${data.meta.procureRecs} procure-type recommendations before rates tighten 8–12%.`,
        scope: [
          { k: "Agents to launch", v: `${n} agent${n!==1?"s":""}` },
          { k: "Loads to procure (est.)", v: `~${totalToProcure} loads` },
          { k: "Time horizon", v: `Days 1–${data.days.length} (${data.meta.windowLabel})` },
          { k: "Regions touched", v: `${regionsTouched.size} of ${data.regions.length}` },
        ],
        impact: [
          { k: "On-plan region-days", from: `${onPlanNow}/${totalCells}`, to: `${onPlanNow + n}/${totalCells}`, tone: "good" },
          { k: "Loads at risk (week)", from: totalToProcure, to: 0, tone: "good" },
          { k: "Regions covered", from: regionsTouched.size, to: 0, tone: "good" },
        ],
        risks: [
          "Agents acquire spot capacity at prevailing rates — cost tied to market.",
          "High-volume sweeps concentrate procurement activity into a short window — brokers may notice.",
          "Irreversible once individual tenders are accepted — cancellation fees apply per lane contract.",
        ],
        reversible: "partial",
      },
      run: (e) => launchAll(e),
    };
  };

  // Modal state + hold-to-confirm hook (shared shape with Command Center).
  const [confirmAction, setConfirmAction] = useState(null);
  const openConfirm = (action) => { if (action.count > 0) setConfirmAction(action); };
  const executeConfirmed = (e) => {
    if (!confirmAction) return;
    const action = confirmAction;
    logAction({
      icon: "check",
      source: "Confirmation",
      title: "Approved · " + action.title,
      detail: action.explain.auth,
      count: action.count,
    });
    try { action.run(e); } catch (err) { console.error(err); }
    cancelHold();
    setConfirmAction(null);
  };
  const closeConfirm = () => { cancelHold(); setConfirmAction(null); };
  const { holdProgress, startHold, cancelHold } = useHoldToConfirm(executeConfirmed);

  // Apply a set of cell launches without replacing the suggestion context.
  // Used by suggestion CTAs so the panel stays anchored while the user navigates.
  const applyLaunches = (cellKeys, toastMsg) => {
    const next = new Map(launched);
    const now = Date.now();
    let added = 0;
    cellKeys.forEach(k => { if (!next.has(k)) { next.set(k, now); added++; } });
    if (added === 0) return;
    setLaunched(next);
    showToast(toastMsg || `Launched ${added} agent${added!==1?"s":""}`, added);
    // Intentionally do NOT reset lastAction / dismissedSuggest — panel stays.
  };

  // ——— Explainability: quantify the network impact of launching a set of cells ———
  // Returns concrete KPIs the operator cares about:
  //   loadsProcured      — loads won in the market that were at risk of being missed
  //   customerLoadsProtected — already-committed customer loads that would have been at risk
  //   surplusRedistributed   — surplus driver capacity reallocated to deficit regions
  //   onPlanDelta        — cells moving from deficit/surplus → on-plan
  //   deadheadAvoided    — rough estimate of empty miles avoided
  //   regionsAffected    — distinct regions touched
  //   ediTendersAvailable — inbound EDI tenders from Customer Manager that could cover deficit
  //   brokerageReallocatable — brokerage-division loads that could be moved to asset fleet
  const computeImpact = (cellKeys) => {
    let loadsProcured = 0;
    let customerLoadsProtected = 0;
    let surplusRedistributed = 0;
    let onPlanDelta = 0;
    let ediTendersAvailable = 0;
    let brokerageReallocatable = 0;
    const regions = new Set();
    cellKeys.forEach(k => {
      const [rId, diStr] = k.split(":");
      const di = parseInt(diStr, 10);
      const c = data.cells[rId] && data.cells[rId][di];
      if (!c) return;
      regions.add(rId);
      if (c.target > c.balance) {
        const shortCount = c.target - c.balance;
        const committed = Math.min(c.customerLoadsIncoming || 0, shortCount);
        const toProcure = Math.max(0, shortCount - committed);
        loadsProcured += toProcure;
        customerLoadsProtected += committed;
        // Deficits attract inbound EDI tenders — Customer Manager has pending
        // contracted-customer tenders that could fill part of the gap without
        // procurement. Heuristic: ~35-55% of the still-to-procure count.
        const tenderEst = Math.round(toProcure * (0.35 + ((c.target % 3) * 0.1)));
        ediTendersAvailable += tenderEst;
      } else if (c.balance > c.target) {
        const surplus = c.balance - c.target;
        surplusRedistributed += surplus;
        // Surplus regions → brokerage loads can be pulled in-house to asset fleet
        // (better margin, keeps drivers loaded). Heuristic: ~60% of surplus capacity.
        brokerageReallocatable += Math.floor(surplus * 0.6);
      }
      if (c.target !== c.balance) onPlanDelta++;
    });
    return {
      loadsProcured,
      customerLoadsProtected,
      surplusRedistributed,
      onPlanDelta,
      deadheadAvoided: Math.round(surplusRedistributed * 0.4),
      regionsAffected: regions.size,
      ediTendersAvailable,
      brokerageReallocatable,
    };
  };
  // Turn impact into a list of explainability chips — only show chips with non-zero values.
  const impactChips = (impact) => {
    const chips = [];
    if (impact.onPlanDelta > 0) {
      chips.push({ kind: "kpi", label: `+${impact.onPlanDelta} cells on-plan`, icon: "trend" });
    }
    if (impact.loadsProcured > 0) {
      chips.push({ kind: "loads", label: `${impact.loadsProcured} load${impact.loadsProcured!==1?"s":""} procured`, icon: "truck" });
    }
    if (impact.customerLoadsProtected > 0) {
      chips.push({ kind: "customer", label: `${impact.customerLoadsProtected} customer load${impact.customerLoadsProtected!==1?"s":""} protected`, icon: "users" });
    }
    if (impact.surplusRedistributed > 0) {
      chips.push({ kind: "surplus", label: `${impact.surplusRedistributed} surplus driver${impact.surplusRedistributed!==1?"s":""} redeployed`, icon: "swap" });
    }
    if (impact.deadheadAvoided > 0) {
      chips.push({ kind: "kpi", label: `~${impact.deadheadAvoided}% less deadhead`, icon: "trend" });
    }
    return chips;
  };

  // ——— Suggested next actions ———
  // Produce contextual follow-up suggestions based on the most recent launch.
  const suggestions = useMemo(() => {
    if (!lastAction) return [];
    const sugg = [];
    const dismissKey = (k) => lastAction.ts + ":" + k;
    const dayActionable = (di) => data.regions.filter(r => actionableCell(r.id, di) && !isLaunched(r.id, di));

    if (lastAction.kind === "cell") {
      const { regionId, dayIdx } = lastAction;
      const region = data.regions.find(r => r.id === regionId);

      // 1. Same region, rest of week where still actionable
      const sameRegionOther = data.days
        .map((_, di) => di)
        .filter(di => di !== dayIdx && actionableCell(regionId, di) && !isLaunched(regionId, di));
      if (sameRegionOther.length > 0) {
        sugg.push({
          id: "region-week:" + regionId,
          icon: "calendar",
          tone: "primary",
          title: `Cover ${region.name} across the rest of the week`,
          body: `${sameRegionOther.length} more day${sameRegionOther.length!==1?"s":""} ${sameRegionOther.length!==1?"have":"has"} unresolved gaps in this region.`,
          count: sameRegionOther.length,
          cta: `Launch ${sameRegionOther.length}`,
          rationale: sameRegionOther.map(di => data.days[di].label).join(" · "),
          source: "agent",
          impact: computeImpact(sameRegionOther.map(di => cellKey(regionId, di))),
          run: () => {
            applyLaunches(
              sameRegionOther.map(di => cellKey(regionId, di)),
              `Launched ${sameRegionOther.length} across ${region.name}`
            );
          }
        });
      }

      // 2. Connected regions — top outbound destinations of this cell with their own gaps same day
      const flow = (data.flows[regionId] && data.flows[regionId][dayIdx]) || { outLanes: [] };
      const connected = [];
      (flow.outLanes || []).forEach(l => {
        if (l.region === regionId) return;
        const target = data.regions.find(r => r.id === l.region);
        if (!target) return; // lane points to region outside top-12
        if (actionableCell(l.region, dayIdx) && !isLaunched(l.region, dayIdx)) {
          connected.push({ region: target, amt: l.amt });
        }
      });
      if (connected.length > 0) {
        const top = connected.slice(0, 4);
        sugg.push({
          id: "connected:" + regionId + ":" + dayIdx,
          icon: "globe",
          tone: "accent",
          title: `Coordinate with connected regions on ${data.days[dayIdx].label}`,
          body: `${top.length} downstream region${top.length!==1?"s":""} receive loads from ${region.name} and still have gaps.`,
          count: top.length,
          cta: `Launch ${top.length}`,
          rationale: top.map(t => `${t.region.code} (${t.amt})`).join(" · "),
          source: "agent",
          impact: computeImpact(top.map(t => cellKey(t.region.id, dayIdx))),
          run: () => {
            applyLaunches(
              top.map(t => cellKey(t.region.id, dayIdx)),
              `Launched ${top.length} connected agent${top.length!==1?"s":""}`
            );
          }
        });
      }

      // 3. Full day sweep
      const needDay = dayActionable(dayIdx).length;
      if (needDay > 0) {
        sugg.push({
          id: "day-sweep:" + dayIdx,
          icon: "target",
          tone: "neutral",
          title: `Resolve all of ${data.days[dayIdx].full}`,
          body: `${needDay} other cell${needDay!==1?"s":""} on this day still need action.`,
          count: needDay,
          cta: `Launch ${needDay}`,
          rationale: "Full-day sweep",
          source: "agent",
          impact: computeImpact(data.regions.filter(r => actionableCell(r.id, dayIdx) && !isLaunched(r.id, dayIdx)).map(r => cellKey(r.id, dayIdx))),
          run: () => {
            const keys = data.regions
              .filter(r => actionableCell(r.id, dayIdx) && !isLaunched(r.id, dayIdx))
              .map(r => cellKey(r.id, dayIdx));
            applyLaunches(keys, `Launched ${keys.length} for ${data.days[dayIdx].full}`);
          }
        });
      }

      // 4. Customer Manager — accept EDI tenders for the launched region/day
      // Pending contracted-customer tenders arriving for this region that would
      // consume the capacity you're about to procure, covering revenue commitments
      // without hitting the spot market.
      const cellForTenders = data.cells[regionId][dayIdx];
      const tenderPool = (() => {
        const short = Math.max(0, cellForTenders.target - cellForTenders.balance);
        const committed = Math.min(cellForTenders.customerLoadsIncoming || 0, short);
        const toProcure = Math.max(0, short - committed);
        // Available EDI tenders ~ 30-60% of to-procure count
        return Math.round(toProcure * (0.3 + ((cellForTenders.target * 7) % 3) * 0.12));
      })();
      if (tenderPool > 0) {
        // Synthesize plausible customer names from region metadata
        const custRoster = [
          "Walmart", "Target", "Home Depot", "Kroger", "Costco",
          "Lowe's", "Amazon", "PepsiCo", "Procter & Gamble", "Nestlé",
        ];
        const seed = regionId.charCodeAt(0) + dayIdx * 13;
        const pick = (n) => Array.from({length: n}, (_, i) => custRoster[(seed + i*3) % custRoster.length]);
        const nCust = Math.min(3, Math.max(1, Math.ceil(tenderPool / 3)));
        const custs = [...new Set(pick(nCust))].slice(0, nCust);
        sugg.push({
          id: "edi-tenders:" + regionId + ":" + dayIdx,
          icon: "users",
          tone: "accent",
          source: "customer",
          sourceLabel: "Customer Manager",
          title: `Accept ${tenderPool} EDI tender${tenderPool!==1?"s":""} from contracted customers`,
          body: `Inbound EDI tenders for ${region.name} on ${data.days[dayIdx].label} can cover part of the shortfall under existing rate agreements.`,
          rationale: custs.join(" · "),
          count: tenderPool,
          cta: `Accept ${tenderPool}`,
          impact: {
            onPlanDelta: 0,
            loadsProcured: 0,
            customerLoadsProtected: tenderPool,
            surplusRedistributed: 0,
            deadheadAvoided: 0,
            regionsAffected: 1,
            ediTendersAvailable: tenderPool,
            brokerageReallocatable: 0,
          },
          run: () => {
            showToast(`Accepted ${tenderPool} EDI tender${tenderPool!==1?"s":""} · ${custs[0]}${custs.length>1?" +"+(custs.length-1):""}`, tenderPool);
          }
        });
      }

      // 5. Load Manager — reallocate brokerage loads to asset fleet
      // If the launched cell or connected deficit cells have brokerage loads that
      // match lanes into your asset fleet, pull them in-house for better margin.
      const brokerAgg = (() => {
        // Look at nearby deficit cells in the same region for the week
        let total = 0;
        data.days.forEach((_, di) => {
          const c = data.cells[regionId][di];
          if (c.balance > c.target) {
            total += Math.floor((c.balance - c.target) * 0.6);
          }
        });
        return total;
      })();
      if (brokerAgg > 0) {
        sugg.push({
          id: "broker-realloc:" + regionId,
          icon: "swap",
          tone: "primary",
          source: "loads",
          sourceLabel: "Load Manager",
          title: `Reallocate ${brokerAgg} brokerage load${brokerAgg!==1?"s":""} to ${region.name} asset fleet`,
          body: `These loads are currently booked on brokerage carriers but match inbound lanes into ${region.name}. Pulling them in-house uses your own drivers and lifts margin.`,
          rationale: `Brokerage → Asset division · ${region.code}`,
          count: brokerAgg,
          cta: `Reallocate ${brokerAgg}`,
          impact: {
            onPlanDelta: 0,
            loadsProcured: brokerAgg,
            customerLoadsProtected: 0,
            surplusRedistributed: 0,
            deadheadAvoided: Math.round(brokerAgg * 0.25),
            regionsAffected: 1,
            ediTendersAvailable: 0,
            brokerageReallocatable: brokerAgg,
          },
          run: () => {
            showToast(`Moved ${brokerAgg} brokerage load${brokerAgg!==1?"s":""} to asset fleet · ${region.code}`, brokerAgg);
          }
        });
      }

      // 6. Load Manager — reschedule loads across days (keep O/D fixed)
      // Find nearest day (±1, ±2) where THIS region has surplus capacity. Shift
      // up to min(deficit, surplus) loads from the launched day into that day.
      // Origin & destination stay the same — only pickup day moves.
      const launchedCell = data.cells[regionId][dayIdx];
      const deficitToday = Math.max(0, launchedCell.target - launchedCell.balance);
      if (deficitToday > 0) {
        const candidates = [];
        [-1, 1, -2, 2].forEach(offset => {
          const di = dayIdx + offset;
          if (di < 0 || di >= data.days.length) return;
          const c = data.cells[regionId][di];
          const surplus = Math.max(0, c.balance - c.target);
          if (surplus > 0) candidates.push({ di, offset, surplus });
        });
        if (candidates.length > 0) {
          candidates.sort((a,b) => Math.abs(a.offset) - Math.abs(b.offset) || b.surplus - a.surplus);
          const best = candidates[0];
          const shift = Math.min(deficitToday, best.surplus, Math.ceil(deficitToday * 0.5));
          if (shift > 0) {
            const direction = best.offset > 0 ? "→" : "←";
            sugg.push({
              id: "reschedule:" + regionId + ":" + dayIdx + ":" + best.di,
              icon: "calendar",
              tone: "warning",
              source: "reschedule",
              sourceLabel: "Load Manager",
              title: `Reschedule ${shift} load${shift!==1?"s":""} to ${data.days[best.di].full}`,
              body: `${region.name} has ${best.surplus} surplus driver${best.surplus!==1?"s":""} on ${data.days[best.di].label} — shifting pickup by ${Math.abs(best.offset)} day${Math.abs(best.offset)!==1?"s":""} keeps O/D the same but uses capacity you already have.`,
              rationale: `${data.days[dayIdx].label} ${direction} ${data.days[best.di].label} · same O/D`,
              count: shift,
              cta: `Reschedule ${shift}`,
              impact: {
                onPlanDelta: 2,
                loadsProcured: 0,
                customerLoadsProtected: shift,
                surplusRedistributed: shift,
                deadheadAvoided: Math.round(shift * 0.3),
                regionsAffected: 1,
                ediTendersAvailable: 0,
                brokerageReallocatable: 0,
              },
              run: () => {
                showToast(`Rescheduled ${shift} load${shift!==1?"s":""} · ${data.days[dayIdx].label} ${direction} ${data.days[best.di].label}`, shift);
              }
            });
          }
        }
      }

    } else if (lastAction.kind === "day") {
      const { dayIdx } = lastAction;

      // 1. Adjacent days
      const neighbors = [dayIdx - 1, dayIdx + 1].filter(di => di >= 0 && di < data.days.length);
      neighbors.forEach(di => {
        const n = dayActionable(di).length;
        if (n === 0) return;
        sugg.push({
          id: "adj-day:" + di,
          icon: di < dayIdx ? "chevronL" : "chevronR",
          tone: "primary",
          title: `Extend coverage to ${data.days[di].full}`,
          body: `${n} region${n!==1?"s":""} on ${data.days[di].label} still ${n!==1?"have":"has"} gaps. Sweeping adjacent days keeps the plan consistent.`,
          count: n,
          cta: `Launch ${n}`,
          rationale: di < dayIdx ? "Previous day" : "Next day",
          source: "agent",
          impact: computeImpact(data.regions.filter(r => actionableCell(r.id, di) && !isLaunched(r.id, di)).map(r => cellKey(r.id, di))),
          run: () => {
            const keys = data.regions
              .filter(r => actionableCell(r.id, di) && !isLaunched(r.id, di))
              .map(r => cellKey(r.id, di));
            applyLaunches(keys, `Launched ${keys.length} for ${data.days[di].full}`);
          }
        });
      });

      // 2. Biggest remaining hotspot region across the week
      const regionScore = data.regions.map(r => {
        const days = data.days
          .map((_, di) => di)
          .filter(di => actionableCell(r.id, di) && !isLaunched(r.id, di));
        const totalShort = days.reduce((s, di) => {
          const c = data.cells[r.id][di];
          return s + Math.max(0, c.target - c.balance);
        }, 0);
        return { r, days, totalShort };
      })
      .filter(x => x.days.length >= 2)
      .sort((a, b) => b.totalShort - a.totalShort);

      if (regionScore.length > 0) {
        const top = regionScore[0];
        sugg.push({
          id: "hotspot:" + top.r.id,
          icon: "warn",
          tone: "warning",
          title: `Focus on ${top.r.name} — biggest remaining hotspot`,
          body: `${top.days.length} uncovered day${top.days.length!==1?"s":""} · ${top.totalShort} loads short across the week.`,
          count: top.days.length,
          cta: `Launch ${top.days.length}`,
          rationale: top.days.map(di => data.days[di].label).join(" · "),
          source: "agent",
          impact: computeImpact(top.days.map(di => cellKey(top.r.id, di))),
          run: () => {
            applyLaunches(
              top.days.map(di => cellKey(top.r.id, di)),
              `Launched ${top.days.length} for ${top.r.name}`
            );
          }
        });
      }

      // 3. Full week sweep
      const remaining = totalDeficit - dayActionable(dayIdx).length; // already included today
      const allRemaining = data.regions.reduce((s,r) =>
        s + data.days.reduce((ss,_,di) => ss + (actionableCell(r.id, di) && !isLaunched(r.id, di) ? 1 : 0), 0)
      , 0);

      // 2.5. Customer Manager — accept day-wide EDI tenders
      const tenderTotal = data.regions.reduce((s, r) => {
        const c = data.cells[r.id][dayIdx];
        if (c.target <= c.balance) return s;
        const short = c.target - c.balance;
        const committed = Math.min(c.customerLoadsIncoming || 0, short);
        const toProcure = Math.max(0, short - committed);
        return s + Math.round(toProcure * (0.35 + ((c.target * 5) % 3) * 0.1));
      }, 0);
      if (tenderTotal > 0) {
        const custRoster = ["Walmart","Target","Home Depot","Kroger","Costco","Lowe's","Amazon","PepsiCo"];
        const nCust = Math.min(4, Math.max(2, Math.ceil(tenderTotal / 6)));
        const startIdx = (dayIdx*2) % custRoster.length;
        const custs = custRoster.slice(startIdx, startIdx+nCust);
        sugg.push({
          id: "edi-day:" + dayIdx,
          icon: "users",
          tone: "accent",
          source: "customer",
          sourceLabel: "Customer Manager",
          title: `Accept ${tenderTotal} EDI tender${tenderTotal!==1?"s":""} across ${data.days[dayIdx].full}`,
          body: `Contracted customers have pending tenders that absorb part of today's gap under existing rate agreements — no spot exposure.`,
          rationale: custs.join(" · "),
          count: tenderTotal,
          cta: `Accept ${tenderTotal}`,
          impact: { onPlanDelta: 0, loadsProcured: 0, customerLoadsProtected: tenderTotal, surplusRedistributed: 0, deadheadAvoided: 0, regionsAffected: 0, ediTendersAvailable: tenderTotal, brokerageReallocatable: 0 },
          run: () => showToast(`Accepted ${tenderTotal} EDI tender${tenderTotal!==1?"s":""} for ${data.days[dayIdx].label}`, tenderTotal)
        });
      }

      // 2.75. Load Manager — reallocate brokerage loads to asset fleet
      const brokerTotalDay = data.regions.reduce((s, r) => {
        const c = data.cells[r.id][dayIdx];
        if (c.balance > c.target) return s + Math.floor((c.balance - c.target) * 0.6);
        return s;
      }, 0);
      if (brokerTotalDay > 0) {
        const surplusRegions = data.regions
          .filter(r => data.cells[r.id][dayIdx].balance > data.cells[r.id][dayIdx].target)
          .slice(0, 3);
        sugg.push({
          id: "broker-day:" + dayIdx,
          icon: "swap",
          tone: "primary",
          source: "loads",
          sourceLabel: "Load Manager",
          title: `Reallocate ${brokerTotalDay} brokerage load${brokerTotalDay!==1?"s":""} to asset fleet`,
          body: `Surplus driver capacity on ${data.days[dayIdx].label} can absorb loads currently booked on brokerage carriers, lifting margin and keeping trucks loaded.`,
          rationale: "Brokerage → Asset · " + surplusRegions.map(r => r.code).join(" · "),
          count: brokerTotalDay,
          cta: `Reallocate ${brokerTotalDay}`,
          impact: { onPlanDelta: 0, loadsProcured: brokerTotalDay, customerLoadsProtected: 0, surplusRedistributed: 0, deadheadAvoided: Math.round(brokerTotalDay * 0.25), regionsAffected: surplusRegions.length, ediTendersAvailable: 0, brokerageReallocatable: brokerTotalDay },
          run: () => showToast(`Moved ${brokerTotalDay} brokerage load${brokerTotalDay!==1?"s":""} to asset fleet`, brokerTotalDay)
        });
      }

      // 2.85. Load Manager — reschedule loads off launched day onto adjacent
      // days that have surplus capacity. O/D fixed, only pickup day changes.
      const rescheduleMoves = [];
      data.regions.forEach(r => {
        const c = data.cells[r.id][dayIdx];
        const deficit = Math.max(0, c.target - c.balance);
        if (deficit <= 0) return;
        let best = null;
        [-1, 1, -2, 2].forEach(offset => {
          const di = dayIdx + offset;
          if (di < 0 || di >= data.days.length) return;
          const cc = data.cells[r.id][di];
          const surplus = Math.max(0, cc.balance - cc.target);
          if (surplus <= 0) return;
          const score = surplus - Math.abs(offset) * 0.5;
          if (!best || score > best.score) best = { di, offset, surplus, score };
        });
        if (best) {
          const shift = Math.min(deficit, best.surplus, Math.ceil(deficit * 0.5));
          if (shift > 0) rescheduleMoves.push({ r, from: dayIdx, to: best.di, shift, offset: best.offset });
        }
      });
      const rescheduleTotal = rescheduleMoves.reduce((s, m) => s + m.shift, 0);
      if (rescheduleTotal > 0) {
        const topMoves = rescheduleMoves.sort((a,b) => b.shift - a.shift).slice(0, 3);
        const rationale = topMoves
          .map(m => `${m.r.code} ${data.days[m.from].label}${m.offset > 0 ? "→" : "←"}${data.days[m.to].label}`)
          .join(" · ");
        sugg.push({
          id: "reschedule-day:" + dayIdx,
          icon: "calendar",
          tone: "warning",
          source: "reschedule",
          sourceLabel: "Load Manager",
          title: `Reschedule ${rescheduleTotal} load${rescheduleTotal!==1?"s":""} off ${data.days[dayIdx].full}`,
          body: `Shift pickup by 1–2 days into adjacent surplus capacity across ${rescheduleMoves.length} region${rescheduleMoves.length!==1?"s":""}. Origin & destination stay the same — only the pickup day moves.`,
          rationale,
          count: rescheduleTotal,
          cta: `Reschedule ${rescheduleTotal}`,
          impact: {
            onPlanDelta: Math.min(rescheduleMoves.length, 4),
            loadsProcured: 0,
            customerLoadsProtected: rescheduleTotal,
            surplusRedistributed: rescheduleTotal,
            deadheadAvoided: Math.round(rescheduleTotal * 0.3),
            regionsAffected: rescheduleMoves.length,
            ediTendersAvailable: 0,
            brokerageReallocatable: 0,
          },
          run: () => showToast(`Rescheduled ${rescheduleTotal} load${rescheduleTotal!==1?"s":""} across ${rescheduleMoves.length} region${rescheduleMoves.length!==1?"s":""}`, rescheduleTotal)
        });
      }

      if (allRemaining > 0) {
        sugg.push({
          id: "week-sweep",
          icon: "target",
          tone: "neutral",
          title: "Sweep the full week",
          body: `${allRemaining} region-day${allRemaining!==1?"s":""} remain across the planning horizon.`,
          count: allRemaining,
          cta: `Launch ${allRemaining}`,
          rationale: "Whole-week sweep",
          source: "agent",
          impact: (() => {
            const keys = [];
            data.regions.forEach(r => data.days.forEach((_, di) => {
              if (actionableCell(r.id, di) && !isLaunched(r.id, di)) keys.push(cellKey(r.id, di));
            }));
            return computeImpact(keys);
          })(),
          run: () => {
            const keys = [];
            data.regions.forEach(r => data.days.forEach((_, di) => {
              if (actionableCell(r.id, di) && !isLaunched(r.id, di)) keys.push(cellKey(r.id, di));
            }));
            applyLaunches(keys, `Launched ${keys.length} agents across 7 days`);
          }
        });
      }
    }

    return sugg.filter(s => !dismissedSuggest.has(lastAction.ts + ":" + s.id)).slice(0, 4);
  }, [lastAction, launched, dismissedSuggest]);

  const hoverData = hoverCell && {
    cell: data.cells[hoverCell.regionId][hoverCell.day],
    region: data.regions.find(r=>r.id===hoverCell.regionId),
    day: data.days[hoverCell.day],
    flow: data.flows[hoverCell.regionId]?.[hoverCell.day],
  };

  // Active fleet derived from `tweaks.fleetId`. When the active fleet is
  // scope: "local", the Balance Manager hides the region grid and renders the
  // Fleet Operations dashboard instead.
  const activeFleet = fleetById(tweaks.fleetId) || FLEETS[0];
  const isLocalFleet = activeFleet?.scope === "local";

  const updateThreshold = (kpiId, value) => {
    updateTweak("kpiThresholds", { ...tweaks.kpiThresholds, [kpiId]: value });
  };
  const resetThresholds = () => updateTweak("kpiThresholds", { ...DEFAULT_KPI_THRESHOLDS });

  return (
    <>
      {/* ——— Header ——— */}
      <div className="app-header">
        <button className="header-btn"><Icon.menu/></button>
        <div className="brand">
          <div className="brand-mark"><Icon.globe style={{color:"white"}}/></div>
          <span className="brand-name">Network Manager</span>
          <Icon.chevronDown style={{color:"var(--text-mute)"}}/>
        </div>
        <div className="header-spacer"/>
        <button className="header-btn"><Icon.grid/></button>
        <button
          className={"header-btn" + (commitmentMgrOpen ? " active" : "")}
          onClick={() => setCommitmentMgrOpen(true)}
          title="Commitment Manager"
          aria-label="Commitment Manager"
        >
          <Icon.contract/>
        </button>
        <button
          className={"header-btn" + (historyOpen ? " active" : "")}
          onClick={() => setHistoryOpen(v => !v)}
          title="Action history"
          aria-label="Action history"
        >
          <Icon.clock/>
          {actionHistory.length > 0 && (
            <span className="header-btn-count">{actionHistory.length}</span>
          )}
        </button>
        <button className="header-btn"><Icon.filter/><span className="dot"/></button>
      </div>

      {/* ——— Sub-tabs ——— */}
      <div className="subtabs">
        <div
          className={"subtab" + (tweaks.topTab === "overall" ? " active" : "")}
          onClick={() => updateTweak("topTab", "overall")}
        ><Icon.sparkle/>Command Center</div>
        <div
          className={"subtab" + (tweaks.topTab === "tasks" ? " active" : "")}
          onClick={() => updateTweak("topTab", "tasks")}
        ><Icon.sparkle/>Tasks</div>
        <div
          className={"subtab" + (tweaks.topTab === "customer" ? " active" : "")}
          onClick={() => updateTweak("topTab", "customer")}
          data-trust-anchor="L2"
        ><Icon.grid/>Customer Manager</div>
        <div
          className={"subtab" + (tweaks.topTab === "loads" ? " active" : "")}
          onClick={() => updateTweak("topTab", "loads")}
          data-trust-anchor="L1"
        ><Icon.truck/>Load Manager</div>
        <div
          className={"subtab" + (tweaks.topTab === "balance" ? " active" : "")}
          onClick={() => updateTweak("topTab", "balance")}
          data-trust-anchor="L3"
        ><Icon.pin/>Balance Manager
          {unclassifiedRows.length > 0 && (
            <span
              className="subtab-count"
              title="New accounts to classify"
              onClick={(e) => { e.stopPropagation(); setClassifyDrawerOpen(true); }}
            >{unclassifiedRows.length}</span>
          )}
        </div>
        <div
          className={"subtab" + (tweaks.topTab === "agents" || tweaks.topTab === "procurement" ? " active" : "")}
          onClick={() => updateTweak("topTab", "agents")}
        ><Icon.bolt/>Agents
          {(launched.size + Object.keys(agents).length) > 0 && (
            <span className="subtab-count">{launched.size + Object.keys(agents).length}</span>
          )}
        </div>
        <div style={{flex:1}}/>
        <div className="fleet-selector" title="Scope every tab to the selected fleet">
          <Icon.truck/>
          <select
            value={tweaks.fleetId}
            onChange={(e) => {
              updateTweak("fleetId", e.target.value);
              setSelectedFleetDay(null);
              setExpandedRegion(null);
              setSelectedCell(null);
            }}
            aria-label="Fleet selector"
          >
            {FLEETS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}{f.scope === "local" ? " · local" : f.id === "all" ? "" : " · national"}
              </option>
            ))}
          </select>
        </div>
        {tweaks.topTab === "balance" && !isLocalFleet && (
        <div className="view-toggle" role="tablist" aria-label="View mode">
          <button
            className={"view-toggle-btn" + (tweaks.view === "table" ? " on" : "")}
            onClick={() => updateTweak("view", "table")}
            role="tab"
            aria-selected={tweaks.view === "table"}
          >
            <Icon.grid/> Table
          </button>
          <button
            className={"view-toggle-btn" + (tweaks.view === "map" ? " on" : "")}
            onClick={() => updateTweak("view", "map")}
            role="tab"
            aria-selected={tweaks.view === "map"}
          >
            <Icon.globe/> Map
          </button>
        </div>
        )}
      </div>

      {tweaks.topTab === "overall" ? (
        <CommandCenterOverall
          data={data}
          selectedFleet={activeFleet}
          showToast={showToast}
          logAction={logAction}
          commitmentContracts={commitmentContracts}
          commitmentAuditLog={commitmentAuditLog}
          implicitCommitments={implicitCommitmentCandidates}
          openCommitmentManager={(opts) => {
            if (opts?.candidateId) setReviewCandidateId(opts.candidateId);
            setCommitmentMgrOpen(true);
          }}
          launched={launched}
          actionableCell={actionableCell}
          isLaunched={isLaunched}
          actionHistory={actionHistory}
          updateTweak={updateTweak}
        />
      ) : tweaks.topTab === "tasks" ? (
        <TasksManager
          data={data}
          commitments={commitmentContracts}
          acceptedLoads={acceptedLoads}
          dismissedLoads={dismissedLoads}
          setAcceptedLoads={setAcceptedLoads}
          setDismissedLoads={setDismissedLoads}
          launched={launched}
          launchAgent={launchAgent}
          cellKey={cellKey}
          actionableCell={actionableCell}
          logAction={logAction}
          showToast={showToast}
          selectedFleet={activeFleet}
          implicitCommitments={implicitCommitmentCandidates}
          onReviewImplicitCommitment={(candidate) => {
            setReviewCandidateId(candidate.id);
            setCommitmentMgrOpen(true);
          }}
        />
      ) : tweaks.topTab === "customer" ? (
        <CustomerManager
          logAction={logAction}
          launched={launched}
          updateTweak={updateTweak}
          selectedFleet={activeFleet}
          classifications={classifications}
          onOpenClassifyDrawer={() => setClassifyDrawerOpen(true)}
          recordTrustSignal={recordTrustSignal}
        />
      ) : tweaks.topTab === "loads" ? (
        <LoadManager
          logAction={logAction}
          selectedFleet={activeFleet}
          onNavigate={(tab) => updateTweak("topTab", tab)}
          recordTrustSignal={recordTrustSignal}
          acceptedLoads={acceptedLoads}
          dismissedLoads={dismissedLoads}
          setAcceptedLoads={setAcceptedLoads}
          setDismissedLoads={setDismissedLoads}
        />
      ) : tweaks.topTab === "agents" || tweaks.topTab === "procurement" ? (
        <AgentsHub
          initialView={tweaks.topTab === "procurement" ? "procurement" : "procurement"}
          data={data}
          launched={launched}
          setLaunched={setLaunched}
          logAction={logAction}
          showToast={showToast}
          updateTweak={updateTweak}
          actionableCell={actionableCell}
          selectedFleet={activeFleet}
          agents={agents}
          agentRuns={agentRuns}
          activeAgentRun={activeAgentRun}
          onAgentInstall={handleAgentInstall}
          onAgentRun={handleAgentRun}
          onAgentStop={handleAgentStop}
          onAgentUninstall={handleAgentUninstall}
        />
      ) : (
      <>
      {/* ——— Action bar ——— */}
      <div className="action-bar">
        <div className="network-notice">
          <div className="network-notice-icon"><Icon.globe/></div>
          <div className="network-notice-text">
            {isLocalFleet ? (
              <>
                <div className="title">Fleet status · {activeFleet.name}</div>
                <div className="sub">
                  Region <strong>{(data.regions.find(r => r.id === activeFleet.regionId) || {}).name || activeFleet.regionId}</strong>
                  {" · "}<strong>{activeFleet.drivers}</strong> drivers
                  {" · "}<strong>{activeFleet.tractors}</strong> tractors
                  {" · "}{activeFleet.type} fleet
                </div>
              </>
            ) : (
              <>
                <div className="title">Network status · {data.meta.windowLabel}</div>
                <div className="sub">
                  Top {data.regions.length} of {data.meta.totalRegionsInNetwork} regions · {
                    data.regions.filter(r => data.cells[r.id].some(c => c.target > c.balance)).length
                  } show capacity gaps · {data.meta.totalLoads} loads, {data.meta.totalDrivers} drivers in plan
                </div>
              </>
            )}
          </div>
        </div>
        {!isLocalFleet && (
          <>
            <button
              className={"btn btn-secondary toggle-btn" + (tweaks.showSecondary ? " on" : "")}
              onClick={() => updateTweak("showSecondary", !tweaks.showSecondary)}
              title="Toggle the secondary line in each region-day"
            >
              <span className={"toggle-pip" + (tweaks.showSecondary ? " on" : "")}/>
              Detail
            </button>
            <div
              className="seg-control"
              style={{flex:"none", height:36}}
              role="group"
              aria-label="Primary metric for deficit region-days"
              title="Choose which number shows as the primary value on deficit region-days"
            >
              <button
                className={tweaks.primaryMetric === "toProcure" ? "on" : ""}
                onClick={() => updateTweak("primaryMetric", "toProcure")}
                style={{whiteSpace:"nowrap", padding:"0 12px"}}
              >To procure</button>
              <button
                className={tweaks.primaryMetric === "loadsShort" ? "on" : ""}
                onClick={() => updateTweak("primaryMetric", "loadsShort")}
                style={{whiteSpace:"nowrap", padding:"0 12px"}}
              >Loads short</button>
            </div>
            <button className="btn btn-secondary"><Icon.bell/> View available loads</button>
            <button
              className="btn btn-primary"
              onClick={() => openConfirm(buildAllPayload())}
              disabled={totalDeficit===0}
              data-trust-anchor="L5"
            >
              <Icon.target/> Launch all {totalDeficit>0?`· ${totalDeficit}`:""}
              {totalDeficit>0 && <span className="badge">{totalDeficit}</span>}
            </button>
          </>
        )}
      </div>

      {/* ——— Map view ——— */}
      {!isLocalFleet && tweaks.view === "map" && (
        <MapView
          data={data}
          selectedDay={tweaks.selectedDay}
          setSelectedDay={(i)=>updateTweak("selectedDay", i)}
          isLaunched={isLaunched}
          actionableCell={actionableCell}
          launchAgent={launchAgent}
          launchDay={launchDay}
          onCellEnter={onCellEnter}
          onCellLeave={onCellLeave}
          selectedCell={selectedCell}
          setSelectedCell={setSelectedCell}
          expandedRegion={expandedRegion}
          setExpandedRegion={setExpandedRegion}
          tweaks={tweaks}
          updateTweak={updateTweak}
          addCustomRegion={addCustomRegion}
          overrideMap={regionOverrideMap}
          setOverrideMap={setRegionOverrideMap}
        />
      )}

      {/* ——— Region × time table ——— */}
      {!isLocalFleet && tweaks.view === "table" && (
      <div className="table-wrap">
        {/* Header */}
        <div className="table-head">
          <div className="region-group" style={{display:"flex", alignItems:"center", gap:8, width:260, flex:"none"}}>
            Region
          </div>
          <div className="day-head-cells" style={{flex:1}}>
            {data.days.map((d,i)=>{
              const need = deficitCountForDay(i);
              const dayTotal = data.regions.filter(r => actionableCell(r.id, i)).length;
              const launchedForDay = dayTotal - need;
              const allDone = dayTotal > 0 && need === 0;
              return (
                <div key={i} className="day-head">
                  <span className="d-label">{d.label} <span style={{color:"var(--text-mute)",fontWeight:400}}>{d.date}</span></span>
                  {dayTotal > 0 ? (
                    <button
                      className={"day-head-launch" + (allDone ? " launched" : "")}
                      onClick={(e) => { e.stopPropagation(); openConfirm(buildDayPayload(i)); }}
                      disabled={allDone}
                      title={allDone ? `All ${dayTotal} agents launched` : `Launch ${need} agent${need!==1?"s":""} for ${d.full}`}
                      data-trust-anchor={i === 0 ? "L4" : undefined}
                    >
                      {allDone ? <Spinner/> : <Icon.target/>}
                      <span>{allDone ? "Working" : "Launch"}</span>
                      <span className="count-badge">{allDone ? dayTotal : need}</span>
                    </button>
                  ) : (
                    <span style={{fontSize:10,color:"var(--text-faint)",marginTop:4}}>No gaps</span>
                  )}
                </div>
              );
            })}
          </div>
          <div style={{width:140, textAlign:"right", paddingRight:20}}>
            7-day net
          </div>
        </div>

        {/* Rows */}
        {data.regions.map((r) => {
          const summary = regionSummary(r);
          const isExpanded = expandedRegion === r.id;
          return (
            <React.Fragment key={r.id}>
              <div className={"region-row" + (isExpanded ? " expanded" : "")}>
                <div className="region-cell">
                  <div className={"region-flag" + (r.hub ? " hub" : "")}>
                    {r.name.slice(0,2)}
                  </div>
                  <div className="region-name">
                    {r.name}
                    <span className="region-cluster">{r.cluster}{r.hub ? " · Hub" : ""}</span>
                  </div>
                </div>

                <div className="days-cells">
                  {data.cells[r.id].map((c, di) => {
                    const status = cellStatus(c);
                    const isSel = isExpanded && selectedCell && selectedCell.day === di;
                    const deltaColor = {
                      balanced: "balanced",
                      deficit: "deficit",
                      surplus: "surplus",
                    }[status.kind];
                    const launchedHere = isLaunched(r.id, di);
                    // Short = total loads we are short on (deficit)
                    // To procure = short loads that aren't already customer-committed
                    const shortCount = Math.max(0, c.target - c.balance);
                    const committedShort = Math.min(c.customerLoadsIncoming, shortCount);
                    const toProcure = Math.max(0, shortCount - committedShort);
                    // Only offer launch when there's something for the agent to do
                    const canLaunch =
                      (status.kind === "deficit" && toProcure > 0) ||
                      status.kind === "surplus";
                    const dayKey = data.days[di].key;
                    const issues = cellIssueIndex[r.id + ":" + dayKey];
                    return (
                      <div
                        key={di}
                        className={"day-cell" + (isSel ? " selected" : "")}
                        onMouseEnter={(e)=>onCellEnter(r.id, di, e)}
                        onMouseLeave={onCellLeave}
                        onClick={()=>onCellClick(r.id, di)}
                      >
                        {issues && (issues.dropped + issues.warnings) > 0 && (
                          <span
                            className={"cell-issue-dot" + (issues.dropped > 0 ? " has-dropped" : "")}
                            onClick={(e) => {
                              e.stopPropagation();
                              setDqModal({ open: true, filterCell: { regionId: r.id, dayKey } });
                            }}
                            title={`${issues.dropped} dropped · ${issues.warnings} warning${issues.warnings!==1?"s":""} — click for detail`}
                          />
                        )}
                        {status.kind === "deficit" ? (() => {
                          const primary = cellPrimary(c, tweaks.primaryMetric);
                          return (
                            <div className="cell-clear">
                              <div className="cell-line primary">
                                {primary.kind === "pill" ? (
                                  <span className="unit on-plan-pill"><Icon.check/> {primary.label}</span>
                                ) : (
                                  <>
                                    <span className={"big " + primary.color}>{primary.value}</span>
                                    <span className="unit">{primary.unit}</span>
                                  </>
                                )}
                              </div>
                              {tweaks.showSecondary && (
                                tweaks.primaryMetric === "loadsShort" ? (
                                  <div className="cell-line sub">
                                    {toProcure > 0 ? (
                                      <>
                                        <span className="big warn">{toProcure}</span>
                                        <span className="unit">to procure</span>
                                      </>
                                    ) : (
                                      <span className="unit on-plan-pill"><Icon.check/> On plan — covered by customers</span>
                                    )}
                                  </div>
                                ) : (
                                  <div className="cell-line sub">
                                    <span className="arrow">of</span>
                                    <span className="big danger">{shortCount}</span>
                                    <span className="unit">load{shortCount!==1?"s":""} short</span>
                                  </div>
                                )
                              )}
                            </div>
                          );
                        })() : status.kind === "surplus" ? (
                          <div className="cell-clear">
                            <div className="cell-line primary">
                              <span className="big primary-c">+{-status.diff}</span>
                              <span className="unit">load{-status.diff!==1?"s":""} over</span>
                            </div>
                            {tweaks.showSecondary && (
                              <div className="cell-line sub">
                                <span className="hint">target {c.target} · capacity {c.balance}</span>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="cell-clear">
                            <div className="cell-line primary">
                              {c.target > 0 ? (
                                <>
                                  <span className="big ok">{c.target}</span>
                                  <span className="unit">on plan</span>
                                </>
                              ) : (
                                <span className="unit on-plan-pill"><Icon.check/> On plan</span>
                              )}
                            </div>
                            {tweaks.showSecondary && c.target > 0 && (
                              <div className="cell-line sub">
                                <span className="hint">capacity matches target</span>
                              </div>
                            )}
                          </div>
                        )}
                        {tweaks.showDeltaBadge && launchedHere && (() => {
                          const launchTs = launched.get(cellKey(r.id, di)) || nowTick;
                          const targetUnits = status.kind === "deficit" ? toProcure : Math.abs(status.diff);
                          const completed = Math.max(0, Math.min(
                            targetUnits,
                            Math.floor((nowTick - launchTs) / AGENT_STEP_MS)
                          ));
                          const done = targetUnits > 0 && completed >= targetUnits;
                          const verb = status.kind === "deficit" ? "Securing" : "Reallocating";
                          const completedLabel = status.kind === "deficit"
                            ? `${targetUnits} load${targetUnits!==1?"s":""} secured`
                            : `${targetUnits} driver${targetUnits!==1?"s":""} reallocated`;
                          return (
                            <div className={"delta-badge " + (done ? "balanced" : deltaColor)}>
                              {done ? (
                                <><Icon.check/> Complete · {completedLabel}</>
                              ) : (
                                <><Spinner/> {verb} · {completed} of {targetUnits} completed</>
                              )}
                            </div>
                          );
                        })()}
                        {canLaunch && !launchedHere && (
                          <button
                            className="quick-launch"
                            onClick={(e)=>launchAgent(r.id, di, e)}
                            title={`Launch agent — ${r.name} · ${data.days[di].label}`}
                          >
                            <Icon.target/>
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="summary-cell">
                  <div className="value" style={{color: summary.diff>0 ? "var(--danger)" : summary.diff<0 ? "var(--primary)" : "var(--success)"}}>
                    {summary.diff>0 ? `−${summary.diff} short` : summary.diff<0 ? `+${-summary.diff} over` : "Balanced"}
                  </div>
                  <div className="label">
                    target {summary.totalTarget} / cap {summary.totalBalance}
                  </div>
                </div>
              </div>

              {isExpanded && selectedCell && (
                <DetailDrawer
                  region={r}
                  cell={data.cells[r.id][selectedCell.day]}
                  day={data.days[selectedCell.day]}
                  flow={data.flows[r.id][selectedCell.day]}
                  colorMode={tweaks.colorMode}
                  onClose={()=>{setExpandedRegion(null); setSelectedCell(null);}}
                  dataInaccuracies={data.dataInaccuracies || []}
                  onOpenDataQuality={() => setDqModal({
                    open: true,
                    filterCell: { regionId: r.id, dayKey: data.days[selectedCell.day].key }
                  })}
                  launched={isLaunched(r.id, selectedCell.day)}
                  onLaunch={() => launchAgent(r.id, selectedCell.day)}
                />
              )}
            </React.Fragment>
          );
        })}
      </div>
      )}

      {/* ——— Local-fleet view ——— */}
      {isLocalFleet && (
        <FleetOperations
          fleet={activeFleet}
          data={data}
          kpiThresholds={tweaks.kpiThresholds}
          onThresholdChange={updateThreshold}
          onResetThresholds={resetThresholds}
          selectedDay={tweaks.selectedDay}
          onSelectDay={(i) => updateTweak("selectedDay", i)}
          launched={launched}
          onLaunchAgent={launchAgent}
          nowTick={nowTick}
        />
      )}

      {/* ——— Footer ——— */}
      {!isLocalFleet && (
        <div className="app-footer">
          <Icon.clock/>
          <span>Last solved {new Date(data.meta.solvedAt).toLocaleString('en-US',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})} EST</span>
          <span className="sep">·</span>
          <span>{data.meta.procureRecs} procure · {data.meta.brokerRecs} broker-out · {data.meta.rescheduleRecs} reschedule</span>
          <div style={{flex:1}}/>
          <span style={{color:"var(--text-mute)"}}>Showing 1–{data.regions.length} of {data.meta.totalRegionsInNetwork} regions</span>
          <button className="header-btn" style={{width:32,height:32}}><Icon.chevronL/></button>
          <button className="header-btn" style={{width:32,height:32}}><Icon.chevronR/></button>
        </div>
      )}
      </>
      )}

      {/* ——— Toast ——— */}
      {toast && (
        <div
          className={"toast" + (toast.onClick ? " clickable" : "")}
          onClick={toast.onClick ? () => { toast.onClick(); setToast(null); } : undefined}
          role={toast.onClick ? "button" : undefined}
          tabIndex={toast.onClick ? 0 : undefined}
        >
          <Spinner/> <span>{toast.msg}</span>
          {toast.count > 1 && <span className="count">×{toast.count}</span>}
          {toast.actions && toast.actions.map((a, i) => (
            <button
              key={i}
              className={"toast-action" + (a.primary ? " toast-action-primary" : "")}
              onClick={(e) => { e.stopPropagation(); a.onClick(); setToast(null); }}
            >
              {a.label}
            </button>
          ))}
        </div>
      )}

      {/* ——— Suggested next actions ——— */}
      {suggestions.length > 0 && (
        <div className="suggest-panel" role="region" aria-label="Suggested next actions">
          <div className="suggest-head">
            <div className="suggest-head-left">
              <div className="suggest-spark" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l1.8 5.4 5.4 1.8-5.4 1.8L12 16.4l-1.8-5.4L4.8 9.2l5.4-1.8zM18 14l.9 2.7 2.7.9-2.7.9L18 21l-.9-2.5-2.7-.9 2.7-.9z"/></svg>
              </div>
              <div>
                <div className="suggest-kicker">Suggested next actions</div>
                <div className="suggest-sub">Based on what you just launched</div>
              </div>
            </div>
            <button
              className="suggest-close"
              onClick={() => { setLastAction(null); setDismissedSuggest(new Set()); }}
              title="Dismiss suggestions"
              aria-label="Dismiss suggestions"
            >
              <Icon.cross/>
            </button>
          </div>
          <div className="suggest-list">
            {suggestions.map((s) => {
              const IconC = Icon[s.icon] || Icon.target;
              const chips = s.impact ? impactChips(s.impact) : [];
              const sourceLabels = {
                agent: "Procurement Agent",
                customer: s.sourceLabel || "Customer Manager",
                loads: s.sourceLabel || "Load Manager",
              };
              return (
                <div key={s.id} className={"suggest-item tone-" + s.tone}>
                  <div className="suggest-icon"><IconC/></div>
                  <div className="suggest-body">
                    <div className="suggest-source-row">
                      <span className={"suggest-source src-" + (s.source || "agent")}>
                        {sourceLabels[s.source || "agent"]}
                      </span>
                      <span className="suggest-rationale">{s.rationale}</span>
                    </div>
                    <div className="suggest-title">{s.title}</div>
                    <div className="suggest-desc">{s.body}</div>
                    {chips.length > 0 && (
                      <div className="suggest-impact">
                        <div className="suggest-impact-label">Why this helps</div>
                        <div className="suggest-impact-chips">
                          {chips.map((chip, i) => {
                            const ChipIcon = Icon[chip.icon] || Icon.arrowUp;
                            return (
                              <span key={i} className={"impact-chip impact-" + chip.kind}>
                                <ChipIcon/> {chip.label}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="suggest-cta">
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        s.run();
                        logAction({
                          icon: s.icon || "target",
                          source: s.sourceLabel || (
                            s.source === "customer" ? "Customer Manager" :
                            s.source === "loads" || s.source === "reschedule" ? "Load Manager" :
                            "Procurement Agent"
                          ),
                          title: s.title,
                          detail: s.rationale,
                          count: s.count || 1,
                        });
                        const k = lastAction.ts + ':' + s.id;
                        const n = new Set(dismissedSuggest); n.add(k); setDismissedSuggest(n);
                      }}
                    >
                      {s.source === "customer" ? <Icon.users/> : s.source === "loads" ? <Icon.truck/> : <Icon.target/>}
                      {" "}{s.cta}
                    </button>
                    <button
                      className="suggest-skip"
                      onClick={() => { const k = lastAction.ts + ':' + s.id; const n = new Set(dismissedSuggest); n.add(k); setDismissedSuggest(n); }}
                      title="Skip this suggestion"
                    >Skip</button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ——— Tooltip ——— */}
      {hoverData && (
        <Tooltip
          cell={hoverData.cell}
          region={hoverData.region}
          day={hoverData.day}
          flow={hoverData.flow}
          variant={tweaks.tooltipVariant}
          colorMode={tweaks.colorMode}
          anchor={hoverPos}
          launched={isLaunched(hoverCell.regionId, hoverCell.day)}
          rec={
            cellStatus(hoverData.cell).kind === "surplus"
              ? buildSurplusRec(data, hoverCell.regionId, hoverCell.day)
              : null
          }
          onLaunch={() => {
            launchAgent(hoverCell.regionId, hoverCell.day);
          }}
          onViewInMap={() => {
            // Switch to map view, jump to the hovered cell's day, and focus
            // that region so the map opens with arcs already drawn for it.
            updateTweak("view", "map");
            updateTweak("selectedDay", hoverCell.day);
            setSelectedCell({ regionId: hoverCell.regionId, day: hoverCell.day });
            setExpandedRegion(hoverCell.regionId);
            setHoverCell(null);
          }}
          onMouseEnter={onTooltipEnter}
          onMouseLeave={onTooltipLeave}
        />
      )}

      {/* ——— Action history side panel ——— */}
      <div
        className={"history-panel" + (historyOpen ? " open" : "")}
        role="complementary"
        aria-label="Action history"
        aria-hidden={!historyOpen}
      >
        <div className="history-head">
          <div className="history-head-left">
            <div className="history-head-icon"><Icon.clock/></div>
            <div>
              <div className="history-title">Action history</div>
              <div className="history-sub">
                {actionHistory.length === 0
                  ? "No actions yet"
                  : `${actionHistory.length} action${actionHistory.length!==1?"s":""} · this session`}
              </div>
            </div>
          </div>
          <button
            className="suggest-close"
            onClick={() => setHistoryOpen(false)}
            title="Close"
            aria-label="Close action history"
          >
            <Icon.cross/>
          </button>
        </div>
        <div className="history-body">
          {actionHistory.length === 0 ? (
            <div className="history-empty">
              <div className="history-empty-icon"><Icon.clock/></div>
              <div className="history-empty-title">Nothing here yet</div>
              <div className="history-empty-sub">
                Actions you take — launching agents, accepting tenders,
                reallocating loads, rescheduling — will show up here in
                the order you did them.
              </div>
            </div>
          ) : (
            <ol className="history-list">
              {actionHistory.map((entry, idx) => {
                const IconC = Icon[entry.icon] || Icon.target;
                const d = new Date(entry.ts);
                const time = d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
                return (
                  <li key={entry.id} className="history-item">
                    <div className="history-item-rail">
                      <div className="history-item-dot"><IconC/></div>
                      {idx < actionHistory.length - 1 && <div className="history-item-line"/>}
                    </div>
                    <div className="history-item-body">
                      <div className="history-item-meta">
                        <span className="history-item-source">{entry.source}</span>
                        <span className="history-item-time">{time}</span>
                      </div>
                      <div className="history-item-title">{entry.title}</div>
                      {entry.detail && (
                        <div className="history-item-detail">{entry.detail}</div>
                      )}
                      {entry.count > 1 && (
                        <div className="history-item-count">
                          <Icon.check/> {entry.count} actions completed
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
        {actionHistory.length > 0 && (
          <div className="history-foot">
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setActionHistory([])}
            >
              Clear history
            </button>
          </div>
        )}
      </div>
      {historyOpen && (
        <div
          className="history-scrim"
          onClick={() => setHistoryOpen(false)}
          aria-hidden="true"
        />
      )}

      {dqModal.open && (
        <DataInaccuraciesModal
          rows={data.dataInaccuracies || []}
          regions={data.regions}
          days={data.days}
          filterCell={dqModal.filterCell}
          onClose={() => setDqModal({ open: false, filterCell: null })}
        />
      )}

      {/* ——— Confirm modal for day / week launches ——— */}
      {confirmAction && (
        <ConfirmModal
          action={confirmAction}
          holdProgress={holdProgress}
          startHold={startHold}
          cancelHold={cancelHold}
          onCancel={closeConfirm}
          onExecuteClick={executeConfirmed}
        />
      )}

      {/* ——— Tweaks panel ——— */}
      <div className={"tweaks" + (tweaksOpen ? " open" : "")}>
        <div className="tweaks-head">
          <span>Tweaks</span>
          <button className="btn btn-ghost btn-sm" onClick={()=>setTweaksOpen(false)}><Icon.cross/></button>
        </div>
        <div className="tweaks-body">
          <div className="tweak-row">
            <label>Hover tooltip style</label>
            <div className="seg-control">
              {[
                {k:"formula", l:"Formula"},
                {k:"stack",   l:"Stacked"},
                {k:"combined",l:"Both"},
              ].map(o => (
                <button key={o.k} className={tweaks.tooltipVariant===o.k?"on":""} onClick={()=>updateTweak("tooltipVariant", o.k)}>{o.l}</button>
              ))}
            </div>
          </div>
          <div className="tweak-row">
            <label>Color semantics</label>
            <div className="seg-control">
              {[
                {k:"redGreen",     l:"Red / Green"},
                {k:"singleAccent", l:"Blue only"},
              ].map(o => (
                <button key={o.k} className={tweaks.colorMode===o.k?"on":""} onClick={()=>updateTweak("colorMode", o.k)}>{o.l}</button>
              ))}
            </div>
          </div>
          <div className="tweak-row">
            <label>Cell badges</label>
            <div className="seg-control">
              <button className={tweaks.showDeltaBadge?"on":""} onClick={()=>updateTweak("showDeltaBadge", true)}>Shown</button>
              <button className={!tweaks.showDeltaBadge?"on":""} onClick={()=>updateTweak("showDeltaBadge", false)}>Hidden</button>
            </div>
          </div>
          <div style={{fontSize:11,color:"var(--text-mute)",lineHeight:"16px"}}>
            <strong style={{color:"var(--text-dim)"}}>How to read a region-day:</strong><br/>
            <span style={{fontVariantNumeric:"tabular-nums"}}><strong>target</strong>/<span style={{color:"var(--text-mute)"}}>balance</span></span> — outbound loads to dispatch over driver capacity available. Hover for the sourcing breakdown: customer-committed vs. to-procure.
          </div>
        </div>
      </div>

      {commitmentMgrOpen && (
        <CommitmentManager
          onClose={() => { setCommitmentMgrOpen(false); setPassiveSeedAccounts(null); setReviewCandidateId(null); }}
          logAction={logAction}
          showToast={showToast}
          contracts={commitmentContracts}
          setContracts={setCommitmentContracts}
          auditLog={commitmentAuditLog}
          appendAudit={appendCommitmentAudit}
          customers={COMMITMENT_DATA.customers}
          initialPassiveSeed={passiveSeedAccounts}
          loads={LOAD_DATA.loads}
          initialReviewCandidateId={reviewCandidateId}
        />
      )}

      {classifyDrawerOpen && (
        <AccountClassificationDrawer
          rows={unclassifiedRows}
          onConfirm={(choices) => {
            // Snapshot before mutating state — `unclassifiedRows` will shrink
            // as classifyAccount fires, but we need the rows that were passive
            // in this batch for the uploader hand-off.
            const passiveRows = unclassifiedRows.filter(r => choices[r.id] === "passive");
            Object.entries(choices).forEach(([rowId, choice]) => classifyAccount(rowId, choice));
            setClassifyDrawerOpen(false);
            if (passiveRows.length > 0) {
              setPostClassifyPrompt({ passiveRows });
            }
          }}
          onClose={() => setClassifyDrawerOpen(false)}
        />
      )}

      {postClassifyPrompt && (
        <div className="ccm-backdrop" onClick={() => setPostClassifyPrompt(null)}>
          <div className="ccm-dialog" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480 }}>
            <div className="ccm-head tone-info">
              <div className="ccm-head-icon tone-info"><Icon.doc/></div>
              <div className="ccm-head-text">
                <div className="ccm-head-kicker">
                  <span className="ccm-sev tone-info">NEXT STEP</span>
                </div>
                <div className="ccm-head-title">
                  {postClassifyPrompt.passiveRows.length} passive account{postClassifyPrompt.passiveRows.length !== 1 ? "s" : ""} need{postClassifyPrompt.passiveRows.length === 1 ? "s" : ""} a commitment
                </div>
                <div className="ccm-head-sub">
                  Would you like to create the commitment{postClassifyPrompt.passiveRows.length === 1 ? "" : "s"} now, or go back to the Balance Manager?
                </div>
              </div>
              <button className="ccm-close" onClick={() => setPostClassifyPrompt(null)} aria-label="Close"><Icon.cross/></button>
            </div>
            <div className="ccm-body" style={{ padding: "8px 16px 12px" }}>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "var(--text-dim)", display: "flex", flexDirection: "column", gap: 2 }}>
                {postClassifyPrompt.passiveRows.map(r => (
                  <li key={r.id}>
                    <strong style={{ color: "var(--text)" }}>{r.customerName}</strong>
                    <span style={{ color: "var(--text-faint)" }}> · {r.contractId}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="ccm-footer">
              <button className="ccm-btn ghost" onClick={() => setPostClassifyPrompt(null)}>
                Back to Balance Manager
              </button>
              <div className="ccm-footer-spacer"/>
              <button
                className="ccm-btn primary"
                onClick={() => {
                  setPassiveSeedAccounts(postClassifyPrompt.passiveRows);
                  setCommitmentMgrOpen(true);
                  setPostClassifyPrompt(null);
                }}
              >
                <Icon.upload/> Create commitment{postClassifyPrompt.passiveRows.length === 1 ? "" : "s"} now
              </button>
            </div>
          </div>
        </div>
      )}

      <TrustProgressPanel
        trust={trust}
        onNavigate={(tab) => updateTweak("topTab", tab)}
      />
    </>
  );
}

export { App };
