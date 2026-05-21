import React from "react";
import { Icon, Spinner } from "./icons.jsx";
import { parseCommitmentDocument, withLegacyAliases, buildDraftsFromMapping, inspectSheets, VALID_CONTRACT_FIELDS, VALID_LANE_FIELDS } from "../lib/parse-commitment-llm.js";
import { inspectFileForGrouping, fingerprintFromHeaders, realignMappingToFileHeaders, isTabularExt, getFileExt } from "../lib/fingerprint-files.js";
import { createLimiter } from "../lib/concurrency-limit.js";
import { detectImplicitCommitments } from "../lib/detect-implicit-commitments.js";
import {
  deriveHealth,
  deriveProgressPace,
  HEALTH_LABELS,
  HEALTH_ORDER,
  PACE_LABELS,
  REQUIRED_FIELDS,
  formatFieldLabel,
  formatIsoToShort,
  formatRelativeDays,
  isRequired,
  validateContract,
} from "../lib/commitment-health.js";
import { NetworkChat } from "./network-chat.jsx";
import { CustomerActivityStrip, CustomerInsightsPanel } from "./customer-insights.jsx";
import {
  generateCommitmentActions,
  mockCommitmentActions,
  streamActionNarrative,
  mockActionNarrative,
  streamKpiExplain,
  mockKpiExplain,
} from "../lib/atlas-commitment-actions.js";
import Anthropic from "@anthropic-ai/sdk";
import mammoth from "mammoth";
import * as XLSX from "xlsx";

const { useState, useEffect, useMemo, useRef, useCallback } = React;

// Operator identity — placeholder until the app has a real auth concept.
const OPERATOR = "operator";

// ─────────────────────────────────────────────────────────────────────
// HealthPill — colored dot + label, used in list rows and detail header
// ─────────────────────────────────────────────────────────────────────
function HealthPill({ state, reasons, size = "default" }) {
  const meta = HEALTH_LABELS[state] || { label: state, color: "#999" };
  const tip = reasons && reasons.length ? reasons.join(" · ") : meta.label;
  return (
    <span
      className={"cmt-health-pill cmt-health-" + state + (size === "lg" ? " cmt-health-lg" : "")}
      style={{ "--health-color": meta.color }}
      title={tip}
    >
      <span className="cmt-health-dot"/>
      <span className="cmt-health-label">{meta.label}</span>
    </span>
  );
}

// ─────────────────────────────────────────────────────────────────────
// ContractProgressBar — delivered fill + "expected" tick + pace pill.
// Two variants:
//   - "compact" (list rows): slim bar + percent text, no pills
//   - "full" (detail header): status pill row + donut + bar with expected
//     label, days-left, fraction
// ─────────────────────────────────────────────────────────────────────
function ContractProgressBar({ contract, variant = "compact" }) {
  const pace = useMemo(() => deriveProgressPace(contract), [contract]);
  const noTarget = pace.target === 0;
  const fillPct = noTarget ? 0 : Math.min(100, pace.pct);
  const overflowPct = noTarget ? 0 : Math.max(0, Math.min(100, pace.pct - 100));
  const expected = pace.expectedPct;
  const paceMeta = PACE_LABELS[pace.pace] || PACE_LABELS.no_target;

  if (variant === "compact") {
    return (
      <div className="cmt-progbar cmt-progbar-compact" title={`${pace.delivered}/${pace.target} · ${paceMeta.label}`}>
        <div className={"cmt-progbar-track tone-" + pace.pace}>
          <div className="cmt-progbar-fill" style={{ width: fillPct + "%" }}/>
          {overflowPct > 0 && (
            <div className="cmt-progbar-over" style={{ width: overflowPct + "%" }}/>
          )}
          {expected != null && !noTarget && (
            <div className="cmt-progbar-tick" style={{ left: Math.min(100, expected) + "%" }}/>
          )}
        </div>
        <div className="cmt-progbar-text">
          {noTarget ? (
            <span className="cmt-progbar-muted">—</span>
          ) : (
            <>
              <span className="cmt-progbar-pct">{pace.pct}%</span>
              <span className="cmt-progbar-frac">{pace.delivered}/{pace.target}</span>
            </>
          )}
        </div>
      </div>
    );
  }

  // full
  return (
    <div className="cmt-progbar cmt-progbar-full">
      <div className="cmt-progbar-head">
        <div className="cmt-progbar-head-l">
          {contract.contractType && (
            <span className="cmt-progbar-pill cmt-progbar-pill-type">
              <Icon.check/>
              <span>{contract.contractType === "BID" ? "Bid" : contract.contractType === "AWARD" ? "Award" : "Committed"}</span>
            </span>
          )}
          {!noTarget && (
            <span className={"cmt-progbar-pill cmt-progbar-pill-pace tone-" + pace.pace}>
              <span className="cmt-progbar-pill-dot"/>
              <span>{paceMeta.label}</span>
            </span>
          )}
          {pace.daysLeft != null && (
            <span className="cmt-progbar-days">
              {pace.daysLeft > 0
                ? `${pace.daysLeft} day${pace.daysLeft === 1 ? "" : "s"} left`
                : pace.daysLeft === 0
                ? "Ends today"
                : `Ended ${Math.abs(pace.daysLeft)} day${Math.abs(pace.daysLeft) === 1 ? "" : "s"} ago`}
            </span>
          )}
        </div>
        <div className="cmt-progbar-head-r">
          <ProgressDonut delivered={pace.delivered} target={pace.target} size={28}/>
          <div className="cmt-progbar-headline">
            <div className="cmt-progbar-pct-lg">{noTarget ? "—" : `${pace.pct}%`}</div>
            {!noTarget && <div className="cmt-progbar-frac-lg">{pace.delivered}/{pace.target}</div>}
          </div>
        </div>
      </div>

      <div className="cmt-progbar-barwrap">
        <div className={"cmt-progbar-track cmt-progbar-track-lg tone-" + pace.pace}>
          <div className="cmt-progbar-fill" style={{ width: fillPct + "%" }}/>
          {overflowPct > 0 && (
            <div className="cmt-progbar-over" style={{ width: overflowPct + "%" }}/>
          )}
          {expected != null && !noTarget && (
            <>
              <div className="cmt-progbar-tick cmt-progbar-tick-lg" style={{ left: Math.min(100, expected) + "%" }}/>
              <div className="cmt-progbar-tick-label" style={{ left: Math.min(100, expected) + "%" }}>expected</div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// KpiRow — five KPI cards summarizing contract data quality, health,
// and lifecycle attention. Reuses the .cc-kpi-* styles from the command
// center for visual consistency.
// ─────────────────────────────────────────────────────────────────────
// Module-scope cache for KPI hover narratives — survives tab-switch like the
// hero card narratives. Keyed by KPI id within a per-contracts-fingerprint
// bucket so edits invalidate stale text. Bump KPI_NARRATIVE_VERSION whenever
// the prompt or length budget changes so cached long-form text is dropped.
const KPI_NARRATIVE_VERSION = "v3-bold";
let _kpiNarrativeCache = null; // { version, contractsKey, byId: { [id]: { text, status } } }

// Open-on-hover delays. Wait HOVER_OPEN_DELAY_MS before showing the popover so
// mice that just sweep across the strip don't trigger a stream. If another
// popover is already open, switching is instant — that's a deliberate move.
const HOVER_OPEN_DELAY_MS = 500;
const HOVER_CLOSE_DELAY_MS = 160;

// Inline Markdown bold renderer — turns "**foo**" into <strong>foo</strong>
// while leaving the rest of the text alone. Used by every Atlas narrative
// popover so the LLM can highlight the sharp facts (contract IDs, %s, days).
function renderInlineBold(text) {
  if (!text) return text;
  const parts = String(text).split(/\*\*(.+?)\*\*/g);
  return parts.map((p, i) => (i % 2 === 1 ? <strong key={i}>{p}</strong> : p));
}

export function KpiRow({ contracts, onJumpToContracts }) {
  const kpis = useMemo(() => {
    const total = contracts.length;
    let atRisk = 0;
    let expiringSoon = 0;
    let underperforming = 0;
    let expired = 0;
    let weeklyRevenue = 0;
    contracts.forEach(c => {
      const h = deriveHealth(c);
      if (h.state === "at_risk") atRisk++;
      else if (h.state === "expiring_soon") expiringSoon++;
      else if (h.state === "underperforming") underperforming++;
      else if (h.state === "expired") expired++;

      // Sum weekly contracted revenue across non-expired contracts. Volume
      // frequencies in the data include BY-WEEK / WEEKLY / MONTHLY; we
      // normalize to a per-week figure.
      if (h.state !== "expired") {
        (c.lanes || []).forEach(lane => {
          const rate = Number(lane.committedRate) || 0;
          const vol = Number(lane.committedVol) || 0;
          const freq = String(lane.volFrequency || c.volFrequency || "WEEKLY").toUpperCase();
          let weeklyVol = vol;
          if (freq.includes("MONTH")) weeklyVol = vol / 4.345;
          else if (freq.includes("ANNUAL") || freq.includes("YEAR")) weeklyVol = vol / 52;
          weeklyRevenue += weeklyVol * rate;
        });
      }
    });
    const active = total - expired;
    return { total, atRisk, expiringSoon, underperforming, expired, active, weeklyRevenue };
  }, [contracts]);

  const weekOfLabel = useMemo(() => {
    const d = new Date();
    const day = d.getDay();             // 0=Sun..6=Sat
    const back = (day + 6) % 7;         // days back to Monday
    d.setDate(d.getDate() - back);
    const month = d.toLocaleString("en-US", { month: "short" });
    return `Week of ${month} ${d.getDate()}`;
  }, []);

  const fmtMoney = (n) => {
    if (!n) return "$0";
    if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 10_000)    return `$${Math.round(n / 1000)}K`;
    if (n >= 1_000)     return `$${(n / 1000).toFixed(1)}K`;
    return `$${Math.round(n).toLocaleString()}`;
  };

  // KPI tile config — drives both the JSX render, the hover-narrative call,
  // and the click-through health filter applied to the Contracts list.
  const tiles = useMemo(() => [
    {
      id: "weekly_revenue",
      label: "Weekly contracted revenue",
      icon: "dollar", iconTone: "success", valueTone: "ok",
      value: fmtMoney(kpis.weeklyRevenue),
      sub: weekOfLabel,
      delta: "▲ 5pt", deltaTone: "up",
      sparkPath: "M0,20 L14,18 L28,17 L42,15 L56,13 L70,11 L84,9 L100,7",
      sparkColor: "var(--success)",
      healthFilter: "all",                  // revenue spans the whole book
    },
    {
      id: "at_risk",
      label: "At risk",
      icon: "warn", iconTone: "danger", valueTone: "danger",
      value: <>{kpis.atRisk}<span className="unit">contracts</span></>,
      sub: "Missing required or stale",
      delta: "▼ 2", deltaTone: "down",
      sparkPath: "M0,8 L14,9 L28,10 L42,12 L56,14 L70,15 L84,17 L100,19",
      sparkColor: "var(--danger)",
      healthFilter: "at_risk",
    },
    {
      id: "expiring_soon",
      label: "Expiring soon",
      icon: "clock", iconTone: "warning", valueTone: "warn",
      value: <>{kpis.expiringSoon}<span className="unit">contracts</span></>,
      sub: "Expire in next 30 days",
      delta: "● stable", deltaTone: "flat",
      sparkPath: "M0,15 L14,14 L28,16 L42,15 L56,14 L70,15 L84,14 L100,15",
      sparkColor: "var(--warning)",
      healthFilter: "expiring_soon",
    },
    {
      id: "underperforming",
      label: "Underperforming",
      icon: "warn", iconTone: "danger", valueTone: "danger",
      value: <>{kpis.underperforming}<span className="unit">contracts</span></>,
      sub: "Acceptance below contracted %",
      delta: "▼ 1", deltaTone: "down",
      sparkPath: "M0,5 L14,7 L28,9 L42,11 L56,13 L70,14 L84,16 L100,17",
      sparkColor: "var(--danger)",
      healthFilter: "underperforming",
    },
    {
      id: "active",
      label: "Active contracts",
      icon: "contract", iconTone: "primary", valueTone: "primary",
      value: <>{kpis.active}<span className="unit">active</span></>,
      sub: `of ${kpis.total} total · ${kpis.expired} expired`,
      delta: "▲ 1", deltaTone: "up",
      sparkPath: "M0,18 L14,17 L28,16 L42,15 L56,14 L70,12 L84,10 L100,8",
      sparkColor: "var(--primary)",
      healthFilter: "all",                  // active = everything not expired; no chip exists
    },
  ], [kpis, weekOfLabel]);

  // ── Hover-narrative state, mirroring the hero action-card pattern.
  const contractsKey = useMemo(() => contractsKeyOf(contracts), [contracts]);
  const cached = (_kpiNarrativeCache?.version === KPI_NARRATIVE_VERSION
    && _kpiNarrativeCache?.contractsKey === contractsKey)
    ? _kpiNarrativeCache.byId
    : null;
  const [narratives, setNarratives] = useState(() => freezeHeroNarratives(cached) || {});
  const [hoveredId, setHoveredId] = useState(null);
  const abortsRef = useRef(new Map());
  const hoverTimeoutRef = useRef(null);

  // Mirror to module cache so it survives tab-switch.
  useEffect(() => {
    _kpiNarrativeCache = { version: KPI_NARRATIVE_VERSION, contractsKey, byId: narratives };
  }, [contractsKey, narratives]);

  // Invalidate stale text when the contracts fingerprint changes (uploads etc.).
  useEffect(() => {
    if (cached) return;
    setNarratives({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contractsKey]);

  // Abort any in-flight streams on unmount.
  useEffect(() => () => {
    abortsRef.current.forEach((c) => c.abort());
    abortsRef.current.clear();
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
  }, []);

  const ensureNarrative = (tile) => {
    if (narratives[tile.id]) return; // cached
    const apiKeyMissing = !import.meta.env.VITE_ANTHROPIC_API_KEY;
    if (apiKeyMissing) {
      const text = mockKpiExplain({ kpi: { id: tile.id, label: tile.label, value: typeof tile.value === "string" ? tile.value : String(tile.value) }, contracts });
      setNarratives((prev) => ({ ...prev, [tile.id]: { text, status: "done" } }));
      return;
    }
    const controller = new AbortController();
    abortsRef.current.set(tile.id, controller);
    setNarratives((prev) => ({ ...prev, [tile.id]: { text: "", status: "streaming" } }));
    // Coerce React-node values to a plain string for the prompt.
    let displayValue = tile.value;
    if (typeof displayValue !== "string") {
      // Build a serializable string from the tile metadata.
      const numericMatch = ({ at_risk: kpis.atRisk, expiring_soon: kpis.expiringSoon, underperforming: kpis.underperforming, active: kpis.active })[tile.id];
      displayValue = numericMatch != null ? `${numericMatch} contracts` : tile.label;
    }
    streamKpiExplain({
      kpi: { id: tile.id, label: tile.label, value: displayValue, sub: tile.sub },
      contracts,
      signal: controller.signal,
      onChunk: (delta) => {
        setNarratives((prev) => {
          const cur = prev[tile.id] || { text: "", status: "streaming" };
          return { ...prev, [tile.id]: { text: cur.text + delta, status: "streaming" } };
        });
      },
    })
      .then(({ text }) => {
        if (controller.signal.aborted) return;
        setNarratives((prev) => ({ ...prev, [tile.id]: { text, status: "done" } }));
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        const fallback = mockKpiExplain({ kpi: { id: tile.id, label: tile.label, value: displayValue }, contracts });
        setNarratives((prev) => ({ ...prev, [tile.id]: { text: fallback, status: "error" } }));
        // eslint-disable-next-line no-console
        console.warn("Atlas KPI explain failed for", tile.id, err);
      });
  };

  const onEnter = (tile) => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    if (hoveredId) {
      // Another tile already showing — switch instantly, no cold-start wait.
      setHoveredId(tile.id);
      ensureNarrative(tile);
      return;
    }
    hoverTimeoutRef.current = setTimeout(() => {
      setHoveredId(tile.id);
      ensureNarrative(tile);
    }, HOVER_OPEN_DELAY_MS);
  };
  const onLeave = () => {
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    hoverTimeoutRef.current = setTimeout(() => setHoveredId(null), HOVER_CLOSE_DELAY_MS);
  };

  return (
    <div className="cc-kpi-strip cmt-kpi-strip">
      {tiles.map((tile) => {
        const IconC = Icon[tile.icon] || Icon.dot;
        const narrative = narratives[tile.id];
        const showPop = hoveredId === tile.id;
        return (
          <div
            key={tile.id}
            className="cc-kpi-card cmt-kpi-card-hoverable"
            role="button"
            tabIndex={0}
            onMouseEnter={() => onEnter(tile)}
            onMouseLeave={onLeave}
            onFocus={() => onEnter(tile)}
            onBlur={onLeave}
            onClick={() => onJumpToContracts && onJumpToContracts(tile.healthFilter)}
            onKeyDown={(e) => {
              if ((e.key === "Enter" || e.key === " ") && onJumpToContracts) {
                e.preventDefault();
                onJumpToContracts(tile.healthFilter);
              }
            }}
          >
            <div className="cc-kpi-head">
              <span className="cc-kpi-label">{tile.label}</span>
              <span className={"cc-kpi-icon tone-" + tile.iconTone}><IconC/></span>
            </div>
            <div className={"cc-kpi-value " + tile.valueTone}>{tile.value}</div>
            <div className="cc-kpi-sub">
              {tile.sub}
              <span className={"cc-kpi-delta " + tile.deltaTone}>{tile.delta}</span>
            </div>
            <svg className="cc-kpi-spark" viewBox="0 0 100 28" preserveAspectRatio="none">
              <path d={tile.sparkPath} fill="none" stroke={tile.sparkColor} strokeWidth="1.5"/>
            </svg>
            {showPop && (
              <div className="cc-hero-action-narrative cmt-kpi-narrative" role="tooltip">
                <div className="cc-hero-action-narrative-head">
                  <Icon.sparkle/>
                  <span>Why this matters</span>
                </div>
                <div className="cc-hero-action-narrative-body">
                  {!narrative || narrative.status === "pending" || (narrative.status === "streaming" && !narrative.text)
                    ? <span className="cc-hero-action-narrative-dim">Atlas is thinking…</span>
                    : renderInlineBold(narrative.text)}
                  {narrative?.status === "streaming" && narrative.text && <span className="cc-hero-action-narrative-cursor">▍</span>}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// CommitmentActionsHero — dynamic action cards generated by Atlas
// ─────────────────────────────────────────────────────────────────────
//
// Mirrors the TasksManager pattern from src/components/tasks-manager.jsx:
// Opus call returns 2-4 outcome-first cards bundled by contractId, with
// retry-on-overload, mock fallback when no API key, and a lazy hover
// narrative streamed from Sonnet.

const HERO_RETRY_BACKOFF_MS = [4000, 10000];
const HERO_LOADING_MESSAGE_INTERVAL_MS = 2000;

// Module-scope session cache so the hero cards survive tab-switch
// unmount/remount. Cleared on full page reload. Refreshed when the user hits
// Regenerate, or auto-refreshed if the contracts set changes shape. Bump
// HERO_NARRATIVE_VERSION whenever the narrative prompt changes so cached
// pre-prompt-change text is dropped.
const HERO_NARRATIVE_VERSION = "v3-needs-review";
let _heroPersistedState = null; // { version, actions, narratives, generatedAt, usedMock, contractsKey }

// Cycle these while Atlas is bundling — 6 grounded messages + a few lighter
// ones so the wait feels less inert. Shuffled per loading session.
const HERO_LOADING_MESSAGES = [
  "Reading the contract portfolio…",
  "Scanning expiry windows and renewal risk…",
  "Cross-checking acceptance against contracted floors…",
  "Flagging records with missing required fields…",
  "Looking for shared drivers across contracts…",
  "Drafting outcome-first action cards…",
  "Polling the contracts for what hurts most…",
  "Asking each contract how its quarter is going…",
];

function shuffleCopy(arr) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function contractsKeyOf(contracts) {
  // Cheap, stable fingerprint — count + first/last contractId + total volume —
  // enough to detect upload / delete / edit operations that should invalidate
  // the cache without rehashing every render.
  if (!contracts?.length) return "0";
  const ids = contracts.map((c) => c.contractId).sort();
  const totalVol = contracts.reduce((s, c) => s + (c.totalCommittedVolume || 0), 0);
  return `${ids.length}|${ids[0]}|${ids[ids.length - 1]}|${totalVol}`;
}

// Streaming/pending narratives that were in-flight when the user navigated
// away got aborted in useEffect cleanup. Freeze them to "done" on rehydrate
// so the user sees whatever partial text accumulated (no orphan cursor or
// forever-loading placeholder). They can hover again or hit Regenerate.
function freezeHeroNarratives(narratives) {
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

function classifyHeroError(err) {
  const status = err?.status;
  const msg = String(err?.message || err || "");
  if (status === 529 || /overloaded/i.test(msg)) {
    return { friendly: "Atlas is busy — the Anthropic API is overloaded.", retryable: true };
  }
  if (status === 429 || /rate[\s_-]?limit/i.test(msg)) {
    return { friendly: "Hit the rate limit on the Anthropic API.", retryable: true };
  }
  if (status === 408 || /timeout/i.test(msg)) {
    return { friendly: "Atlas took too long to respond.", retryable: true };
  }
  if (status === 401 || status === 403) {
    return { friendly: "Atlas couldn't authenticate.", retryable: false };
  }
  if (status === 0 || /network|fetch failed|failed to fetch/i.test(msg)) {
    return { friendly: "Couldn't reach Atlas — check your network.", retryable: false };
  }
  if (status >= 500) {
    return { friendly: "Atlas hit a server error.", retryable: true };
  }
  return { friendly: "Atlas couldn't generate cards right now.", retryable: false };
}

function relativeTimeShort(date) {
  if (!date) return "—";
  const ms = Date.now() - date.getTime();
  if (ms < 30 * 1000) return "just now";
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  return `${hr}h ago`;
}

function CommitmentActionsHero({ contracts, rollup, primaryAction, onJumpToContracts, implicitCommitments = [], onJumpToReview }) {
  // Include the candidate-set fingerprint so approving/rejecting Needs Review
  // items invalidates the hero cache even when no contract was created.
  const implicitKey = implicitCommitments.map((c) => c.id).sort().join(",");
  const contractsKey = contractsKeyOf(contracts) + "|" + implicitKey;
  const cached = (_heroPersistedState
    && _heroPersistedState.version === HERO_NARRATIVE_VERSION
    && _heroPersistedState.contractsKey === contractsKey)
    ? _heroPersistedState
    : null;

  const [actions, setActions] = useState(() => cached?.actions || []);
  const [loading, setLoading] = useState(() => !cached?.actions?.length);
  const [error, setError] = useState(null);
  const [retryStatus, setRetryStatus] = useState(null);
  const [usedMock, setUsedMock] = useState(() => cached?.usedMock || false);
  const [generatedAt, setGeneratedAt] = useState(() => cached?.generatedAt || null);
  const [hoveredId, setHoveredId] = useState(null);
  // { [actionId]: { text, status: "pending"|"streaming"|"done"|"error" } }
  const [narratives, setNarratives] = useState(() => freezeHeroNarratives(cached?.narratives));
  const [loadingMessage, setLoadingMessage] = useState(HERO_LOADING_MESSAGES[0]);
  // Force re-render of the "just now" timestamp every 30s.
  const [nowTick, setNowTick] = useState(0);

  const abortRef = useRef(null);
  const reqIdRef = useRef(0);
  const narrativeAbortsRef = useRef(new Map());
  const hoverTimeoutRef = useRef(null);
  // Rotates each time the operator hits Regenerate so Atlas leads with a
  // different signal (and the mock-fallback rotates the Needs Review title).
  const focusSeedRef = useRef(0);

  // Tick so the timestamp stays fresh.
  useEffect(() => {
    if (!generatedAt) return;
    const i = setInterval(() => setNowTick((n) => n + 1), 30000);
    return () => clearInterval(i);
  }, [generatedAt]);

  // Cycle loading messages every 2s while Atlas is working. Reshuffles each
  // time loading starts so the funny lines don't always land at the same spot.
  useEffect(() => {
    if (!loading) return;
    const cycle = shuffleCopy(HERO_LOADING_MESSAGES);
    let i = 0;
    setLoadingMessage(cycle[0]);
    const interval = setInterval(() => {
      i = (i + 1) % cycle.length;
      setLoadingMessage(cycle[i]);
    }, HERO_LOADING_MESSAGE_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [loading]);

  // Mirror state into the session cache so tab-switch + return restores it.
  useEffect(() => {
    _heroPersistedState = { version: HERO_NARRATIVE_VERSION, actions, narratives, generatedAt, usedMock, contractsKey };
  }, [actions, narratives, generatedAt, usedMock, contractsKey]);

  const cancelAllNarrativeStreams = () => {
    narrativeAbortsRef.current.forEach((c) => c.abort());
    narrativeAbortsRef.current.clear();
  };

  const runGenerate = () => {
    const reqId = ++reqIdRef.current;
    if (abortRef.current) abortRef.current.abort();
    cancelAllNarrativeStreams();
    setNarratives({});
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    setRetryStatus(null);

    const focusSeed = focusSeedRef.current++;

    const fallbackToMock = () => {
      if (reqId !== reqIdRef.current) return;
      const mocks = mockCommitmentActions({ rollup, implicitCommitments, focusSeed });
      setActions(mocks);
      setUsedMock(true);
      setGeneratedAt(new Date());
      setLoading(false);
    };

    (async () => {
      for (let attempt = 0; attempt <= HERO_RETRY_BACKOFF_MS.length; attempt++) {
        try {
          const { actions: result } = await generateCommitmentActions({
            contracts,
            implicitCommitments,
            focusSeed,
            signal: controller.signal,
          });
          if (reqId !== reqIdRef.current) return;
          setRetryStatus(null);
          // If Atlas returned nothing actionable, fall back to the static cards
          // so the hero is never empty.
          if (!result.length) {
            fallbackToMock();
            return;
          }
          setActions(result);
          setUsedMock(false);
          setGeneratedAt(new Date());
          setLoading(false);
          return;
        } catch (err) {
          if (controller.signal.aborted || reqId !== reqIdRef.current) return;
          if (err?.code === "MISSING_KEY") {
            fallbackToMock();
            return;
          }
          const info = classifyHeroError(err);
          const isLast = attempt >= HERO_RETRY_BACKOFF_MS.length;
          if (!info.retryable || isLast) {
            setError(info.friendly);
            // Final fallback — render the static 4 cards so the hero stays useful.
            fallbackToMock();
            return;
          }
          const waitMs = HERO_RETRY_BACKOFF_MS[attempt];
          setRetryStatus(`${info.friendly} Retrying in ${Math.round(waitMs / 1000)}s…`);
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
    const valid = _heroPersistedState
      && _heroPersistedState.version === HERO_NARRATIVE_VERSION
      && _heroPersistedState.contractsKey === contractsKey
      && _heroPersistedState.actions?.length;
    if (!valid) runGenerate();
    return () => {
      if (abortRef.current) abortRef.current.abort();
      cancelAllNarrativeStreams();
      if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contractsKey]);

  // Lazy narrative: kick off the stream the first time a card is hovered.
  const ensureNarrative = (action) => {
    if (narratives[action.id]) return; // already streaming or cached
    if (usedMock || !action.contractIds?.length) {
      const text = mockActionNarrative({ action, contracts });
      setNarratives((prev) => ({ ...prev, [action.id]: { text, status: "done" } }));
      return;
    }
    const controller = new AbortController();
    narrativeAbortsRef.current.set(action.id, controller);
    setNarratives((prev) => ({ ...prev, [action.id]: { text: "", status: "streaming" } }));
    streamActionNarrative({
      action,
      contracts,
      signal: controller.signal,
      onChunk: (delta) => {
        setNarratives((prev) => {
          const cur = prev[action.id] || { text: "", status: "streaming" };
          return { ...prev, [action.id]: { text: cur.text + delta, status: "streaming" } };
        });
      },
    })
      .then(({ text }) => {
        if (controller.signal.aborted) return;
        setNarratives((prev) => ({ ...prev, [action.id]: { text, status: "done" } }));
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        const fallback = mockActionNarrative({ action, contracts });
        setNarratives((prev) => ({ ...prev, [action.id]: { text: fallback, status: "error" } }));
        // eslint-disable-next-line no-console
        console.warn("Atlas narrative failed for action", action.id, err);
      });
  };

  const onCardEnter = (action) => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    if (hoveredId) {
      // Already showing another card — switch instantly.
      setHoveredId(action.id);
      ensureNarrative(action);
      return;
    }
    hoverTimeoutRef.current = setTimeout(() => {
      setHoveredId(action.id);
      ensureNarrative(action);
    }, HOVER_OPEN_DELAY_MS);
  };

  const onCardLeave = () => {
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    hoverTimeoutRef.current = setTimeout(() => setHoveredId(null), HOVER_CLOSE_DELAY_MS);
  };

  const onCardClick = (action) => {
    if (action.target === "needs-review") {
      const focusCustomer = action.customerIds?.length === 1 ? action.customerIds[0] : null;
      if (onJumpToReview) onJumpToReview(focusCustomer);
      return;
    }
    if (action.contractIds?.length) {
      onJumpToContracts(null, { contractIds: action.contractIds });
    } else if (action.healthFilter) {
      onJumpToContracts(action.healthFilter);
    }
  };

  // Card count semantics by source:
  //   • Needs Review cards: prefer the deterministic laneCount; fall back to
  //     customer count if missing (e.g. early-render before coerce).
  //   • Dynamic contract cards (from LLM) carry `contractIds`.
  //   • Static fallback cards carry `count` + `healthFilter` directly.
  const cardCount = (a) => {
    if (a.target === "needs-review") return a.laneCount ?? (a.customerIds?.length || 0);
    if (a.contractIds) return a.contractIds.length;
    return a.count || 0;
  };

  // Stamp re-reads `generatedAt` via the tick state above.
  const stamp = generatedAt ? relativeTimeShort(generatedAt) : null;
  void nowTick;

  return (
    <div className="cc-hero-actions cmt-cc-hero">
      <div className="cc-hero-actions-head">
        <div>
          <div className="cc-hero-kicker"><Icon.sparkle/> Tasks</div>
          <div className="cc-hero-headline">Top tasks to act on now</div>
          <div className="cc-hero-actions-meta">
            {loading ? (
              <><Spinner/> <span className="cc-hero-meta-loading">{loadingMessage}</span></>
            ) : usedMock ? (
              <span>Standard actions · <button type="button" className="cc-hero-meta-btn" onClick={runGenerate} disabled={loading}>Regenerate</button></span>
            ) : (
              <>
                <Icon.sparkle/>
                <span>Atlas · {stamp}</span>
                <button type="button" className="cc-hero-meta-btn" onClick={runGenerate} disabled={loading}>
                  <span aria-hidden="true">↻</span> <span>Regenerate</span>
                </button>
              </>
            )}
            {retryStatus && <span className="cc-hero-meta-warn">{retryStatus}</span>}
            {error && !retryStatus && <span className="cc-hero-meta-warn">{error}</span>}
          </div>
        </div>
        {primaryAction.count > 0 && (
          <button className="cc-hero-primary-btn" onClick={() => onJumpToContracts(primaryAction.healthFilter)}>
            <Icon.target/>
            <span>{primaryAction.title}</span>
            <span className="cc-hero-primary-count">{primaryAction.count}</span>
          </button>
        )}
      </div>
      <div className="cc-hero-actions-grid">
        {loading && !actions.length
          ? [0, 1, 2, 3].map((i) => (
              <div key={i} className="cc-hero-action-tile cc-hero-action-skel" aria-hidden="true">
                <div className="cc-hero-action-top">
                  <div className="cc-hero-action-icon tone-neutral"/>
                  <span className="cc-hero-action-count zero">·</span>
                </div>
                <div className="cc-hero-skel-line w70"/>
                <div className="cc-hero-skel-line w90"/>
                <div className="cc-hero-skel-line w50"/>
              </div>
            ))
          : actions.map((a) => {
              const IconC = Icon[a.icon] || Icon.target;
              const count = cardCount(a);
              const disabled = count === 0;
              const narrative = narratives[a.id];
              const showPop = hoveredId === a.id && !disabled;
              return (
                <button
                  key={a.id}
                  className={"cc-hero-action-tile tone-" + a.tone + (disabled ? " disabled" : "")}
                  onClick={disabled ? undefined : () => onCardClick(a)}
                  onMouseEnter={() => !disabled && onCardEnter(a)}
                  onMouseLeave={() => onCardLeave()}
                  onFocus={() => !disabled && onCardEnter(a)}
                  onBlur={() => onCardLeave()}
                  disabled={disabled}
                >
                  <div className="cc-hero-action-top">
                    <div className={"cc-hero-action-icon tone-" + a.tone}><IconC/></div>
                    <span className={"cc-hero-action-count" + (disabled ? " zero" : "")}>{count}</span>
                  </div>
                  <div className="cc-hero-action-title">{a.title}</div>
                  <div className="cc-hero-action-sub">{a.sub}</div>
                  <div className="cc-hero-action-cta">
                    <span>{a.cta}</span>
                    <Icon.chevronR/>
                  </div>
                  {showPop && (
                    <div className="cc-hero-action-narrative" role="tooltip">
                      <div className="cc-hero-action-narrative-head">
                        <Icon.sparkle/>
                        <span>Why this matters</span>
                      </div>
                      <div className="cc-hero-action-narrative-body">
                        {!narrative || narrative.status === "pending" || (narrative.status === "streaming" && !narrative.text)
                          ? <span className="cc-hero-action-narrative-dim">Atlas is thinking…</span>
                          : renderInlineBold(narrative.text)}
                        {narrative?.status === "streaming" && narrative.text && <span className="cc-hero-action-narrative-cursor">▍</span>}
                      </div>
                    </div>
                  )}
                </button>
              );
            })}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// CommitmentCommandCenterView — the "1000-foot view" of contract
// commitments. Five sections, modeled on the existing Command Center
// theme (hero broad-actions, panels for health roll-ups + activity feed).
// ─────────────────────────────────────────────────────────────────────
export function CommitmentCommandCenterView({ contracts, auditLog, customers, onJumpToContracts, onJumpToContractsForCustomer, onSelectContract, implicitCommitments = [], onJumpToReview }) {
  // Roll up the data this view needs once per render.
  const rollup = useMemo(() => {
    const now = new Date();
    const DAY = 24 * 60 * 60 * 1000;
    let atRisk = 0, expiringSoon = 0, underperforming = 0, expired = 0, healthy = 0;
    let staleCount = 0, incompleteCount = 0;
    const byCustomer = new Map();
    // Three lifecycle buckets — what's new vs what's about to drop off vs
    // what's coming up for renewal next quarter.
    const expBuckets = { coming: [], expiring30: [], expiring90: [] };
    const attention = [];

    contracts.forEach(c => {
      const h = deriveHealth(c, now);
      if (h.state === "at_risk") atRisk++;
      else if (h.state === "expiring_soon") expiringSoon++;
      else if (h.state === "underperforming") underperforming++;
      else if (h.state === "expired") expired++;
      else healthy++;

      // Stale records (>180d since last review)
      if (c.lastReviewedAt) {
        const reviewed = new Date(c.lastReviewedAt);
        if (!isNaN(reviewed.getTime())) {
          const days = (now.getTime() - reviewed.getTime()) / DAY;
          if (days > 180) staleCount++;
        }
      }
      // Incomplete records (missing required fields)
      const valid = validateContract(c);
      if (!valid.ok) incompleteCount++;

      // Per-customer roll-up
      if (!byCustomer.has(c.customerId)) {
        byCustomer.set(c.customerId, {
          customerId: c.customerId,
          total: 0,
          byState: { healthy: 0, expiring_soon: 0, at_risk: 0, underperforming: 0, expired: 0 },
          volume: 0,
          delivered: 0,
          target: 0,
        });
      }
      const cust = byCustomer.get(c.customerId);
      cust.total++;
      cust.byState[h.state] = (cust.byState[h.state] || 0) + 1;
      cust.volume += (c.totalCommittedVolume || 0);
      cust.delivered += (c.progress?.delivered || 0);
      cust.target += (c.progress?.target || 0);

      // Lifecycle buckets. "Coming" = contracts whose effective start date
      // is in the next 30 days (new business entering the pipeline). The two
      // expiring buckets cover near-term and medium-term renewals.
      const start = c.startDate ? parseShortDateLocal(c.startDate) : null;
      if (start) {
        const daysToStart = Math.round((start.getTime() - now.getTime()) / DAY);
        if (daysToStart > 0 && daysToStart <= 30) expBuckets.coming.push({ contract: c, days: daysToStart });
      }
      const end = c.endDate ? parseShortDateLocal(c.endDate) : null;
      if (end) {
        const daysToEnd = Math.round((end.getTime() - now.getTime()) / DAY);
        if (daysToEnd >= 0 && daysToEnd <= 30) expBuckets.expiring30.push({ contract: c, days: daysToEnd });
        else if (daysToEnd > 30 && daysToEnd <= 90) expBuckets.expiring90.push({ contract: c, days: daysToEnd });
      }

      // Attention list — contracts that need a human touch
      if (h.state !== "healthy" && h.state !== "expired") {
        attention.push({ contract: c, health: h });
      }
    });

    // Sort attention list — worst first
    attention.sort((a, b) => (HEALTH_ORDER[a.health.state] ?? 99) - (HEALTH_ORDER[b.health.state] ?? 99));

    const customerRollup = [...byCustomer.values()].sort((a, b) => b.total - a.total);

    return {
      counts: { atRisk, expiringSoon, underperforming, expired, healthy, staleCount, incompleteCount },
      customerRollup,
      expBuckets,
      attention: attention.slice(0, 8),
    };
  }, [contracts]);

  const customerName = (id) => customers?.find(c => c.id === id)?.name || id;

  const primaryAction = {
    title: "Review at-risk contracts",
    count: rollup.counts.atRisk,
    healthFilter: "at_risk",
  };

  const recentAudit = (auditLog || []).slice(0, 8);

  return (
    <div className="cmt-cc">
      {/* ── Ask about commitments ── */}
      <div className="cmt-cc-ask">
        <NetworkChat
          title="Ask about commitments"
          subtitle="Contracts, customers, lanes, health · changes need review"
          placeholder="Ask anything about commitments — contracts, customers, lanes, health…"
          hints={[
            "Which contracts need attention this week?",
            "Show me KIMKTN contracts that are expired or expiring.",
            "Which customers have the most at-risk contracts?",
            "What contracts are missing required fields?",
          ]}
        />
      </div>

      {/* ── HERO: Take action on commitments ── */}
      <CommitmentActionsHero
        contracts={contracts}
        rollup={rollup}
        primaryAction={primaryAction}
        onJumpToContracts={onJumpToContracts}
        implicitCommitments={implicitCommitments}
        onJumpToReview={onJumpToReview}
      />


      {/* ── Main grid: Customer roll-up + Recent activity ── */}
      <div className="cmt-cc-grid">

        {/* Customer health roll-up */}
        <div className="cc-panel cmt-cc-panel">
          <div className="cc-panel-head">
            <Icon.users style={{color:"var(--primary)"}}/>
            <span className="cc-panel-title">Customer health</span>
            <span className="cc-panel-sub">{rollup.customerRollup.length} customers · {contracts.length} contracts</span>
          </div>
          <div className="cc-panel-body cmt-cc-customer-body">
            {rollup.customerRollup.map(c => {
              const pct = c.target > 0 ? Math.round((c.delivered / c.target) * 100) : 0;
              const segs = ["healthy", "expiring_soon", "underperforming", "at_risk", "expired"];
              return (
                <button
                  key={c.customerId}
                  className="cmt-cc-customer-row"
                  onClick={() => onJumpToContractsForCustomer(c.customerId)}
                >
                  <div className="cmt-cc-customer-left">
                    <div className="cmt-cc-customer-id">{c.customerId}</div>
                    <div className="cmt-cc-customer-name">{customerName(c.customerId)}</div>
                  </div>
                  <div className="cmt-cc-customer-mid">
                    <div className="cmt-cc-stack-bar" role="img" aria-label="Health breakdown">
                      {segs.map(s => {
                        const n = c.byState[s] || 0;
                        if (n === 0) return null;
                        const w = (n / c.total) * 100;
                        return (
                          <span
                            key={s}
                            className="cmt-cc-stack-seg"
                            style={{ width: w + "%", background: HEALTH_LABELS[s]?.color || "#888" }}
                            title={`${HEALTH_LABELS[s]?.label}: ${n}`}
                          />
                        );
                      })}
                    </div>
                    <div className="cmt-cc-stack-legend">
                      {segs.map(s => {
                        const n = c.byState[s] || 0;
                        if (n === 0) return null;
                        return (
                          <span key={s} className="cmt-cc-legend-item">
                            <span className="cmt-cc-legend-dot" style={{ background: HEALTH_LABELS[s]?.color }}/>
                            <span>{n}</span>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                  <div className="cmt-cc-customer-right">
                    <div className="cmt-cc-stat">
                      <div className="cmt-cc-stat-val">{c.total}</div>
                      <div className="cmt-cc-stat-lbl">contracts</div>
                    </div>
                    <div className="cmt-cc-stat">
                      <div className="cmt-cc-stat-val">{c.volume}</div>
                      <div className="cmt-cc-stat-lbl">cmt. vol.</div>
                    </div>
                    <div className="cmt-cc-stat">
                      <div className="cmt-cc-stat-val">{pct}%</div>
                      <div className="cmt-cc-stat-lbl">delivered</div>
                    </div>
                  </div>
                  <Icon.chevronR style={{ color: "var(--text-mute)", flexShrink: 0 }}/>
                </button>
              );
            })}
          </div>
        </div>

        {/* Recent activity feed */}
        <div className="cc-panel cmt-cc-panel">
          <div className="cc-panel-head">
            <Icon.ledger style={{color:"var(--primary)"}}/>
            <span className="cc-panel-title">Recent activity</span>
            <span className="cc-panel-sub">{auditLog.length} change{auditLog.length === 1 ? "" : "s"} total</span>
          </div>
          <div className="cc-panel-body cmt-cc-activity-body">
            {recentAudit.length === 0 && (
              <div className="cc-feed-empty">
                <div className="cc-feed-empty-icon"><Icon.ledger/></div>
                <div>No changes yet. Edit a contract to see activity here.</div>
              </div>
            )}
            <div className="cc-feed-list">
              {recentAudit.map(e => (
                <div key={e.id} className="cc-feed-item">
                  <div className={"cc-feed-dot " + auditDotTone(e)}><Icon.doc/></div>
                  <div className="cc-feed-body">
                    <div className="cc-feed-meta">
                      <span className="cc-feed-source system">{e.user}</span>
                      <span className="cc-feed-time">{formatAuditWhen(e.at)}</span>
                    </div>
                    <div className="cc-feed-title">
                      {e.contractId} · {formatFieldLabel(e.field)}
                    </div>
                    <div className="cc-feed-detail">
                      {e.reason || "Manual edit"}
                      {e.before != null && e.after != null && (
                        <> · <span style={{ textDecoration: "line-through" }}>{formatAuditValue(e.before)}</span> → {formatAuditValue(e.after)}</>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* ── Contract lifecycle timeline ── */}
      <div className="cc-panel cmt-cc-panel cmt-cc-expiring">
        <div className="cc-panel-head">
          <Icon.clock style={{color:"var(--primary)"}}/>
          <span className="cc-panel-title">Contract lifecycle</span>
          <span className="cc-panel-sub">New starts + renewals · next 90 days</span>
        </div>
        <div className="cc-panel-body cmt-cc-expiring-body">
          {[
            { key: "coming", label: "Coming · next 30 days", subLabel: "starts", dateField: "startDate", items: rollup.expBuckets.coming, tone: "primary" },
            { key: "expiring30", label: "Expiring · 0–30 days", subLabel: "ends", dateField: "endDate", items: rollup.expBuckets.expiring30, tone: "danger" },
            { key: "expiring90", label: "Expiring · 30–90 days", subLabel: "ends", dateField: "endDate", items: rollup.expBuckets.expiring90, tone: "warning" },
          ].map(bucket => (
            <div key={bucket.key} className={"cmt-cc-bucket tone-" + bucket.tone}>
              <div className="cmt-cc-bucket-head">
                <span className="cmt-cc-bucket-label">{bucket.label}</span>
                <span className="cmt-cc-bucket-count">{bucket.items.length}</span>
              </div>
              <div className="cmt-cc-bucket-body">
                {bucket.items.length === 0 && <div className="cmt-cc-bucket-empty">No contracts</div>}
                {bucket.items.map(({ contract, days }) => {
                  const volume = formatContractVolume(contract);
                  return (
                    <button
                      key={contract.contractId}
                      className="cmt-cc-bucket-item"
                      onClick={() => onSelectContract(contract)}
                    >
                      <div>
                        <div className="cmt-cc-bucket-id">{contract.contractId}</div>
                        <div className="cmt-cc-bucket-sub">
                          {contract.customerId} · {bucket.subLabel} {contract[bucket.dateField]}
                          {volume && <> · <span className="cmt-cc-bucket-vol">{volume}</span></>}
                        </div>
                      </div>
                      <span className="cmt-cc-bucket-days">{days}d</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// Format a contract's committed volume as "N loads/week" (or month / year /
// 2 weeks). Returns null if no usable volume is set.
function formatContractVolume(contract) {
  const vol = Number(contract.totalCommittedVolume);
  if (!Number.isFinite(vol) || vol <= 0) return null;
  const freq = String(contract.volFrequency || "").toUpperCase();
  let unit = "wk";
  if (freq.includes("BIWEEK") || freq.includes("BI-WEEK") || freq.includes("EVERY-2")) unit = "2 wks";
  else if (freq.includes("MONTH")) unit = "mo";
  else if (freq.includes("ANNUAL") || freq.includes("YEAR")) unit = "yr";
  else if (freq.includes("DAY"))   unit = "day";
  // Default for BY-WEEK, WEEKLY, blank, or anything else: per week.
  const label = vol === 1 ? "load" : "loads";
  return `${vol} ${label}/${unit}`;
}

function parseShortDateLocal(s) {
  if (!s) return null;
  const m = String(s).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!m) return null;
  let [, mm, dd, yy] = m;
  let year = parseInt(yy, 10);
  if (yy.length === 2) year = year < 70 ? 2000 + year : 1900 + year;
  return new Date(year, parseInt(mm, 10) - 1, parseInt(dd, 10));
}

function auditDotTone(e) {
  if (e.field === "_created") return "done";
  if (e.reason === "Field completed") return "running";
  if (e.field === "lanes") return "info";
  return "info";
}

// ─────────────────────────────────────────────────────────────────────
// EditableField — click-to-edit value used for header stats and lane cells
// ─────────────────────────────────────────────────────────────────────
function EditableField({ value, fieldType = "text", options, onSave, formatter, required = false, ariaLabel }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const inputRef = useRef(null);
  // Mirror `draft` in a ref so commit() reads the latest value even when
  // change + blur fire back-to-back (typical for <select>): React batches
  // both state updates with the old closure, so commit() without a ref
  // would see the pre-change draft.
  const draftRef = useRef(draft);
  useEffect(() => { draftRef.current = draft; }, [draft]);

  useEffect(() => { if (!editing) { setDraft(value); draftRef.current = value; } }, [value, editing]);
  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      if (inputRef.current.select) inputRef.current.select();
    }
  }, [editing]);

  const commit = () => {
    setEditing(false);
    const latest = draftRef.current;
    if (!Object.is(latest, value)) onSave(latest);
  };
  const cancel = () => {
    setDraftAndRef(value);
    setEditing(false);
  };
  function setDraftAndRef(v) { draftRef.current = v; setDraft(v); }
  const onKey = (e) => {
    if (e.key === "Enter" && fieldType !== "textarea") { e.preventDefault(); commit(); }
    if (e.key === "Escape") { e.preventDefault(); cancel(); }
  };

  if (editing) {
    if (fieldType === "boolean") {
      return (
        <select
          ref={inputRef}
          className="cmt-edit-input"
          value={draft === true ? "yes" : draft === false ? "no" : ""}
          onChange={(e) => setDraftAndRef(e.target.value === "yes" ? true : e.target.value === "no" ? false : null)}
          onBlur={commit}
          onKeyDown={onKey}
          aria-label={ariaLabel}
        >
          <option value="">—</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
      );
    }
    if (fieldType === "enum") {
      return (
        <select
          ref={inputRef}
          className="cmt-edit-input"
          value={draft == null ? "" : draft}
          onChange={(e) => setDraftAndRef(e.target.value === "" ? null : e.target.value)}
          onBlur={commit}
          onKeyDown={onKey}
          aria-label={ariaLabel}
        >
          <option value="">—</option>
          {(options || []).map(o => <option key={o} value={o}>{o}</option>)}
        </select>
      );
    }
    if (fieldType === "number" || fieldType === "integer") {
      return (
        <input
          ref={inputRef}
          type="number"
          className="cmt-edit-input"
          value={draft == null ? "" : draft}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "") setDraftAndRef(null);
            else setDraftAndRef(fieldType === "integer" ? parseInt(v, 10) : Number(v));
          }}
          onBlur={commit}
          onKeyDown={onKey}
          aria-label={ariaLabel}
        />
      );
    }
    return (
      <input
        ref={inputRef}
        type="text"
        className="cmt-edit-input"
        value={draft == null ? "" : draft}
        onChange={(e) => setDraftAndRef(e.target.value === "" ? null : e.target.value)}
        onBlur={commit}
        onKeyDown={onKey}
        aria-label={ariaLabel}
      />
    );
  }

  const isBlank = value == null || value === "";
  let display;
  if (formatter) display = formatter(value);
  else if (isBlank) display = "—";
  else if (fieldType === "boolean") display = value ? "Yes" : "No";
  else display = String(value);

  return (
    <span
      className={"cmt-editable" + (isBlank && required ? " cmt-editable-missing" : "")}
      onClick={() => setEditing(true)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setEditing(true); } }}
      aria-label={(ariaLabel || "Edit field") + (isBlank ? " (empty)" : "")}
      title="Click to edit"
    >
      <span className="cmt-editable-value">{display}</span>
      {isBlank && required && <span className="cmt-required-badge">Required</span>}
      <span className="cmt-edit-affordance" aria-hidden="true"><Icon.wrench/></span>
    </span>
  );
}

// ─────────────────────────────────────────────────────────────────────
// AuditPanel — collapsible change history for a single contract
// ─────────────────────────────────────────────────────────────────────
function AuditPanel({ entries }) {
  const [open, setOpen] = useState(false);
  const count = entries.length;
  return (
    <div className={"cmt-audit-panel" + (open ? " open" : "")}>
      <button className="cmt-audit-head" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <Icon.chevronR style={{ transform: open ? "rotate(90deg)" : "rotate(0deg)", transition: "transform 0.15s" }}/>
        <span className="cmt-audit-title">Change history</span>
        <span className="cmt-audit-count">{count}</span>
      </button>
      {open && (
        <div className="cmt-audit-body">
          {count === 0 && <div className="cmt-audit-empty">No changes recorded for this contract yet.</div>}
          {entries.map(e => (
            <div key={e.id} className="cmt-audit-entry">
              <div className="cmt-audit-when">{formatAuditWhen(e.at)}</div>
              <div className="cmt-audit-main">
                <div className="cmt-audit-line1">
                  <span className="cmt-audit-user">{e.user}</span>
                  <span className="cmt-audit-sep">·</span>
                  <span className="cmt-audit-field">{formatFieldLabel(e.field)}</span>
                </div>
                <div className="cmt-audit-line2">
                  <span className="cmt-audit-before">{formatAuditValue(e.before)}</span>
                  <span className="cmt-audit-arrow" aria-hidden="true">→</span>
                  <span className="cmt-audit-after">{formatAuditValue(e.after)}</span>
                </div>
                {e.reason && <div className="cmt-audit-reason">{e.reason}</div>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function formatAuditWhen(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const yy = String(d.getFullYear()).slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}/${dd}/${yy} ${hh}:${mi}`;
}

function formatAuditValue(v) {
  if (v == null || v === "") return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

// ─────────────────────────────────────────────────────────────────────
// Progress chip — donut + "delivered / target" text, color-coded by pace
// ─────────────────────────────────────────────────────────────────────
function ProgressDonut({ delivered, target, size = 16 }) {
  // Edge case — 0 / 0 means nothing committed yet → empty donut.
  const pct = target > 0 ? delivered / target : 0;
  const r = (size - 2) / 2;
  const c = 2 * Math.PI * r;
  const tone =
    target === 0 ? "muted" :
    pct >= 1 ? "ok" :
    pct >= 0.5 ? "primary" :
    pct >= 0.2 ? "warn" : "danger";
  return (
    <svg className={"cmt-donut tone-" + tone} width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle cx={size/2} cy={size/2} r={r} fill="none" strokeWidth="2"/>
      {target > 0 && (
        <circle
          cx={size/2} cy={size/2} r={r}
          fill="none"
          strokeWidth="2"
          strokeDasharray={`${c * Math.min(1, pct)} ${c}`}
          transform={`rotate(-90 ${size/2} ${size/2})`}
        />
      )}
    </svg>
  );
}

function ProgressCell({ delivered, target, format = "fraction" }) {
  if (format === "percent") {
    if (target === 0) {
      return (
        <span className="cmt-progress-pill muted">
          <Icon.dash/>
          <span>—</span>
        </span>
      );
    }
    const pct = Math.round((delivered / target) * 100);
    const over = pct > 100;
    return (
      <span className={"cmt-progress-pill " + (over ? "over" : pct >= 100 ? "ok" : pct >= 50 ? "primary" : pct >= 20 ? "warn" : "danger")}>
        {over && <Icon.warn/>}
        {!over && pct >= 100 && <Icon.check/>}
        <span>{pct}% ({delivered} / {target})</span>
      </span>
    );
  }
  return (
    <span className="cmt-progress-cell">
      <ProgressDonut delivered={delivered} target={target}/>
      <a className="cmt-progress-text" href="#" onClick={e => e.preventDefault()}>{delivered}/{target}</a>
    </span>
  );
}

// ─────────────────────────────────────────────────────────────────────
// List view — flat table of contracts with progress chips
// ─────────────────────────────────────────────────────────────────────
function CommitmentListView({ contracts, onSelectContract, sort, setSort, search, healthFilter, setHealthFilter, filterOpen, selectedContractIds, onClearSelectedContractIds }) {
  // Compute health once per render — used for the column, sorting, and filter chips.
  const withHealth = useMemo(() => {
    return contracts.map(c => ({ contract: c, health: deriveHealth(c) }));
  }, [contracts]);

  // Counts per state, for the filter chips.
  const healthCounts = useMemo(() => {
    const counts = { all: withHealth.length, healthy: 0, expiring_soon: 0, at_risk: 0, underperforming: 0, expired: 0 };
    withHealth.forEach(({ health }) => { counts[health.state] = (counts[health.state] || 0) + 1; });
    return counts;
  }, [withHealth]);

  const sorted = useMemo(() => {
    const s = [...withHealth];
    s.sort((a, b) => {
      const ac = a.contract, bc = b.contract;
      let av, bv;
      if      (sort.key === "customerId")           { av = ac.customerId; bv = bc.customerId; }
      else if (sort.key === "contractId")           { av = ac.contractId; bv = bc.contractId; }
      else if (sort.key === "startDate")            { av = ac.startDate; bv = bc.startDate; }
      else if (sort.key === "totalLanes")           { av = ac.totalLanes; bv = bc.totalLanes; }
      else if (sort.key === "totalCommittedVolume") { av = ac.totalCommittedVolume; bv = bc.totalCommittedVolume; }
      else if (sort.key === "health")               { av = HEALTH_ORDER[a.health.state] ?? 99; bv = HEALTH_ORDER[b.health.state] ?? 99; }
      else                                          { av = ac.contractId; bv = bc.contractId; }
      const cmp = (av < bv ? -1 : av > bv ? 1 : 0);
      return sort.dir === "asc" ? cmp : -cmp;
    });
    return s;
  }, [withHealth, sort]);

  const filtered = useMemo(() => {
    let rows = sorted;
    if (selectedContractIds?.length) {
      const allow = new Set(selectedContractIds);
      rows = rows.filter(r => allow.has(r.contract.contractId));
    }
    if (healthFilter && healthFilter !== "all") {
      rows = rows.filter(r => r.health.state === healthFilter);
    }
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      rows = rows.filter(r =>
        r.contract.customerId.toLowerCase().includes(q) ||
        r.contract.contractId.toLowerCase().includes(q)
      );
    }
    return rows;
  }, [sorted, search, healthFilter, selectedContractIds]);

  const toggleSort = (key) => {
    setSort(s => s.key === key
      ? { key, dir: s.dir === "asc" ? "desc" : "asc" }
      : { key, dir: "asc" });
  };

  const SortHeader = ({ label, k }) => (
    <th onClick={() => toggleSort(k)} className={"cmt-th-sortable" + (sort.key === k ? " active" : "")}>
      <span>{label}</span>
      {sort.key === k && (
        <span className="cmt-sort-arrow">{sort.dir === "asc" ? "↑" : "↓"}</span>
      )}
    </th>
  );

  const HEALTH_CHIPS = [
    { key: "all",             label: "All" },
    { key: "healthy",         label: HEALTH_LABELS.healthy.label },
    { key: "expiring_soon",   label: HEALTH_LABELS.expiring_soon.label },
    { key: "at_risk",         label: HEALTH_LABELS.at_risk.label },
    { key: "underperforming", label: HEALTH_LABELS.underperforming.label },
    { key: "expired",         label: HEALTH_LABELS.expired.label },
  ];

  return (
    <>
      {selectedContractIds?.length > 0 && (
        <div className="cmt-list-filter-chip-row">
          <div className="cmt-list-filter-chip">
            <Icon.sparkle/>
            <span>Filtered to {selectedContractIds.length} contract{selectedContractIds.length === 1 ? "" : "s"} from Atlas</span>
            <button type="button" className="cmt-list-filter-chip-clear" onClick={onClearSelectedContractIds}>
              Clear
              <Icon.cross/>
            </button>
          </div>
        </div>
      )}
      {filterOpen && (
        <div className="cmt-health-filter">
          {HEALTH_CHIPS.map(chip => {
            const meta = chip.key === "all" ? null : HEALTH_LABELS[chip.key];
            const active = (healthFilter || "all") === chip.key;
            return (
              <button
                key={chip.key}
                className={"cmt-health-chip" + (active ? " active" : "")}
                style={meta ? { "--health-color": meta.color } : undefined}
                onClick={() => setHealthFilter(chip.key)}
              >
                {meta && <span className="cmt-health-dot"/>}
                <span>{chip.label}</span>
                <span className="cmt-health-chip-count">{healthCounts[chip.key] || 0}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="cmt-table-wrap">
        <table className="cmt-table">
          <colgroup>
            <col style={{width:"9%"}}/>
            <col style={{width:"11%"}}/>
            <col style={{width:"7%"}}/>
            <col style={{width:"7%"}}/>
            <col style={{width:"11%"}}/>
            <col style={{width:"6%"}}/>
            <col style={{width:"9%"}}/>
            <col style={{width:"9%"}}/>
            <col style={{width:"7%"}}/>
            <col style={{width:"8%"}}/>
            <col style={{width:"16%"}}/>
          </colgroup>
          <thead>
            <tr className="cmt-tr-section">
              <th colSpan={10} className="cmt-section-cell">Commitment Details</th>
              <th className="cmt-section-cell cmt-section-status">Commitment Status</th>
            </tr>
            <tr>
              <SortHeader label="Customer ID" k="customerId"/>
              <SortHeader label="Contract ID" k="contractId"/>
              <SortHeader label="Start Date" k="startDate"/>
              <th>End Date</th>
              <SortHeader label="Health" k="health"/>
              <SortHeader label="Lanes" k="totalLanes"/>
              <SortHeader label="Total Cmnt. Vol." k="totalCommittedVolume"/>
              <th>Vol. Frequency</th>
              <th>Can Broker</th>
              <th>Can Reschedule</th>
              <th>Cmnt. Progress</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr><td colSpan={11}>
                <div className="cmt-table-empty">
                  <Icon.search/>
                  No commitments match this filter.
                </div>
              </td></tr>
            )}
            {filtered.map(({ contract: c, health }) => (
              <tr key={c.contractId} className="cmt-row" onClick={() => onSelectContract(c)}>
                <td>{c.customerId}</td>
                <td>{c.contractId}</td>
                <td>{c.startDate}</td>
                <td>{c.endDate}</td>
                <td><HealthPill state={health.state} reasons={health.reasons}/></td>
                <td>{c.totalLanes}</td>
                <td>{c.totalCommittedVolume}</td>
                <td>{c.volFrequency}</td>
                <td>{c.canBroker ? "Yes" : "No"}</td>
                <td>{c.canReschedule ? "Yes" : "No"}</td>
                <td>
                  <ContractProgressBar contract={c} variant="compact"/>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Needs Review — detected implicit-commitment candidates. Parent/child:
// parent rows are customers; clicking through opens the per-customer
// detail with one row per detected lane. Approve at the parent bundles
// every lane into a single multi-lane contract; approve at the lane
// level creates a single-lane contract for that lane alone.
// Source: detect-implicit-commitments.js.
// ─────────────────────────────────────────────────────────────────────
function groupCandidatesByCustomer(candidates) {
  const map = new Map();
  for (const c of candidates) {
    let group = map.get(c.customerId);
    if (!group) {
      group = {
        customerId: c.customerId,
        customerName: c.customerName,
        lanes: [],
        totalLoads: 0,
        totalRevenue: 0,
      };
      map.set(c.customerId, group);
    }
    group.lanes.push(c);
    group.totalLoads += c.loadCount;
    group.totalRevenue += c.totalRevenue;
  }
  const groups = Array.from(map.values()).map(g => ({
    ...g,
    avgConfidence: Math.round(g.lanes.reduce((s, l) => s + l.confidence, 0) / g.lanes.length),
  }));
  groups.sort((a, b) => b.totalRevenue - a.totalRevenue);
  return groups;
}

function CommitmentReviewView({ candidates, search, onSelectCustomer, onApproveBundle, onRejectBundle }) {
  const groups = useMemo(() => groupCandidatesByCustomer(candidates), [candidates]);
  const filtered = useMemo(() => {
    const q = (search || "").trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(g =>
      g.customerName.toLowerCase().includes(q) ||
      g.customerId.toLowerCase().includes(q) ||
      g.lanes.some(l => l.origin.toLowerCase().includes(q) || l.destination.toLowerCase().includes(q))
    );
  }, [groups, search]);

  if (candidates.length === 0) {
    return (
      <div className="cmt-review-empty">
        <Icon.sparkle/>
        <div className="cmt-review-empty-title">No patterns detected</div>
        <div className="cmt-review-empty-body">We'll surface here when we see repeating loads from the same customer on the same lane at a consistent rate.</div>
      </div>
    );
  }

  return (
    <div className="cmt-table-wrap">
      <table className="cmt-table cmt-review-table">
        <colgroup>
          <col style={{width:"18%"}}/>
          <col style={{width:"7%"}}/>
          <col style={{width:"10%"}}/>
          <col style={{width:"13%"}}/>
          <col style={{width:"22%"}}/>
          <col style={{width:"9%"}}/>
          <col style={{width:"21%"}}/>
        </colgroup>
        <thead>
          <tr className="cmt-tr-section">
            <th colSpan={7} className="cmt-section-cell">Customers with detected implicit-commitment patterns</th>
          </tr>
          <tr>
            <th>Customer</th>
            <th>Lanes</th>
            <th>Loads (90d)</th>
            <th>Total revenue</th>
            <th>Lane preview</th>
            <th>Confidence</th>
            <th className="cmt-th-actions">Actions</th>
          </tr>
        </thead>
        <tbody>
          {filtered.length === 0 && (
            <tr><td colSpan={7}>
              <div className="cmt-table-empty">
                <Icon.search/>
                No candidates match this search.
              </div>
            </td></tr>
          )}
          {filtered.map(group => (
            <tr
              key={group.customerId}
              className="cmt-row cmt-review-row cmt-review-parent"
              onClick={() => onSelectCustomer(group.customerId)}
            >
              <td>
                <div className="cmt-review-customer">{group.customerName}</div>
                <div className="cmt-review-cust-id">{group.customerId}</div>
              </td>
              <td>
                <span className="cmt-review-lane-count">{group.lanes.length}</span>
              </td>
              <td>{group.totalLoads}</td>
              <td>${group.totalRevenue.toLocaleString()}</td>
              <td>
                <div className="cmt-review-lane-preview">
                  {group.lanes.slice(0, 2).map(l => (
                    <span key={l.id} className="cmt-review-lane-chip">{l.origin}→{l.destination}</span>
                  ))}
                  {group.lanes.length > 2 && <span className="cmt-review-lane-more">+{group.lanes.length - 2}</span>}
                </div>
              </td>
              <td>{group.avgConfidence}%</td>
              <td onClick={(e) => e.stopPropagation()}>
                <div className="cmt-review-actions">
                  <button
                    type="button"
                    className="cmt-review-reject"
                    onClick={() => onRejectBundle(group)}
                    title={group.lanes.length === 1 ? "Reject this pattern" : `Reject all ${group.lanes.length} lanes for ${group.customerName}`}
                  >
                    <Icon.cross/> Reject
                  </button>
                  <button
                    type="button"
                    className="cmt-review-approve"
                    onClick={() => onApproveBundle(group)}
                    title={group.lanes.length === 1 ? "Approve — create a draft contract for this lane" : `Approve as bundle — create one ${group.lanes.length}-lane commitment`}
                  >
                    <Icon.check/> {group.lanes.length === 1 ? "Approve" : `Approve as bundle (${group.lanes.length})`}
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CommitmentReviewDetailView({ group, search, focusCandidateId, onClearFocus, onBack, onApproveLane, onRejectLane, onApproveBundle, onRejectBundle }) {
  const focusRef = useRef(null);
  useEffect(() => {
    if (focusCandidateId && focusRef.current) {
      focusRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [focusCandidateId]);

  const filtered = useMemo(() => {
    const q = (search || "").trim().toLowerCase();
    if (!q) return group.lanes;
    return group.lanes.filter(l =>
      l.origin.toLowerCase().includes(q) || l.destination.toLowerCase().includes(q)
    );
  }, [group.lanes, search]);

  return (
    <>
      <div className="cmt-page-head cmt-detail-head">
        <div className="cmt-page-head-l" style={{flexDirection: "column", alignItems: "flex-start", gap: 6}}>
          <div className="cmt-breadcrumb">
            <a href="#" onClick={(e) => { e.preventDefault(); onBack(); }}>Needs Review</a>
            <Icon.chevronR/>
            <span>{group.customerId}</span>
          </div>
          <div className="cmt-detail-title-row">
            <button className="cmt-back-btn" onClick={onBack} aria-label="Back">
              <Icon.arrowLeft/>
            </button>
            <div className="cmt-page-icon"><Icon.sparkle/></div>
            <div className="cmt-detail-title-block">
              <div className="cmt-page-title-row">
                <div className="cmt-page-title">{group.customerName}</div>
                <span className="cmt-review-detail-pill">{group.lanes.length} lane{group.lanes.length === 1 ? "" : "s"} detected</span>
              </div>
              <div className="cmt-page-sub">
                {group.customerId}
                <span className="cmt-sub-sep">·</span>
                <span>{group.totalLoads} loads in last 90 days</span>
                <span className="cmt-sub-sep">·</span>
                <span>${group.totalRevenue.toLocaleString()} revenue</span>
              </div>
            </div>
          </div>
        </div>
        <div className="cmt-page-head-r">
          {group.lanes.length > 1 && (
            <button
              type="button"
              className="cmt-review-approve cmt-review-approve-lg"
              onClick={() => onApproveBundle(group)}
              title={`Approve all ${group.lanes.length} lanes as one multi-lane commitment`}
            >
              <Icon.check/> Approve as bundle ({group.lanes.length})
            </button>
          )}
          <button
            type="button"
            className="cmt-review-reject cmt-review-reject-lg"
            onClick={() => onRejectBundle(group)}
            title={`Reject all ${group.lanes.length} lane${group.lanes.length === 1 ? "" : "s"}`}
          >
            <Icon.cross/> Reject all
          </button>
        </div>
      </div>

      <div className="cmt-table-wrap">
        <table className="cmt-table cmt-review-table">
          <colgroup>
            <col style={{width:"28%"}}/>
            <col style={{width:"12%"}}/>
            <col style={{width:"12%"}}/>
            <col style={{width:"16%"}}/>
            <col style={{width:"12%"}}/>
            <col style={{width:"20%"}}/>
          </colgroup>
          <thead>
            <tr className="cmt-tr-section">
              <th colSpan={6} className="cmt-section-cell">Detected lanes — approve per-lane or use "Approve as bundle" above</th>
            </tr>
            <tr>
              <th>Lane</th>
              <th>Loads (90d)</th>
              <th>Avg $/mi</th>
              <th>Total revenue</th>
              <th>Confidence</th>
              <th className="cmt-th-actions">Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr><td colSpan={6}>
                <div className="cmt-table-empty">
                  <Icon.search/>
                  No lanes match this search.
                </div>
              </td></tr>
            )}
            {filtered.map(cand => {
              const isFocus = cand.id === focusCandidateId;
              return (
                <tr
                  key={cand.id}
                  ref={isFocus ? focusRef : undefined}
                  className={"cmt-row cmt-review-row" + (isFocus ? " is-focus" : "")}
                >
                  <td>
                    <div className="cmt-review-lane">{cand.origin} → {cand.destination}</div>
                    {(cand.originRegion || cand.destinationRegion) && (
                      <div className="cmt-review-lane-sub">{cand.originRegion || "—"} → {cand.destinationRegion || "—"}</div>
                    )}
                  </td>
                  <td>{cand.loadCount}</td>
                  <td>${cand.avgRatePerMile.toFixed(2)}</td>
                  <td>${cand.totalRevenue.toLocaleString()}</td>
                  <td>{cand.confidence}%</td>
                  <td>
                    <div className="cmt-review-actions">
                      <button
                        type="button"
                        className="cmt-review-reject"
                        onClick={() => { if (isFocus) onClearFocus(); onRejectLane(cand); }}
                        title="Reject this lane only"
                      >
                        <Icon.cross/> Reject
                      </button>
                      <button
                        type="button"
                        className="cmt-review-approve"
                        onClick={() => { if (isFocus) onClearFocus(); onApproveLane(cand); }}
                        title="Approve this lane — create a single-lane draft contract"
                      >
                        <Icon.check/> Approve
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Detail view — single contract, inline-editable header stats + lanes,
// with a Health pill, required-field flags, and a change-history panel.
// ─────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────
// UploadFab — the small upload button in the page header + the detail view's
// floating action button. Reads upload session progress so it can show a
// spinner while parsing is in flight (modal may be minimized) and a count
// badge for parse progress.
// ─────────────────────────────────────────────────────────────────────
function UploadFab({ onClick, progress, isMinimized = false }) {
  const stage = progress?.stage;
  const isInspecting = stage === "inspecting";
  const isParsing = stage === "parsing";
  const isLoading = isInspecting || isParsing;
  const total = progress?.total || 0;
  const done = (progress?.ready || 0) + (progress?.failed || 0);
  // "Done" state — parsing finished but the operator hasn't reopened the modal
  // yet. Shows a checkmark + radiating pulse until they click to review.
  const isDone = isMinimized && stage === "review" && total > 0;
  const tooltip = isParsing
    ? `Parsing… ${done}/${total} files done — click to view`
    : isInspecting
      ? `Inspecting ${total} file${total === 1 ? "" : "s"}… — click to view`
      : isDone
        ? `Parsing complete — click to review ${total} file${total === 1 ? "" : "s"}`
        : "Upload commitment documents";
  return (
    <button
      className={"cmt-upload-fab" + (isLoading ? " is-loading" : "") + (isDone ? " is-done" : "")}
      onClick={onClick}
      title={tooltip}
      aria-label={tooltip}
    >
      {isDone ? <Icon.check/> : <Icon.upload/>}
      {isParsing && total > 0 && (
        <span className="cmt-upload-fab-badge">{done}/{total}</span>
      )}
    </button>
  );
}

function CommitmentDetailView({ contract, auditEntries, onUpdateContract, onUpdateLane, onAddLane, onDeleteLane, onBack, onClose, onUpload, uploadProgress, uploadMinimized, onOpenInsights }) {
  const health = useMemo(() => deriveHealth(contract), [contract]);

  const setField = (field, value) => onUpdateContract({ [field]: value });
  const setLaneField = (idx, field, value) => onUpdateLane(idx, { [field]: value });

  return (
    <>
      <div className="cmt-page-head cmt-detail-head">
        <div className="cmt-page-head-l" style={{flexDirection: "column", alignItems: "flex-start", gap: 6}}>
          <div className="cmt-breadcrumb">
            <a href="#" onClick={(e) => { e.preventDefault(); onBack(); }}>Commitment Manager</a>
            <Icon.chevronR/>
            <span>{contract.contractId}</span>
          </div>
          <div className="cmt-detail-title-row">
            <button className="cmt-back-btn" onClick={onBack} aria-label="Back">
              <Icon.arrowLeft/>
            </button>
            <div className="cmt-page-icon"><Icon.contract/></div>
            <div className="cmt-detail-title-block">
              <div className="cmt-page-title-row">
                <div className="cmt-page-title">{contract.customerId} / {contract.contractId}</div>
                <HealthPill state={health.state} reasons={health.reasons} size="lg"/>
              </div>
              <div className="cmt-page-sub">
                {contract.startDate}-{contract.endDate}
                <span className="cmt-sub-sep">·</span>
                <span>Last reviewed {formatRelativeDays(contract.lastReviewedAt)}</span>
                {contract.source && (
                  <>
                    <span className="cmt-sub-sep">·</span>
                    <span>Source: {contract.source}</span>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
        <div className="cmt-page-head-r">
          <UploadFab onClick={onUpload} progress={uploadProgress} isMinimized={uploadMinimized}/>
          <button className="cmt-icon-btn" onClick={onClose} title="Close" aria-label="Close"><Icon.cross/></button>
        </div>
      </div>

      {health.reasons && health.reasons.length > 0 && health.state !== "healthy" && (
        <div className={"cmt-health-banner cmt-health-banner-" + health.state}>
          <Icon.warn/>
          <div className="cmt-health-banner-text">
            <strong>{HEALTH_LABELS[health.state]?.label || health.state}</strong>
            <span>{health.reasons.join(" · ")}</span>
          </div>
        </div>
      )}

      <div className="cmt-detail-progress">
        <ContractProgressBar contract={contract} variant="full"/>
      </div>

      <div className="cmt-detail-stats cmt-detail-stats-grid">
        <DetailStat label="Start Date" required={isRequired("startDate")}>
          <EditableField
            value={contract.startDate}
            fieldType="text"
            required={isRequired("startDate")}
            onSave={(v) => setField("startDate", v)}
            ariaLabel="Start Date"
          />
        </DetailStat>
        <DetailStat label="End Date" required={isRequired("endDate")}>
          <EditableField
            value={contract.endDate}
            fieldType="text"
            required={isRequired("endDate")}
            onSave={(v) => setField("endDate", v)}
            ariaLabel="End Date"
          />
        </DetailStat>
        <DetailStat label="Contract Type">
          <EditableField
            value={contract.contractType}
            fieldType="enum"
            options={["BID", "AWARD", "CONTRACT"]}
            onSave={(v) => setField("contractType", v)}
            ariaLabel="Contract Type"
          />
        </DetailStat>
        <DetailStat label="Internal Source" required={isRequired("internalSource")}>
          <EditableField
            value={contract.internalSource}
            fieldType="enum"
            options={["ASSET", "BROKERAGE"]}
            required={isRequired("internalSource")}
            onSave={(v) => setField("internalSource", v)}
            ariaLabel="Internal Source"
          />
        </DetailStat>
        <DetailStat label="Can Reallocate" required={isRequired("canReallocate")}>
          <EditableField
            value={contract.canReallocate}
            fieldType="boolean"
            required={isRequired("canReallocate")}
            onSave={(v) => setField("canReallocate", v)}
            ariaLabel="Can Reallocate"
          />
        </DetailStat>
        <DetailStat label="Can Broker">
          <EditableField
            value={contract.canBroker}
            fieldType="boolean"
            onSave={(v) => setField("canBroker", v)}
            ariaLabel="Can Broker"
          />
        </DetailStat>
        <DetailStat label="Can Reschedule" required={isRequired("canReschedule")}>
          <EditableField
            value={contract.canReschedule}
            fieldType="boolean"
            required={isRequired("canReschedule")}
            onSave={(v) => setField("canReschedule", v)}
            ariaLabel="Can Reschedule"
          />
        </DetailStat>
        <DetailStat label="Equipment Type">
          <EditableField
            value={contract.equipmentType}
            fieldType="text"
            onSave={(v) => setField("equipmentType", v)}
            ariaLabel="Equipment Type"
          />
        </DetailStat>
        <DetailStat label="Total Committed Volume">
          <EditableField
            value={contract.totalCommittedVolume}
            fieldType="integer"
            onSave={(v) => setField("totalCommittedVolume", v)}
            ariaLabel="Total Committed Volume"
          />
        </DetailStat>
        <DetailStat label="Volume Frequency">
          <EditableField
            value={contract.volFrequency}
            fieldType="enum"
            options={["BY-DAY", "BY-WEEK", "BY-MONTH", "BY-YEAR", "WEEKLY"]}
            onSave={(v) => setField("volFrequency", v)}
            ariaLabel="Volume Frequency"
          />
        </DetailStat>
        <DetailStat label="% Acceptance Required">
          <EditableField
            value={contract.percentAcceptanceRequired}
            fieldType="integer"
            onSave={(v) => setField("percentAcceptanceRequired", v)}
            formatter={(v) => (v == null || v === "" ? "—" : `${v}%`)}
            ariaLabel="Percent Acceptance Required"
          />
        </DetailStat>
      </div>

      <CustomerActivityStrip
        customerId={contract.customerId}
        onOpen={(focusId) => onOpenInsights && onOpenInsights(contract.customerId, focusId)}
      />

      <div className="cmt-table-wrap">
        <table className="cmt-table cmt-detail-table">
          <colgroup>
            <col style={{width:"15%"}}/>
            <col style={{width:"15%"}}/>
            <col style={{width:"10%"}}/>
            <col style={{width:"10%"}}/>
            <col style={{width:"11%"}}/>
            <col style={{width:"11%"}}/>
            <col style={{width:"10%"}}/>
            <col style={{width:"15%"}}/>
            <col style={{width:"3%"}}/>
          </colgroup>
          <thead>
            <tr className="cmt-tr-section">
              <th colSpan={8} className="cmt-section-cell">Commitment Details</th>
              <th className="cmt-section-cell"></th>
            </tr>
            <tr>
              <th>Origin</th>
              <th>Destination</th>
              <th>Facility ID</th>
              <th>Committed Vol.</th>
              <th>Vol. Frequency</th>
              <th>Committed Rate</th>
              <th>Fuel Surcharge</th>
              <th>Commitment Progress</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {contract.lanes.map((lane, i) => (
              <tr key={i} className="cmt-row">
                <td>
                  <EditableField
                    value={lane.origin}
                    fieldType="text"
                    onSave={(v) => setLaneField(i, "origin", v)}
                    ariaLabel={`Lane ${i+1} Origin`}
                  />
                </td>
                <td>
                  <EditableField
                    value={lane.dest}
                    fieldType="text"
                    onSave={(v) => setLaneField(i, "dest", v)}
                    ariaLabel={`Lane ${i+1} Destination`}
                  />
                </td>
                <td>
                  <EditableField
                    value={lane.facilityId}
                    fieldType="text"
                    onSave={(v) => setLaneField(i, "facilityId", v)}
                    ariaLabel={`Lane ${i+1} Facility ID`}
                  />
                </td>
                <td>
                  <EditableField
                    value={lane.committedVol}
                    fieldType="integer"
                    onSave={(v) => setLaneField(i, "committedVol", v)}
                    ariaLabel={`Lane ${i+1} Committed Volume`}
                  />
                </td>
                <td>
                  <EditableField
                    value={lane.volFrequency}
                    fieldType="enum"
                    options={["BY-DAY", "BY-WEEK", "BY-MONTH", "BY-YEAR", "WEEKLY"]}
                    onSave={(v) => setLaneField(i, "volFrequency", v)}
                    ariaLabel={`Lane ${i+1} Volume Frequency`}
                  />
                </td>
                <td>
                  <EditableField
                    value={lane.committedRate}
                    fieldType="number"
                    onSave={(v) => setLaneField(i, "committedRate", v)}
                    formatter={(v) => v == null || v === "" ? "—" : `$${Number(v).toFixed(2)}`}
                    ariaLabel={`Lane ${i+1} Committed Rate`}
                  />
                </td>
                <td>
                  <EditableField
                    value={lane.fuelSurcharge}
                    fieldType="number"
                    onSave={(v) => setLaneField(i, "fuelSurcharge", v)}
                    formatter={(v) => v == null || v === "" ? "—" : `$${Number(v).toFixed(2)}`}
                    ariaLabel={`Lane ${i+1} Fuel Surcharge`}
                  />
                </td>
                <td>
                  <ContractProgressBar
                    contract={{
                      progress: { delivered: lane.delivered, target: lane.target },
                      startDate: contract.startDate,
                      endDate: contract.endDate,
                    }}
                    variant="compact"
                  />
                </td>
                <td className="cmt-lane-actions">
                  <button
                    className="cmt-lane-delete"
                    onClick={() => onDeleteLane(i)}
                    title="Remove lane"
                    aria-label={`Remove lane ${i+1}`}
                  >
                    <Icon.cross/>
                  </button>
                </td>
              </tr>
            ))}
            <tr className="cmt-row cmt-add-lane-row">
              <td colSpan={9}>
                <button className="cmt-add-lane-btn" onClick={onAddLane}>
                  <span className="cmt-add-lane-plus">+</span>
                  Add lane
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <AuditPanel entries={auditEntries}/>
    </>
  );
}

function DetailStat({ label, required, children }) {
  return (
    <div className={"cmt-stat" + (required ? " cmt-stat-required" : "")}>
      <div className="cmt-stat-label">
        {label}
        {required && <span className="cmt-stat-required-mark" title="Required" aria-label="Required">*</span>}
      </div>
      <div className="cmt-stat-value">{children}</div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Mock LLM parser — fallback used only when no Anthropic API key is
// configured (so the demo still works end-to-end). The real parser lives
// in `lib/parse-commitment-llm.js` and calls Claude Opus 4.7 with a
// JSON-schema-constrained response.
// ─────────────────────────────────────────────────────────────────────
function mockParseDocument(file) {
  // Roughly detect bulk uploads: a CSV with multiple non-empty rows beyond the
  // header is treated as one contract per row. Anything else (single-row CSV,
  // PDF, DOCX, XLSX) collapses to a single synthetic contract so the demo
  // flow stays interesting even without the real LLM.
  return mockReadRowCount(file).then(rowCount => {
    const n = Math.max(1, rowCount);
    return Array.from({ length: n }, (_, idx) => mockOneDraft(file, idx));
  });
}

// Best-effort read of the file to count data rows. Resolves with 1 if the
// format isn't a multi-row text file or anything goes wrong.
function mockReadRowCount(file) {
  const ext = ((file.name || "").split(".").pop() || "").toLowerCase();
  if (ext !== "csv") return Promise.resolve(1);
  return file.text().then(text => {
    const rows = text.split(/\r?\n/).map(r => r.trim()).filter(Boolean);
    if (rows.length <= 1) return 1; // header only or empty
    return rows.length - 1; // assume first row is header
  }).catch(() => 1);
}

function mockOneDraft(file, idx) {
  const base = (file.name || "").replace(/\.[^.]+$/, "").toUpperCase();
  const baseSeed = (() => {
    let h = 0;
    for (let i = 0; i < base.length; i++) h = ((h << 5) - h + base.charCodeAt(i)) | 0;
    return Math.abs(h);
  })();
  const seed = baseSeed + idx * 7919;
  const customers = ["WALMART", "TARGET", "KRAFTHE", "COSTCO", "PROCTER", "KROGER"];
  const cities = [
    { city: "Chicago, IL", region: "Great Lakes" },
    { city: "Atlanta, GA", region: "Southeast" },
    { city: "Dallas, TX", region: "South Central" },
    { city: "Phoenix, AZ", region: "Mountain" },
    { city: "Newark, NJ", region: "Northeast" },
    { city: "Memphis, TN", region: "Southeast" },
    { city: "Denver, CO", region: "Mountain" },
    { city: "Seattle, WA", region: "Pacific" },
  ];
  const customerId = customers[seed % customers.length];
  const contractNumber = String(100 + (seed % 900)).padStart(4, "0");
  const lane1Origin = cities[seed % cities.length];
  const lane1Dest = cities[(seed + 3) % cities.length];
  const lane2Origin = cities[(seed + 5) % cities.length];
  const lane2Dest = cities[(seed + 7) % cities.length];
  const totalVol = 24 + (seed % 60);
  return {
    customerId,
    customerName: customerId === "WALMART" ? "Walmart Inc." :
                  customerId === "TARGET" ? "Target Corporation" :
                  customerId === "KRAFTHE" ? "Kraft Heinz" :
                  customerId === "COSTCO" ? "Costco Wholesale" :
                  customerId === "PROCTER" ? "Procter & Gamble" :
                  "Kroger Co.",
    contractId: `${customerId}_${contractNumber}`,
    startDate: "01/15/26",
    endDate: "01/14/27",
    volFrequency: "WEEKLY",
    canBroker: (seed % 2) === 0,
    canReschedule: (seed % 3) === 0,
    totalCommittedVolume: totalVol,
    lanes: [
      {
        origin: lane1Origin.city, originRegion: lane1Origin.region,
        dest: lane1Dest.city, destRegion: lane1Dest.region,
        facilityId: `${customerId.slice(0, 3)}-DC${(seed % 9) + 1}`,
        committedVol: Math.round(totalVol * 0.6),
        volFrequency: "WEEKLY",
        committedRate: 1200 + (seed % 1800),
        fuelSurcharge: 0.40 + ((seed % 13) / 100),
      },
      {
        origin: lane2Origin.city, originRegion: lane2Origin.region,
        dest: lane2Dest.city, destRegion: lane2Dest.region,
        facilityId: `${customerId.slice(0, 3)}-DC${((seed + 4) % 9) + 1}`,
        committedVol: Math.round(totalVol * 0.4),
        volFrequency: "WEEKLY",
        committedRate: 900 + (seed % 1400),
        fuelSurcharge: 0.38 + ((seed % 11) / 100),
      },
    ],
    sourceFile: file.name,
    confidence: 0.86 + ((seed % 12) / 100),
    parserNotes: [
      "Customer entity matched against 24-customer roster (high-confidence).",
      "Two lanes detected. Volume distribution inferred from weekly cadence table.",
      "Fuel surcharge rate parsed from clause 4.3 (per-mile basis).",
      "Origin/destination canonicalized to lane catalog regions.",
    ],
  };
}

// Standard volume-frequency cadences offered in the UI (operational schema:
// BY-DAY / BY-WEEK / BY-MONTH / BY-YEAR). Unusual values from source documents
// (QUARTERLY, BI-MONTHLY, etc.) are passed through and rendered as an extra
// dynamic option by FrequencySelect.
const STANDARD_FREQUENCIES = ["BY-DAY", "BY-WEEK", "BY-MONTH", "BY-YEAR"];

function FrequencySelect({ value, onChange, className }) {
  const v = (value || "").trim();
  const isStandard = STANDARD_FREQUENCIES.includes(v);
  return (
    <select className={className} value={v || "BY-WEEK"} onChange={onChange}>
      {STANDARD_FREQUENCIES.map(f => <option key={f} value={f}>{f}</option>)}
      {!isStandard && v ? <option key={v} value={v}>{v}</option> : null}
    </select>
  );
}

// Label component with required-asterisk / suggested-prefix variants. Used in
// the Form view to make the operational-schema requirement level scannable.
function FieldLabel({ children, level }) {
  if (level === "required") {
    return <span className="cmt-field-label cmt-field-label-required">{children}<span className="cmt-required-star" title="Required for save"> *</span></span>;
  }
  if (level === "suggested") {
    return <span className="cmt-field-label cmt-field-label-suggested" title="Suggested — saving without this is allowed but discouraged">{children}</span>;
  }
  return <span className="cmt-field-label">{children}</span>;
}

// Toggle component used for boolean fields (yes/no pill).
// Tri-state toggle. `value` is true / false / null|undefined (unset).
// When unset, the toggle renders in a neutral state — gray, no Yes/No label —
// so a required-but-unanswered field doesn't masquerade as a deliberate "No"
// the way `!!null === false` did before. First click sets true; from true →
// false → true cycles. To explicitly clear, the operator can right-click /
// Alt-click (clears to unset).
function Toggle({ value, onChange }) {
  const unset = value === null || value === undefined;
  const handleClick = (e) => {
    if (e.altKey || e.metaKey) { onChange(null); return; }
    if (unset) onChange(true);
    else onChange(!value);
  };
  return (
    <button
      type="button"
      className={"cmt-toggle" + (value === true ? " on" : "") + (unset ? " unset" : "")}
      onClick={handleClick}
      title={unset ? "Source didn't state — click to set Yes (Alt-click to clear)" : "Click to toggle (Alt-click to clear)"}
    >{unset ? "—" : (value ? "Yes" : "No")}</button>
  );
}

// ── Validation ──────────────────────────────────────────────────────────────
// Required-field labels surface in the inline approve gate and on the input id
// so we can scroll to the first missing field. Conditional fields are listed
// here too — `validateDraft` decides whether to require each one based on the
// rest of the draft (e.g. brokerage_sometimes only when status === "S").
const REQUIRED_FIELD_LABELS = {
  customer_id: "Customer ID",
  contract_id: "Contract ID",
  effective_start_date: "Effective start date",
  effective_end_date: "Effective end date",
  can_reschedule: "Can reschedule",
  brokerage_permission_status: "Brokerage permission",
  brokerage_sometimes: "Brokerage sometimes %",
};

function validateDraft(draft) {
  if (!draft) return { ok: false, missing: [] };
  const missing = [];
  const empty = (v) => v === undefined || v === null || (typeof v === "string" && !v.trim());
  if (empty(draft.customer_id)) missing.push("customer_id");
  if (empty(draft.contract_id)) missing.push("contract_id");
  if (empty(draft.effective_start_date)) missing.push("effective_start_date");
  if (empty(draft.effective_end_date)) missing.push("effective_end_date");
  if (typeof draft.can_reschedule !== "boolean") missing.push("can_reschedule");
  if (!["Y", "N", "S"].includes(draft.brokerage_permission_status)) missing.push("brokerage_permission_status");
  // Conditionally required: brokerage_sometimes only when status is "S".
  if (draft.brokerage_permission_status === "S" && (draft.brokerage_sometimes === null || draft.brokerage_sometimes === undefined || draft.brokerage_sometimes === "")) {
    missing.push("brokerage_sometimes");
  }
  return { ok: missing.length === 0, missing };
}

// Strips UI helpers, legacy aliases, and parser metadata from a reviewed draft
// so what gets persisted matches the operational schema exactly. Used both by
// the local approve handler (for the contract record stored in App state) and
// available for any future server-side `POST /api/commitments` call.
// Helpers preserve null/empty when the source didn't provide a value, rather
// than collapsing them to false / "" with `!!` or `||`. This matches the
// strict "no defaulting" upload policy — only contract_id is synthesized.
const passBool = (v) => (typeof v === "boolean" ? v : null);
const passNum = (v) => (v == null || v === "" ? null : (typeof v === "number" ? v : null));
const passStr = (v) => (v == null ? "" : String(v));

function toOperationalRecord(draft) {
  return {
    contract_id: passStr(draft.contract_id),
    customer_id: passStr(draft.customer_id),
    effective_start_date: passStr(draft.effective_start_date),
    effective_end_date: passStr(draft.effective_end_date),
    can_reschedule: passBool(draft.can_reschedule),
    brokerage_permission_status: passStr(draft.brokerage_permission_status),
    brokerage_sometimes: draft.brokerage_permission_status === "S" ? passNum(draft.brokerage_sometimes) : null,
    contract_type: passStr(draft.contract_type),
    contract_volume: passNum(draft.contract_volume),
    volume_frequency: passStr(draft.volume_frequency),
    percent_acceptance_required: passNum(draft.percent_acceptance_required),
    shipper_integration_type: passStr(draft.shipper_integration_type),
    customer_website_integration: passBool(draft.customer_website_integration),
    requires_doubles_certification: passBool(draft.requires_doubles_certification),
    requires_hazmat_certification: passBool(draft.requires_hazmat_certification),
    requires_tank_endorsement: passBool(draft.requires_tank_endorsement),
    requires_twic: passBool(draft.requires_twic),
    requires_us_passport: passBool(draft.requires_us_passport),
    requires_commercial_drivers_license: passBool(draft.requires_commercial_drivers_license),
    requires_department_of_defense_clearance: passBool(draft.requires_department_of_defense_clearance),
    requires_department_of_energy_clearance: passBool(draft.requires_department_of_energy_clearance),
    requires_birth_certificate: passBool(draft.requires_birth_certificate),
    requires_canada_permission: passBool(draft.requires_canada_permission),
    requires_team: passBool(draft.requires_team),
    requires_covid_vaccination: passBool(draft.requires_covid_vaccination),
    customer_specific_required_permits: passBool(draft.customer_specific_required_permits),
    lanes: (draft.lanes || []).map(l => ({
      origin: passStr(l.origin),
      destination: passStr(l.destination),
      lane_cid: passStr(l.lane_cid),
      equipment_type: passStr(l.equipment_type),
      facility_id: passStr(l.facility_id),
      is_origin_live_load: passBool(l.is_origin_live_load),
      is_destination_live_unload: passBool(l.is_destination_live_unload),
      revenue: passNum(l.revenue),
      revenue_basis: passStr(l.revenue_basis),
      fuel_surcharge: passNum(l.fuel_surcharge),
      fuel_surcharge_basis: passStr(l.fuel_surcharge_basis),
      accessorial_surcharge: passNum(l.accessorial_surcharge),
      other_revenue_charges: passNum(l.other_revenue_charges),
      static_cost: passNum(l.static_cost),
      total_loaded_mileage: passNum(l.total_loaded_mileage),
      weight: passNum(l.weight),
      number_of_pallets: passNum(l.number_of_pallets),
      are_pallets_required: passBool(l.are_pallets_required),
      driver_type: Array.isArray(l.driver_type) ? l.driver_type : [],
    })),
  };
}

// ─────────────────────────────────────────────────────────────────────
// ContractForm — editable contract-level fields (Required, Suggested,
// Advanced). Rendered inline above the lanes table in GridView so each
// contract's form lives next to its lanes.
// ─────────────────────────────────────────────────────────────────────
function ContractForm({ draft, updateDraft, validations, activeIdx }) {
  return (
    <>
      {/* ── Required header fields ──────────────────────────────── */}
      <div className="cmt-review-section">
        <div className="cmt-review-section-head">Required</div>
        <div className="cmt-review-grid">
          <label className={"cmt-field" + (validations[activeIdx]?.missing.includes("customer_id") ? " cmt-field-missing" : "")}>
            <FieldLabel level="required">Customer ID</FieldLabel>
            <input id="cmt-field-customer_id" value={draft.customer_id || ""} onChange={e => updateDraft({ customer_id: e.target.value })}/>
          </label>
          <label className={"cmt-field" + (validations[activeIdx]?.missing.includes("contract_id") ? " cmt-field-missing" : "")}>
            <FieldLabel level="required">Contract ID</FieldLabel>
            <input id="cmt-field-contract_id" value={draft.contract_id || ""} onChange={e => updateDraft({ contract_id: e.target.value })}/>
          </label>
          <label className={"cmt-field" + (validations[activeIdx]?.missing.includes("effective_start_date") ? " cmt-field-missing" : "")}>
            <FieldLabel level="required">Effective start date</FieldLabel>
            <input id="cmt-field-effective_start_date" value={draft.effective_start_date || ""} placeholder="YYYY-MM-DDTHH:MM:SS" onChange={e => updateDraft({ effective_start_date: e.target.value })}/>
          </label>
          <label className={"cmt-field" + (validations[activeIdx]?.missing.includes("effective_end_date") ? " cmt-field-missing" : "")}>
            <FieldLabel level="required">Effective end date</FieldLabel>
            <input id="cmt-field-effective_end_date" value={draft.effective_end_date || ""} placeholder="YYYY-MM-DDTHH:MM:SS" onChange={e => updateDraft({ effective_end_date: e.target.value })}/>
          </label>
          <label className={"cmt-field cmt-field-toggle" + (validations[activeIdx]?.missing.includes("can_reschedule") ? " cmt-field-missing" : "")}>
            <FieldLabel level="required">Can reschedule</FieldLabel>
            <Toggle value={typeof draft.can_reschedule === "boolean" ? draft.can_reschedule : null} onChange={v => updateDraft({ can_reschedule: v })}/>
          </label>
          <label className={"cmt-field" + (validations[activeIdx]?.missing.some(m => m === "brokerage_permission_status" || m === "brokerage_sometimes") ? " cmt-field-missing" : "")}>
            <FieldLabel level="required">Brokerage permission</FieldLabel>
            <div className="cmt-brokerage-row">
              <select
                id="cmt-field-brokerage_permission_status"
                value={["Y", "N", "S"].includes(draft.brokerage_permission_status) ? draft.brokerage_permission_status : ""}
                onChange={e => {
                  const status = e.target.value;
                  updateDraft({
                    brokerage_permission_status: status,
                    // Clear the percentage when leaving "S".
                    brokerage_sometimes: status === "S" ? (draft.brokerage_sometimes ?? null) : null,
                  });
                }}
              >
                <option value="" disabled>— Not stated — select one</option>
                <option value="Y">Yes (always)</option>
                <option value="N">No (never)</option>
                <option value="S">Sometimes</option>
              </select>
              {draft.brokerage_permission_status === "S" && (
                <div className="cmt-brokerage-pct">
                  <input
                    id="cmt-field-brokerage_sometimes"
                    type="number" min="0" max="100" step="1"
                    value={draft.brokerage_sometimes ?? ""}
                    placeholder="0–100"
                    onChange={e => updateDraft({ brokerage_sometimes: e.target.value === "" ? null : Math.max(0, Math.min(100, parseFloat(e.target.value) || 0)) })}
                  />
                  <span className="cmt-brokerage-pct-suffix">%</span>
                </div>
              )}
            </div>
            {draft.brokerage_permission_status === "S" && (
              <div className="cmt-field-hint">Required when Brokerage permission is Sometimes.</div>
            )}
          </label>
        </div>
      </div>

      {/* ── Suggested header fields (collapsed by default to keep the lanes table near the top) ─── */}
      <details className="cmt-review-section-collapse">
        <summary>Suggested fields</summary>
        <div className="cmt-review-grid">
          <label className="cmt-field">
            <FieldLabel level="suggested">Customer name</FieldLabel>
            <input value={draft.customer_name || ""} onChange={e => updateDraft({ customer_name: e.target.value })}/>
          </label>
          <label className="cmt-field">
            <FieldLabel level="suggested">Contract type</FieldLabel>
            <select value={draft.contract_type || "AWARD"} onChange={e => updateDraft({ contract_type: e.target.value })}>
              <option value="BID">BID</option>
              <option value="AWARD">AWARD</option>
              <option value="CONTRACT">CONTRACT</option>
            </select>
          </label>
          <label className="cmt-field">
            <FieldLabel level="suggested">Contract volume</FieldLabel>
            <input
              type="number"
              value={draft.contract_volume ?? ""}
              onChange={e => updateDraft({ contract_volume: e.target.value === "" ? null : parseFloat(e.target.value) || 0 })}
            />
          </label>
          <label className="cmt-field">
            <FieldLabel level="suggested">Volume frequency</FieldLabel>
            <FrequencySelect value={draft.volume_frequency} onChange={e => updateDraft({ volume_frequency: e.target.value })}/>
          </label>
          <label className="cmt-field">
            <FieldLabel level="suggested">Acceptance required (%)</FieldLabel>
            <input
              type="number" min="0" max="100"
              value={draft.percent_acceptance_required ?? ""}
              onChange={e => updateDraft({ percent_acceptance_required: e.target.value === "" ? null : Math.max(0, Math.min(100, parseInt(e.target.value, 10) || 0)) })}
            />
          </label>
          <label className="cmt-field">
            <FieldLabel level="suggested">Shipper integration</FieldLabel>
            <select value={draft.shipper_integration_type || "OTHER"} onChange={e => updateDraft({ shipper_integration_type: e.target.value })}>
              <option value="EMAIL">EMAIL</option>
              <option value="API">API</option>
              <option value="EDI">EDI</option>
              <option value="SFTP">SFTP</option>
              <option value="FTP">FTP</option>
              <option value="OTHER">OTHER</option>
            </select>
          </label>
          <label className="cmt-field cmt-field-toggle">
            <FieldLabel level="suggested">Customer website integration</FieldLabel>
            <Toggle value={!!draft.customer_website_integration} onChange={v => updateDraft({ customer_website_integration: v })}/>
          </label>
        </div>
      </details>

      {/* ── Advanced (optional certifications) ──────────────────── */}
      <details className="cmt-advanced">
        <summary>Advanced fields — certifications & permits</summary>
        <div className="cmt-review-grid cmt-advanced-grid">
          {[
            ["requires_doubles_certification", "Doubles certification"],
            ["requires_hazmat_certification", "Hazmat certification"],
            ["requires_tank_endorsement", "Tank endorsement"],
            ["requires_twic", "TWIC"],
            ["requires_us_passport", "US passport"],
            ["requires_commercial_drivers_license", "CDL"],
            ["requires_department_of_defense_clearance", "DoD clearance"],
            ["requires_department_of_energy_clearance", "DoE clearance"],
            ["requires_birth_certificate", "Birth certificate"],
            ["requires_canada_permission", "Canada permission"],
            ["requires_team", "Team drivers"],
            ["requires_covid_vaccination", "COVID vaccination"],
            ["customer_specific_required_permits", "Customer-specific permits"],
          ].map(([key, label]) => (
            <label key={key} className="cmt-field cmt-field-toggle">
              <FieldLabel>{label}</FieldLabel>
              <Toggle value={!!draft[key]} onChange={v => updateDraft({ [key]: v })}/>
            </label>
          ))}
        </div>
      </details>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────
// ParserNotes — explains how the LLM parsed the uploaded document.
// Rendered at the bottom of GridView (was previously inside the Form view).
// ─────────────────────────────────────────────────────────────────────
function ParserNotes({ draft }) {
  return (
    <details className="cmt-parser-notes">
      <summary>How AI parsed this</summary>
      <ul>
        {draft.parserNotes.map((n, i) => <li key={i}>{n}</li>)}
      </ul>
      {draft._columnMapping && (() => {
        const cm = draft._columnMapping;
        // Mark mappings produced by the gap-fill pass so the operator
        // can see which were the second-pass rescues.
        const gapFilledKeys = new Set((cm.gapFilled || []).map(g => `${g.scope}:${g.header}`));
        // Mark mappings the value-pattern post-pass swapped in (over
        // an LLM choice that didn't match the field's preferred shape).
        const swappedKeys = new Set((cm.swappedByValuePattern || []).map(s => `${s.scope}:${s.promoted}`));
        const allMappings = [
          ...Object.entries(cm.contractFields || {}).map(([h, f]) => ({ header: h, field: f, gap: gapFilledKeys.has(`contract:${h}`), swap: swappedKeys.has(`contract:${h}`) })),
          ...Object.entries(cm.laneFields || {}).map(([h, f]) => ({ header: h, field: f, gap: gapFilledKeys.has(`lane:${h}`), swap: swappedKeys.has(`lane:${h}`) })),
        ];
        const sourceLabel = cm.by === "llm-full"
          ? "Claude (full extraction)"
          : cm.by === "claude"
            ? "Claude"
            : "header heuristic";
        const bucketingLabels = {
          "by-contract-id": "by contract id",
          "by-customer-and-dates": "by customer + dates",
          "one-row-per-contract": "one row per contract",
        };
        // Full-extraction mode skips the column-by-column mapping
        // pass entirely (the LLM produces fully-formed drafts), so
        // there's nothing to list here.
        const isFullExtraction = cm.by === "llm-full";
        return (
          <div className="cmt-mapping-summary">
            <div className="cmt-mapping-summary-head">Parsing plan ({sourceLabel})</div>
            {cm.documentSummary && (
              <div className="cmt-mapping-document-summary">{cm.documentSummary}</div>
            )}
            {cm.bucketingStrategy && (
              <div className="cmt-mapping-bucketing">
                Rows grouped <strong>{bucketingLabels[cm.bucketingStrategy] || cm.bucketingStrategy}</strong>.
              </div>
            )}
            {!isFullExtraction && (allMappings.length > 0 ? (
              <ul className="cmt-mapping-list">
                {allMappings.map(({ header, field, gap, swap }) => (
                  <li key={header}>
                    <code>{field}</code> ← <code>{header}</code>
                    {gap && <span className="cmt-mapping-gap-badge" title="Filled by the gap-fill pass">gap-fill</span>}
                    {swap && <span className="cmt-mapping-swap-badge" title="Promoted by the value-pattern post-pass — code overrode the LLM's choice for a better-fitting column">value-fix</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="cmt-mapping-empty">No columns mapped — operator must fill in fields manually.</div>
            ))}
            {cm.ignored && cm.ignored.length > 0 && (
              <div className="cmt-mapping-ignored">
                {cm.ignored.length} column{cm.ignored.length === 1 ? "" : "s"} ignored:{" "}
                {cm.ignored.map((h, i) => (
                  <span key={h}>
                    <code>{h}</code>{i < cm.ignored.length - 1 ? ", " : ""}
                  </span>
                ))}
              </div>
            )}
            {cm.lowConfidence && cm.lowConfidence.length > 0 && (
              <div className="cmt-mapping-low-confidence">
                ⚠ {cm.lowConfidence.length} low-confidence assignment{cm.lowConfidence.length === 1 ? "" : "s"} — review carefully:{" "}
                {cm.lowConfidence.map((lc, i) => (
                  <span key={lc.header}>
                    <code>{lc.field}</code>←<code>{lc.header}</code>{lc.reason ? ` (${lc.reason})` : ""}{i < cm.lowConfidence.length - 1 ? ", " : ""}
                  </span>
                ))}
              </div>
            )}
            {cm.swappedByValuePattern && cm.swappedByValuePattern.length > 0 && (
              <div className="cmt-mapping-swapped">
                {cm.swappedByValuePattern.length} column{cm.swappedByValuePattern.length === 1 ? "" : "s"} reassigned by value-pattern check:{" "}
                {cm.swappedByValuePattern.map((s, i) => (
                  <span key={s.field}>
                    <code>{s.field}</code> switched to <code>{s.promoted}</code>{s.demoted ? <> (was <code>{s.demoted}</code>)</> : null}{i < cm.swappedByValuePattern.length - 1 ? "; " : ""}
                  </span>
                ))}
              </div>
            )}
            {cm.dropped && cm.dropped.length > 0 && (
              <div className="cmt-mapping-dropped">
                ⚠ {cm.dropped.length} suggestion{cm.dropped.length === 1 ? "" : "s"} dropped: {cm.dropped.map(d => `${d.header}→${d.field}`).join(", ")}
              </div>
            )}
          </div>
        );
      })()}
    </details>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Grid (Excel-style) review — contract-level fields render as an inline
// editable form above the lanes table. Each lane is a row in the lanes
// grid. Parser notes sit at the bottom.
// ─────────────────────────────────────────────────────────────────────
function GridView({ draft, updateDraft, updateLane, addLane, removeLane, fillLanesBelow, validations, activeIdx }) {
  // Optional lane columns (weight, mileage, pallets, certifications, etc.)
  // stay hidden until the operator opts in. The contract summary row at the
  // top is read-only here — full editing of contract-level fields lives in
  // the Form view per the design split.
  const [showAllLanes, setShowAllLanes] = useState(false);
  const [fillToast, setFillToast] = useState(null);   // { field, count } | null

  // Helper booleans-as-Yes/No select used for boolean lane cells.
  const yesNoSelect = (value, onChange) => (
    <select value={value ? "Yes" : "No"} onChange={e => onChange(e.target.value === "Yes")}>
      <option>No</option><option>Yes</option>
    </select>
  );

  // Hover-revealed ↓ button. Copies the current lane's value for `field`
  // onto every lane below it. No-op (and hidden) when there's nothing below.
  const totalLanes = draft.lanes?.length || 0;
  const FillBelow = ({ laneIdx, field, value }) => {
    const below = totalLanes - laneIdx - 1;
    if (below <= 0 || !fillLanesBelow) return null;
    return (
      <button
        type="button"
        className="cmt-grid-fill-btn"
        tabIndex={-1}
        aria-label="Apply all to below"
        title="Apply all to below"
        data-tooltip="Apply all to below"
        onClick={(e) => {
          e.preventDefault();
          fillLanesBelow(laneIdx, field, value);
          setFillToast({ field, count: below });
          window.clearTimeout(FillBelow._t);
          FillBelow._t = window.setTimeout(() => setFillToast(null), 2200);
        }}
      >
        ↓
      </button>
    );
  };

  // Sum of per-lane volumes — fallback for the summary row when no
  // contract-level volume was extracted.
  const totalLaneVolume = (draft.lanes || []).reduce((sum, l) => sum + (Number(l.lane_volume) || 0), 0);

  return (
    <>
      {/* ── Contract summary (read-only) — at-a-glance recap of the
            contract being edited, sits above the editable form. */}
      <div className="cmt-grid-summary">
        <div className="cmt-grid-summary-cell">
          <span className="cmt-grid-summary-label">Contract</span>
          <span className="cmt-grid-summary-value">{draft.contract_id || "—"}</span>
        </div>
        <div className="cmt-grid-summary-cell">
          <span className="cmt-grid-summary-label">Customer</span>
          <span className="cmt-grid-summary-value">{draft.customer_id || "—"}{draft.customer_name ? ` · ${draft.customer_name}` : ""}</span>
        </div>
        <div className="cmt-grid-summary-cell">
          <span className="cmt-grid-summary-label">Type</span>
          <span className="cmt-grid-summary-value">{draft.contract_type || "—"}</span>
        </div>
        <div className="cmt-grid-summary-cell">
          <span className="cmt-grid-summary-label">Effective</span>
          <span className="cmt-grid-summary-value">{draft.effective_start_date ? draft.effective_start_date.slice(0, 10) : "—"} → {draft.effective_end_date ? draft.effective_end_date.slice(0, 10) : "—"}</span>
        </div>
        <div className="cmt-grid-summary-cell">
          <span className="cmt-grid-summary-label">Volume</span>
          <span className="cmt-grid-summary-value">
            {draft.contract_volume != null ? draft.contract_volume : (totalLaneVolume || "—")}
            {" "}
            <span className="cmt-grid-summary-frequency">{draft.volume_frequency || "—"}</span>
          </span>
        </div>
        <div className="cmt-grid-summary-cell">
          <span className="cmt-grid-summary-label">Brokerage</span>
          <span className="cmt-grid-summary-value">{draft.brokerage_permission_status || "—"}{draft.brokerage_permission_status === "S" && draft.brokerage_sometimes != null ? ` · ${draft.brokerage_sometimes}%` : ""}</span>
        </div>
        <div className="cmt-grid-summary-cell">
          <span className="cmt-grid-summary-label">Reschedule</span>
          <span className="cmt-grid-summary-value">{draft.can_reschedule ? "Yes" : "No"}</span>
        </div>
      </div>

      {/* ── Contract-level fields (editable inline form per contract) ─── */}
      <div className="cmt-grid-contract-form">
        <ContractForm
          draft={draft}
          updateDraft={updateDraft}
          validations={validations}
          activeIdx={activeIdx}
        />
      </div>

      {/* ── Lanes block ────────────────────────────────────────────────── */}
      <div className="cmt-grid-block">
        <div className="cmt-grid-block-head">
          <span>Lanes ({draft.lanes.length})</span>
          <div className="cmt-grid-block-actions">
            <button className="cmt-link-btn" onClick={() => setShowAllLanes(v => !v)}>
              {showAllLanes ? "Hide optional columns" : "Show all columns"}
            </button>
            <button className="cmt-link-btn" onClick={addLane}>+ Add lane</button>
          </div>
        </div>
        <div className="cmt-grid-scroll">
          <table className="cmt-grid">
            <thead>
              <tr>
                <th style={{width:30}}>#</th>
                {/* Required/Suggested visible by default */}
                <th>lane_cid</th>
                <th>origin</th>
                <th>destination</th>
                <th>equipment_type</th>
                <th>lane_volume</th>
                <th>revenue</th>
                <th>revenue_basis</th>
                <th>fuel_surcharge</th>
                <th>fuel_surcharge_basis</th>
                {/* Optional (toggle) */}
                {showAllLanes && (<>
                  <th>facility_id</th>
                  <th>is_origin_live_load</th>
                  <th>is_destination_live_unload</th>
                  <th>accessorial_surcharge</th>
                  <th>other_revenue_charges</th>
                  <th>static_cost</th>
                  <th>total_loaded_mileage</th>
                  <th>weight</th>
                  <th>number_of_pallets</th>
                  <th>are_pallets_required</th>
                  <th>driver_type</th>
                  <th>origin_region</th>
                  <th>destination_region</th>
                </>)}
                <th style={{width:30}}/>
              </tr>
            </thead>
            <tbody>
              {draft.lanes.map((lane, i) => (
                <tr key={i}>
                  <td className="cmt-grid-rownum">{i + 1}</td>
                  <td className="cmt-grid-cell"><input value={lane.lane_cid || ""} onChange={e => updateLane(i, { lane_cid: e.target.value })}/><FillBelow laneIdx={i} field="lane_cid" value={lane.lane_cid}/></td>
                  <td className="cmt-grid-cell"><input value={lane.origin || ""} onChange={e => updateLane(i, { origin: e.target.value })}/><FillBelow laneIdx={i} field="origin" value={lane.origin}/></td>
                  <td className="cmt-grid-cell"><input value={lane.destination || ""} onChange={e => updateLane(i, { destination: e.target.value })}/><FillBelow laneIdx={i} field="destination" value={lane.destination}/></td>
                  <td className="cmt-grid-cell"><input value={lane.equipment_type || ""} onChange={e => updateLane(i, { equipment_type: e.target.value })}/><FillBelow laneIdx={i} field="equipment_type" value={lane.equipment_type}/></td>
                  <td className="cmt-grid-cell"><input type="number" value={lane.lane_volume ?? ""} onChange={e => updateLane(i, { lane_volume: e.target.value === "" ? null : parseFloat(e.target.value) })}/><FillBelow laneIdx={i} field="lane_volume" value={lane.lane_volume}/></td>
                  <td className="cmt-grid-cell"><input type="number" step="0.01" value={lane.revenue ?? ""} onChange={e => updateLane(i, { revenue: e.target.value === "" ? null : parseFloat(e.target.value) })}/><FillBelow laneIdx={i} field="revenue" value={lane.revenue}/></td>
                  <td className="cmt-grid-cell">
                    <select value={lane.revenue_basis || "FLAT"} onChange={e => updateLane(i, { revenue_basis: e.target.value })}>
                      <option value="FLAT">FLAT</option>
                      <option value="BY-MILE">BY-MILE</option>
                      <option value="BY-HOUR">BY-HOUR</option>
                    </select>
                    <FillBelow laneIdx={i} field="revenue_basis" value={lane.revenue_basis || "FLAT"}/>
                  </td>
                  <td className="cmt-grid-cell"><input type="number" step="0.01" value={lane.fuel_surcharge ?? ""} onChange={e => updateLane(i, { fuel_surcharge: e.target.value === "" ? null : parseFloat(e.target.value) })}/><FillBelow laneIdx={i} field="fuel_surcharge" value={lane.fuel_surcharge}/></td>
                  <td className="cmt-grid-cell">
                    <select value={lane.fuel_surcharge_basis || "BY-MILE"} onChange={e => updateLane(i, { fuel_surcharge_basis: e.target.value })}>
                      <option value="BY-MILE">BY-MILE</option>
                      <option value="FLAT">FLAT</option>
                      <option value="BY-HOUR">BY-HOUR</option>
                    </select>
                    <FillBelow laneIdx={i} field="fuel_surcharge_basis" value={lane.fuel_surcharge_basis || "BY-MILE"}/>
                  </td>
                  {showAllLanes && (<>
                    <td className="cmt-grid-cell"><input value={lane.facility_id || ""} onChange={e => updateLane(i, { facility_id: e.target.value })}/><FillBelow laneIdx={i} field="facility_id" value={lane.facility_id}/></td>
                    <td className="cmt-grid-cell">{yesNoSelect(!!lane.is_origin_live_load, v => updateLane(i, { is_origin_live_load: v }))}<FillBelow laneIdx={i} field="is_origin_live_load" value={!!lane.is_origin_live_load}/></td>
                    <td className="cmt-grid-cell">{yesNoSelect(!!lane.is_destination_live_unload, v => updateLane(i, { is_destination_live_unload: v }))}<FillBelow laneIdx={i} field="is_destination_live_unload" value={!!lane.is_destination_live_unload}/></td>
                    <td className="cmt-grid-cell"><input type="number" step="0.01" value={lane.accessorial_surcharge ?? ""} onChange={e => updateLane(i, { accessorial_surcharge: e.target.value === "" ? null : parseFloat(e.target.value) })}/><FillBelow laneIdx={i} field="accessorial_surcharge" value={lane.accessorial_surcharge}/></td>
                    <td className="cmt-grid-cell"><input type="number" step="0.01" value={lane.other_revenue_charges ?? ""} onChange={e => updateLane(i, { other_revenue_charges: e.target.value === "" ? null : parseFloat(e.target.value) })}/><FillBelow laneIdx={i} field="other_revenue_charges" value={lane.other_revenue_charges}/></td>
                    <td className="cmt-grid-cell"><input type="number" step="0.01" value={lane.static_cost ?? ""} onChange={e => updateLane(i, { static_cost: e.target.value === "" ? null : parseFloat(e.target.value) })}/><FillBelow laneIdx={i} field="static_cost" value={lane.static_cost}/></td>
                    <td className="cmt-grid-cell"><input type="number" step="0.1" value={lane.total_loaded_mileage ?? ""} onChange={e => updateLane(i, { total_loaded_mileage: e.target.value === "" ? null : parseFloat(e.target.value) })}/><FillBelow laneIdx={i} field="total_loaded_mileage" value={lane.total_loaded_mileage}/></td>
                    <td className="cmt-grid-cell"><input type="number" step="1" value={lane.weight ?? ""} onChange={e => updateLane(i, { weight: e.target.value === "" ? null : parseFloat(e.target.value) })}/><FillBelow laneIdx={i} field="weight" value={lane.weight}/></td>
                    <td className="cmt-grid-cell"><input type="number" step="1" value={lane.number_of_pallets ?? ""} onChange={e => updateLane(i, { number_of_pallets: e.target.value === "" ? null : parseInt(e.target.value, 10) || 0 })}/><FillBelow laneIdx={i} field="number_of_pallets" value={lane.number_of_pallets}/></td>
                    <td className="cmt-grid-cell">{yesNoSelect(!!lane.are_pallets_required, v => updateLane(i, { are_pallets_required: v }))}<FillBelow laneIdx={i} field="are_pallets_required" value={!!lane.are_pallets_required}/></td>
                    <td className="cmt-grid-cell"><input value={Array.isArray(lane.driver_type) ? lane.driver_type.join(", ") : ""} onChange={e => updateLane(i, { driver_type: e.target.value.split(",").map(s => s.trim()).filter(Boolean) })}/><FillBelow laneIdx={i} field="driver_type" value={lane.driver_type}/></td>
                    <td className="cmt-grid-cell"><input value={lane.origin_region || ""} onChange={e => updateLane(i, { origin_region: e.target.value })}/><FillBelow laneIdx={i} field="origin_region" value={lane.origin_region}/></td>
                    <td className="cmt-grid-cell"><input value={lane.destination_region || ""} onChange={e => updateLane(i, { destination_region: e.target.value })}/><FillBelow laneIdx={i} field="destination_region" value={lane.destination_region}/></td>
                  </>)}
                  <td>
                    {draft.lanes.length > 1 && (
                      <button className="cmt-grid-del" onClick={() => removeLane(i)} title="Remove lane">
                        <Icon.cross/>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <ParserNotes draft={draft}/>

      {fillToast && (
        <div className="cmt-grid-fill-toast" role="status">
          <Icon.check/> Filled <code>{fillToast.field}</code> into {fillToast.count} lane{fillToast.count === 1 ? "" : "s"} below
        </div>
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Source view — render the uploaded doc inline so the user can sanity-check
// the parsed data against the original. Format-specific renderer:
//   PDF       → <iframe> with a blob URL
//   DOCX      → mammoth.convertToHtml → sandboxed div
//   XLSX/XLS  → SheetJS sheet_to_html per sheet, with sheet name headers
//   text/csv  → <pre>
// ─────────────────────────────────────────────────────────────────────
// Multi-sheet picker. Shown for XLSX files with > 1 sheet. The LLM's
// recommendation is pre-selected and labeled; the operator can override.
// Each row shows the sheet name, dimensions, the first few headers, and (when
// the LLM ran) a per-sheet score + reasoning.
function SheetPickerView({ sheets, recommended, llmCalled, onPick, onCancel }) {
  const [selected, setSelected] = React.useState(recommended || sheets[0]?.name);
  return (
    <div style={{ padding: "8px 4px" }}>
      <div style={{ marginBottom: 12, fontSize: 13, color: "#475569" }}>
        {llmCalled
          ? <>AI looked at all {sheets.length} sheets and recommends <strong>{recommended}</strong>. Override by picking a different one.</>
          : <>{sheets.length} sheets found. Pick the one with the contract data.</>}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16, maxHeight: 380, overflowY: "auto" }}>
        {sheets.map(s => {
          const isRecommended = s.name === recommended;
          const isSelected = s.name === selected;
          return (
            <button
              key={s.name}
              onClick={() => setSelected(s.name)}
              style={{
                textAlign: "left",
                padding: 12,
                border: isSelected ? "2px solid #2563eb" : "1px solid #e2e8f0",
                background: isSelected ? "#eff6ff" : "white",
                borderRadius: 6,
                cursor: "pointer",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontWeight: 600, fontSize: 14 }}>{s.name}</span>
                {isRecommended && (
                  <span style={{ fontSize: 10, fontWeight: 600, padding: "2px 6px", background: "#dcfce7", color: "#15803d", borderRadius: 4, textTransform: "uppercase", letterSpacing: 0.4 }}>
                    AI pick
                  </span>
                )}
                {typeof s.score === "number" && (
                  <span style={{ fontSize: 11, color: "#64748b" }}>· score {s.score}/10</span>
                )}
                <div style={{ flex: 1 }}/>
                <span style={{ fontSize: 11, color: "#64748b" }}>
                  {s.rowCount} rows · {s.headers.length} cols
                </span>
              </div>
              {s.reasoning && (
                <div style={{ fontSize: 12, color: "#475569", fontStyle: "italic" }}>{s.reasoning}</div>
              )}
              {s.headers.length > 0 && (
                <div style={{ fontSize: 11, color: "#94a3b8", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {s.headers.slice(0, 8).join(" · ")}
                  {s.headers.length > 8 ? ` · +${s.headers.length - 8} more` : ""}
                </div>
              )}
            </button>
          );
        })}
      </div>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <button className="btn btn-secondary" onClick={onCancel}>Cancel</button>
        <button className="btn btn-primary" onClick={() => onPick(selected)} disabled={!selected}>
          Use this sheet
        </button>
      </div>
    </div>
  );
}

// Per-source-column mapping override. Lets the operator fix any column the
// LLM/heuristic mismapped (or move an `ignored` column into the schema). Each
// row shows the source header + a sample value + a dropdown of canonical
// fields. Picking a new value calls `onRemap` with the patched mapping, which
// re-runs the SQL transform.
//
// Important: the source-header → canonical mapping shown here is the EDITABLE
// one (`mapping.contractFields` + `mapping.laneFields` in `_columnMapping`),
// not the SQL-transformed identity mapping the runtime uses internally.
function MapFieldsView({ mapping, sampleRow, busy, onRemap }) {
  const [query, setQuery] = React.useState("");
  const headers = mapping?.sourceHeaders || [];
  const contractFields = mapping?.contractFields || {};
  const laneFields = mapping?.laneFields || {};

  // Build dropdown options: contract fields, lane fields, plus "ignored".
  // Empty value means "ignored" (column is not mapped to any schema field).
  const options = React.useMemo(() => {
    return [
      { value: "", label: "— ignored —", group: "" },
      ...VALID_CONTRACT_FIELDS.map(f => ({ value: "contract:" + f, label: f, group: "Contract" })),
      ...VALID_LANE_FIELDS.map(f => ({ value: "lane:" + f, label: f, group: "Lane" })),
    ];
  }, []);

  const currentValueFor = (header) => {
    if (contractFields[header]) return "contract:" + contractFields[header];
    if (laneFields[header]) return "lane:" + laneFields[header];
    return "";
  };

  const changeMapping = (header, newValue) => {
    const next = {
      ...mapping,
      contractFields: { ...contractFields },
      laneFields: { ...laneFields },
    };
    // Strip this header from both maps; we'll re-add to the chosen one (if any).
    delete next.contractFields[header];
    delete next.laneFields[header];
    if (newValue.startsWith("contract:")) {
      next.contractFields[header] = newValue.slice("contract:".length);
    } else if (newValue.startsWith("lane:")) {
      next.laneFields[header] = newValue.slice("lane:".length);
    }
    onRemap(next);
  };

  const visibleHeaders = query
    ? headers.filter(h => h.toLowerCase().includes(query.toLowerCase()))
    : headers;

  return (
    <div className="cmt-source-view">
      <div className="cmt-review-section-head" style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <span style={{ flex: 1 }}>
          Override the column mapping if the AI got it wrong. Changes re-run the SQL transform in place.
          {busy ? <strong style={{ marginLeft: 8 }}>· Re-mapping…</strong> : null}
        </span>
        <input
          type="search"
          placeholder="Search columns…"
          value={query}
          onChange={e => setQuery(e.target.value)}
          style={{ padding: "4px 8px", fontSize: 12, border: "1px solid #cbd5e1", borderRadius: 4, minWidth: 200 }}
        />
      </div>
      <div style={{ border: "1px solid #e2e8f0", borderRadius: 6, overflow: "hidden" }}>
        <div style={{ display: "grid", gridTemplateColumns: "minmax(180px, 1fr) minmax(140px, 1fr) 240px", gap: 0, background: "#f8fafc", padding: "8px 12px", fontSize: 11, fontWeight: 600, color: "#64748b", textTransform: "uppercase", letterSpacing: 0.4 }}>
          <div>Source column</div>
          <div>Sample value</div>
          <div>Destination field</div>
        </div>
        {visibleHeaders.length === 0 ? (
          <div style={{ padding: 16, color: "#64748b", fontSize: 13 }}>
            {query ? "No columns match the search." : "No source columns to map."}
          </div>
        ) : visibleHeaders.map((h) => {
          const value = currentValueFor(h);
          const isIgnored = !value;
          const sample = sampleRow?.[h] ?? "";
          return (
            <div
              key={h}
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(180px, 1fr) minmax(140px, 1fr) 240px",
                gap: 0,
                padding: "8px 12px",
                borderTop: "1px solid #e2e8f0",
                alignItems: "center",
                background: isIgnored ? "#fafafa" : "white",
                fontSize: 13,
              }}
            >
              <code style={{ fontSize: 12, color: isIgnored ? "#94a3b8" : "#0f172a" }}>{h}</code>
              <div style={{ fontSize: 12, color: "#64748b", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={String(sample)}>
                {sample === "" ? <em style={{ color: "#cbd5e1" }}>empty</em> : String(sample).slice(0, 60)}
              </div>
              <select
                value={value}
                disabled={busy}
                onChange={e => changeMapping(h, e.target.value)}
                style={{ padding: "4px 6px", fontSize: 12, border: "1px solid #cbd5e1", borderRadius: 4, width: "100%" }}
              >
                <option value="">— ignored —</option>
                <optgroup label="Contract">
                  {VALID_CONTRACT_FIELDS.map(f => (
                    <option key={"c-" + f} value={"contract:" + f}>{f}</option>
                  ))}
                </optgroup>
                <optgroup label="Lane">
                  {VALID_LANE_FIELDS.map(f => (
                    <option key={"l-" + f} value={"lane:" + f}>{f}</option>
                  ))}
                </optgroup>
              </select>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Renders the generated DuckDB SQL for the current column mapping. Shows the
// row count actually processed via SQL (or a "preview only" note for small
// files where the JS path ran instead). Copy-to-clipboard for portability to
// the operator's own warehouse.
function SqlView({ mapping }) {
  const sql = mapping?.generatedSql || "-- No SQL generated for this upload.";
  const rowsProcessed = mapping?.sqlRowsProcessed || 0;
  const rowsRecovered = mapping?.sqlRowsRecovered || 0;
  const copySql = () => {
    if (navigator?.clipboard?.writeText) navigator.clipboard.writeText(sql);
  };
  return (
    <div className="cmt-source-view">
      <div className="cmt-review-section-head" style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <span style={{ flex: 1 }}>
          {rowsProcessed > 0
            ? <>Used DuckDB to transform <strong>{rowsProcessed} rows</strong>{rowsRecovered > 0 ? <> · <strong>{rowsRecovered}</strong> recovered by LLM</> : null}</>
            : <>SQL preview — the JS path ran for this file (under the 200-row threshold). Paste this into your warehouse to run at scale.</>}
        </span>
        <button className="btn btn-secondary btn-sm" onClick={copySql}>Copy SQL</button>
      </div>
      <pre style={{
        background: "var(--cmt-source-bg, #0f172a)",
        color: "var(--cmt-source-fg, #e2e8f0)",
        padding: "16px",
        borderRadius: "6px",
        overflow: "auto",
        fontSize: "12px",
        lineHeight: "1.5",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        whiteSpace: "pre",
        margin: 0,
      }}>{sql}</pre>
    </div>
  );
}

function SourceView({ file }) {
  const [state, setState] = React.useState({ kind: "loading", payload: null });
  const ext = ((file && file.name.split(".").pop()) || "").toLowerCase();

  React.useEffect(() => {
    if (!file) { setState({ kind: "empty", payload: null }); return; }
    let cancelled = false;
    let blobUrl = null;

    const load = async () => {
      try {
        if (ext === "pdf") {
          blobUrl = URL.createObjectURL(file);
          if (!cancelled) setState({ kind: "pdf", payload: blobUrl });
        } else if (ext === "docx") {
          const arrayBuffer = await file.arrayBuffer();
          const result = await mammoth.convertToHtml({ arrayBuffer });
          if (!cancelled) setState({ kind: "html", payload: result.value || "<p><em>Empty document.</em></p>" });
        } else if (ext === "xlsx" || ext === "xls") {
          const arrayBuffer = await file.arrayBuffer();
          const wb = XLSX.read(arrayBuffer, { type: "array" });
          const html = wb.SheetNames.map(name => {
            const sheetHtml = XLSX.utils.sheet_to_html(wb.Sheets[name]);
            return `<div class="cmt-source-sheet"><div class="cmt-source-sheet-name">${escapeHtml(name)}</div>${sheetHtml}</div>`;
          }).join("");
          if (!cancelled) setState({ kind: "html", payload: html });
        } else if (["txt", "csv", "md", "json", "yml", "yaml"].includes(ext)) {
          const text = await file.text();
          if (!cancelled) setState({ kind: "text", payload: text });
        } else {
          if (!cancelled) setState({ kind: "unsupported", payload: ext });
        }
      } catch (err) {
        if (!cancelled) setState({ kind: "error", payload: err.message || String(err) });
      }
    };
    load();
    return () => {
      cancelled = true;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [file, ext]);

  if (state.kind === "loading") {
    return <div className="cmt-source-loading"><Spinner/> Loading source document…</div>;
  }
  if (state.kind === "pdf") {
    return <iframe className="cmt-source-pdf" src={state.payload} title={file.name}/>;
  }
  if (state.kind === "html") {
    return <div className="cmt-source-html" dangerouslySetInnerHTML={{ __html: state.payload }}/>;
  }
  if (state.kind === "text") {
    return <pre className="cmt-source-text">{state.payload}</pre>;
  }
  if (state.kind === "unsupported") {
    return <div className="cmt-source-loading">Inline preview not supported for .{state.payload} files.</div>;
  }
  if (state.kind === "error") {
    return <div className="cmt-source-loading" style={{ color: "var(--danger)" }}>Couldn't render source: {state.payload}</div>;
  }
  return null;
}

// Escape user-supplied text for safe injection into the SheetJS HTML
// stream (sheet names come from the workbook, not from a trust boundary).
function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// ─────────────────────────────────────────────────────────────────────
// Multi-file upload — constants, batch helpers, sub-components
// ─────────────────────────────────────────────────────────────────────

const MAX_FILES_PER_UPLOAD = 50;
const PARSE_CONCURRENCY = 4;

// Canonical fields whose mapping disagreements across files in a batch are
// always treated as conflicts (regardless of frequency). These map to the
// gates in validateDraft / commitment-health validateContract.
const REQUIRED_CANONICAL_FIELDS = new Set([
  "customer_id",
  "contract_id",
  "effective_start_date",
  "effective_end_date",
  "origin",
  "destination",
]);

let _uploadIdCounter = 0;
function uploadId(prefix) { _uploadIdCounter += 1; return `${prefix}_${_uploadIdCounter}`; }

// Build a FileEntry from a picked File + its inspection result. Inspection
// can be "tabular" (has headers + fingerprint), "tabular-pending" (multi-sheet
// xlsx, needs sheet pick), "document" (PDF/DOCX/etc — bypasses grouping),
// or "error" (couldn't read).
function makeFileEntry(file, inspection) {
  const ext = inspection.ext;
  return {
    id: uploadId("file"),
    file,
    name: file.name,
    ext,
    size: file.size,
    headers: inspection.kind === "tabular" ? inspection.headers : null,
    sheetName: null,
    sheetInfo: inspection.kind === "tabular-pending"
      ? { sheets: inspection.sheets, recommended: inspection.recommended }
      : null,
    inspectionKind: inspection.kind,            // "tabular" | "tabular-pending" | "document" | "error"
    inspectionError: inspection.kind === "error" ? inspection.message : null,
    status: "queued",                            // "queued" | "parsing" | "ready" | "failed" | "cancelled"
    progress: { stage: "queued" },
    drafts: null,
    parsedBy: null,
    error: null,
  };
}

// Build batches from a list of FileEntry objects.
//   - Tabular files with the same fingerprint group together.
//   - Multi-sheet pending files each get their own pending batch (will re-group
//     after the user picks a sheet).
//   - Documents each become their own one-file batch.
//   - Errored files each get their own batch so the operator can see what
//     went wrong and remove them.
function groupFilesIntoBatches(entries) {
  const tabularByKey = new Map();   // fingerprint → batch
  const batches = [];

  for (const entry of entries) {
    if (entry.inspectionKind === "tabular") {
      const key = fingerprintFromHeaders(entry.ext, entry.headers);
      if (key && tabularByKey.has(key)) {
        tabularByKey.get(key).files.push(entry);
        continue;
      }
      const batch = {
        id: uploadId("batch"),
        kind: "tabular",
        fingerprint: key,
        representativeHeaders: entry.headers || [],
        files: [entry],
        conflict: null,
        appliedMapping: null,
      };
      if (key) tabularByKey.set(key, batch);
      batches.push(batch);
    } else if (entry.inspectionKind === "tabular-pending") {
      batches.push({
        id: uploadId("batch"),
        kind: "tabular-pending",
        fingerprint: null,
        representativeHeaders: [],
        files: [entry],
        conflict: null,
        appliedMapping: null,
      });
    } else if (entry.inspectionKind === "document") {
      batches.push({
        id: uploadId("batch"),
        kind: "document",
        fingerprint: null,
        representativeHeaders: [],
        files: [entry],
        conflict: null,
        appliedMapping: null,
      });
    } else {
      // error
      batches.push({
        id: uploadId("batch"),
        kind: "error",
        fingerprint: null,
        representativeHeaders: [],
        files: [entry],
        conflict: null,
        appliedMapping: null,
      });
    }
  }
  return batches;
}

// Re-bucket a batch after sheet picks resolved its pending files. Returns
// possibly-merged batches. Pure: doesn't mutate input.
function regroupAfterSheetPicks(batches) {
  const flat = [];
  for (const b of batches) {
    for (const f of b.files) flat.push(f);
  }
  return groupFilesIntoBatches(flat);
}

// After all files in a tabular batch reach "ready", detect mapping
// disagreements across files. Returns null when consistent, or a
// `{ kind: "mapping-disagreement", details: [...] }` payload otherwise.
function detectBatchConflict(filesReady) {
  if (!filesReady || filesReady.length < 2) return null;
  // canonical → Map<normalizedHeader, count>
  const fields = new Map();
  const normalize = (h) => String(h ?? "")
    .toLowerCase().trim()
    .replace(/[\s_\-]+/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
  for (const f of filesReady) {
    const m = f.drafts?.[0]?._columnMapping;
    if (!m) continue;
    for (const groupKey of ["contractFields", "laneFields"]) {
      const group = m[groupKey] || {};
      for (const [header, canonical] of Object.entries(group)) {
        if (!canonical) continue;
        if (!fields.has(canonical)) fields.set(canonical, new Map());
        const c = fields.get(canonical);
        const k = normalize(header);
        c.set(k, (c.get(k) || 0) + 1);
      }
    }
  }
  const details = [];
  const total = filesReady.length;
  for (const [canonical, headers] of fields) {
    if (headers.size <= 1) continue;
    const isRequired = REQUIRED_CANONICAL_FIELDS.has(canonical);
    const used = [...headers.values()].reduce((a, b) => a + b, 0);
    if (isRequired || (used / total) > 0.3) {
      details.push({
        canonical,
        variants: Array.from(headers.entries()).map(([h, n]) => ({ header: h, count: n })),
      });
    }
  }
  return details.length ? { kind: "mapping-disagreement", details } : null;
}

// Compact helper for the triage row preview.
function sampleHeadersLabel(headers, max = 6) {
  if (!headers || headers.length === 0) return "(no headers)";
  if (headers.length <= max) return headers.join(" · ");
  return headers.slice(0, max).join(" · ") + ` · +${headers.length - max} more`;
}

function batchTitle(batch, index) {
  if (batch.kind === "document") {
    return batch.files[0]?.name || `Document ${index + 1}`;
  }
  if (batch.kind === "tabular-pending") {
    return `Sheet pick needed · ${batch.files[0]?.name}`;
  }
  if (batch.kind === "error") {
    return `Couldn't read · ${batch.files[0]?.name}`;
  }
  // tabular
  return `Schema ${index + 1} · ${batch.files.length} file${batch.files.length === 1 ? "" : "s"}`;
}

function batchStatusLabel(batch) {
  // Aggregate file statuses to a single batch label.
  const counts = { queued: 0, parsing: 0, ready: 0, failed: 0, cancelled: 0 };
  for (const f of batch.files) counts[f.status] = (counts[f.status] || 0) + 1;
  if (counts.parsing > 0) return "parsing";
  if (counts.queued > 0) return "queued";
  if (counts.failed > 0 && counts.ready === 0) return "failed";
  if (counts.failed > 0) return "partial";
  if (counts.cancelled > 0 && counts.ready === 0) return "cancelled";
  if (counts.ready > 0) return "ready";
  return "queued";
}

// ─────────────────────────────────────────────────────────────────────
// TriageLoading — shown while we read headers + run the smart sheet picker.
// The LLM-driven inspectSheets call can take 2–5s per multi-sheet xlsx, so
// the operator gets a rotating status line instead of a frozen modal.
// ─────────────────────────────────────────────────────────────────────
const TRIAGE_LOADING_STATEMENTS = [
  "Reading file headers…",
  "Spotting column patterns…",
  "Letting AI pick the right sheets…",
  "Grouping files by schema…",
  "Negotiating with the merged cells…",
];

function TriageLoading({ fileCount }) {
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    const t = setInterval(() => {
      setIdx(i => (i + 1) % TRIAGE_LOADING_STATEMENTS.length);
    }, 2000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="cmt-triage-loading">
      <Spinner/>
      <div className="cmt-triage-loading-msg">{TRIAGE_LOADING_STATEMENTS[idx]}</div>
      {fileCount > 0 && (
        <div className="cmt-triage-loading-sub">
          Inspecting {fileCount} file{fileCount === 1 ? "" : "s"} · this usually takes a few seconds
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// TriageView — shown after file pick, before parsing. Operator sees the
// detected batches and either confirms (Parse all) or removes files.
// ─────────────────────────────────────────────────────────────────────
function TriageView({ batches, onConfirm, onCancel, onRemoveFile, onPickSheet, onAddMoreFiles, addingFiles = 0, addError = null }) {
  const totalFiles = batches.reduce((n, b) => n + b.files.length, 0);
  const tabularBatches = batches.filter(b => b.kind === "tabular");
  const docBatches = batches.filter(b => b.kind === "document");
  const pendingBatches = batches.filter(b => b.kind === "tabular-pending");
  const errorBatches = batches.filter(b => b.kind === "error");
  const blockedByPending = pendingBatches.length > 0;
  const isInspectingMore = addingFiles > 0;
  const slotsLeft = MAX_FILES_PER_UPLOAD - totalFiles;
  const canAddMore = slotsLeft > 0;

  const addInputRef = useRef(null);
  const [dragOver, setDragOver] = useState(false);
  const dragDepth = useRef(0);

  const handleAddPick = (e) => {
    const fs = e.target.files;
    if (fs && fs.length > 0) onAddMoreFiles(Array.from(fs));
    if (e.target) e.target.value = "";
  };
  const handleDragEnter = (e) => {
    e.preventDefault(); e.stopPropagation();
    if (!canAddMore) return;
    dragDepth.current++;
    setDragOver(true);
  };
  const handleDragLeave = (e) => {
    e.preventDefault(); e.stopPropagation();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragOver(false);
  };
  const handleDragOver = (e) => { e.preventDefault(); e.stopPropagation(); };
  const handleDrop = (e) => {
    e.preventDefault(); e.stopPropagation();
    dragDepth.current = 0;
    setDragOver(false);
    if (!canAddMore) return;
    const fs = e.dataTransfer?.files;
    if (fs && fs.length > 0) onAddMoreFiles(Array.from(fs));
  };

  return (
    <div
      className={"cmt-triage" + (dragOver ? " dragging" : "")}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <div className="cmt-triage-summary">
        <Icon.sparkle/>
        <div>
          <div className="cmt-triage-summary-title">
            <strong>{totalFiles} file{totalFiles === 1 ? "" : "s"}</strong> grouped into{" "}
            <strong>{tabularBatches.length + docBatches.length + pendingBatches.length + errorBatches.length} batch{(tabularBatches.length + docBatches.length + pendingBatches.length + errorBatches.length) === 1 ? "" : "es"}</strong>
            {tabularBatches.length > 0 && <> · {tabularBatches.length} tabular schema{tabularBatches.length === 1 ? "" : "s"}</>}
            {docBatches.length > 0 && <> · {docBatches.length} document{docBatches.length === 1 ? "" : "s"}</>}
            {slotsLeft >= 0 && <> · <span className="cmt-triage-slots">{slotsLeft} slot{slotsLeft === 1 ? "" : "s"} left</span></>}
          </div>
          <div className="cmt-triage-summary-sub">
            {blockedByPending
              ? "Pick a sheet for each multi-sheet workbook below before parsing."
              : "Drop more files anywhere on this list to add them. Press Parse when ready."
            }
          </div>
        </div>
      </div>

      {isInspectingMore && (
        <div className="cmt-triage-add-progress">
          <Spinner/>
          <span>Adding {addingFiles} file{addingFiles === 1 ? "" : "s"}…</span>
        </div>
      )}
      {addError && (
        <div className="cmt-triage-add-error">
          <Icon.warn/> <span>{addError}</span>
        </div>
      )}

      <div className="cmt-triage-list">
        {batches.map((batch, i) => (
          <div key={batch.id} className={"cmt-triage-batch kind-" + batch.kind}>
            <div className="cmt-triage-batch-head">
              <div className="cmt-triage-batch-title">
                {batch.kind === "tabular" && <Icon.grid/>}
                {batch.kind === "document" && <Icon.upload/>}
                {batch.kind === "tabular-pending" && <Icon.warn/>}
                {batch.kind === "error" && <Icon.warn/>}
                <span>{batchTitle(batch, i)}</span>
              </div>
              {batch.kind === "tabular" && (
                <div className="cmt-triage-batch-headers" title={(batch.representativeHeaders || []).join(", ")}>
                  {sampleHeadersLabel(batch.representativeHeaders)}
                </div>
              )}
              {batch.kind === "error" && (
                <div className="cmt-triage-batch-error">
                  {batch.files[0]?.inspectionError || "Couldn't read this file."}
                </div>
              )}
            </div>
            <div className="cmt-triage-files">
              {batch.files.map(f => {
                const recommended = f.sheetInfo?.recommended;
                const recommendedSheet = recommended ? f.sheetInfo?.sheets?.find(s => s.name === recommended) : null;
                const reasoning = recommendedSheet?.reasoning;
                const smartPicked = f.sheetInfo && f.sheetInfo.llmCalled && f.sheetName === recommended;
                return (
                  <div key={f.id} className="cmt-triage-file">
                    <span className="cmt-triage-file-name">{f.name}</span>
                    <span className="cmt-triage-file-meta">
                      {(f.size / 1024).toFixed(0)} KB
                      {f.sheetName ? ` · sheet "${f.sheetName}"` : ""}
                    </span>
                    {f.sheetInfo && f.sheetInfo.sheets && f.sheetInfo.sheets.length > 1 && (
                      <span
                        className="cmt-triage-sheet-pick"
                        title={reasoning ? `AI: ${reasoning}` : undefined}
                      >
                        {smartPicked && <Icon.sparkle/>}
                        <select
                          className="cmt-triage-sheet-picker"
                          value={f.sheetName || recommended || ""}
                          onChange={(e) => onPickSheet(f.id, e.target.value)}
                        >
                          {!f.sheetName && <option value="">— Pick a sheet —</option>}
                          {f.sheetInfo.sheets.map(s => (
                            <option key={s.name} value={s.name}>
                              {s.name === recommended && f.sheetInfo.llmCalled ? "★ " : ""}
                              {s.name} ({s.rowCount} rows · {s.headers.length} cols)
                            </option>
                          ))}
                        </select>
                      </span>
                    )}
                    <button
                      className="cmt-triage-file-remove"
                      onClick={() => onRemoveFile(f.id)}
                      title="Remove from upload"
                      aria-label={`Remove ${f.name}`}
                    >
                      <Icon.cross/>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <div className="cmt-triage-actions">
        <button className="btn btn-secondary" onClick={onCancel}>Cancel</button>
        <input
          ref={addInputRef}
          type="file"
          multiple
          accept=".pdf,.docx,.doc,.xlsx,.xls,.csv,.txt,.md"
          onChange={handleAddPick}
          style={{display: "none"}}
        />
        <button
          className="btn btn-secondary"
          onClick={() => addInputRef.current?.click()}
          disabled={!canAddMore || isInspectingMore}
          title={canAddMore ? "Add more files to this upload" : "50-file limit reached"}
        >
          <Icon.upload/> Add more files
        </button>
        <div style={{flex: 1}}/>
        <button
          className="btn btn-primary"
          onClick={onConfirm}
          disabled={blockedByPending || totalFiles === 0 || isInspectingMore}
          title={
            isInspectingMore ? "Wait for new files to finish inspecting" :
            blockedByPending ? "Resolve pending sheet picks first" : ""
          }
        >
          <Icon.sparkle/> Parse {totalFiles} file{totalFiles === 1 ? "" : "s"}
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// BatchTabBar — sticky tab row above the existing chip switcher when more
// than one batch is in flight.
// ─────────────────────────────────────────────────────────────────────
function BatchTabBar({ batches, activeBatchId, onSelect }) {
  if (!batches || batches.length <= 1) return null;
  return (
    <div className="cmt-batch-tabs" role="tablist" aria-label="Batch selector">
      {batches.map((b, i) => {
        const status = batchStatusLabel(b);
        const fileCount = b.files.length;
        return (
          <button
            key={b.id}
            role="tab"
            aria-selected={b.id === activeBatchId}
            className={"cmt-batch-tab status-" + status + (b.id === activeBatchId ? " on" : "") + (b.conflict ? " has-conflict" : "")}
            onClick={() => onSelect(b.id)}
            title={batchTitle(b, i)}
          >
            <span className="cmt-batch-tab-num">{i + 1}</span>
            <span className="cmt-batch-tab-label">{batchTitle(b, i)}</span>
            <span className="cmt-batch-tab-meta">
              {status === "parsing" && <Spinner/>}
              {status === "ready" && fileCount > 0 && <Icon.check/>}
              {(status === "failed" || status === "partial") && <Icon.warn/>}
              {b.conflict && <span className="cmt-batch-tab-dot"/>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// FileChipBar — file selector within a batch (shown when batch has >1 file).
// ─────────────────────────────────────────────────────────────────────
function FileChipBar({ files, activeFileId, onSelect, onRetry, onRemove }) {
  if (!files || files.length <= 1) return null;
  return (
    <div className="cmt-file-chips" role="tablist" aria-label="File selector">
      {files.map((f, i) => {
        const status = f.status;
        return (
          <button
            key={f.id}
            role="tab"
            aria-selected={f.id === activeFileId}
            className={"cmt-file-chip status-" + status + (f.id === activeFileId ? " on" : "")}
            onClick={() => onSelect(f.id)}
            title={f.name}
          >
            <span className="cmt-file-chip-num">{i + 1}</span>
            <span className="cmt-file-chip-name">{f.name}</span>
            {status === "parsing" && <Spinner/>}
            {status === "ready" && <Icon.check/>}
            {status === "failed" && <Icon.warn/>}
            {f.drafts && f.drafts.length > 1 && (
              <span className="cmt-file-chip-badge">{f.drafts.length}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// BatchConflictBanner — shown when files in a batch produced inconsistent
// column mappings. Edit-and-propagate from the Map fields tab resolves it.
// ─────────────────────────────────────────────────────────────────────
function BatchConflictBanner({ conflict }) {
  if (!conflict) return null;
  return (
    <div className="cmt-batch-conflict-banner">
      <Icon.warn/>
      <div>
        <div className="cmt-batch-conflict-title">
          Files in this batch mapped {conflict.details.length} field{conflict.details.length === 1 ? "" : "s"} differently
        </div>
        <div className="cmt-batch-conflict-sub">
          {conflict.details.slice(0, 3).map((d, i) => (
            <span key={d.canonical} className="cmt-batch-conflict-field">
              {i > 0 && " · "}
              <strong>{d.canonical}</strong>:{" "}
              {d.variants.map(v => `"${v.header}" (${v.count})`).join(" vs ")}
            </span>
          ))}
          {conflict.details.length > 3 && <> · +{conflict.details.length - 3} more</>}
        </div>
        <div className="cmt-batch-conflict-hint">
          Edit the mapping on any file in <strong>Map fields</strong> — the change applies to every file in this batch.
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// FailedFileTile — fills the review body when the active file failed to
// parse. Operator can retry or remove.
// ─────────────────────────────────────────────────────────────────────
function FailedFileTile({ file, onRetry, onRemove }) {
  return (
    <div className="cmt-file-failed">
      <Icon.warn/>
      <div className="cmt-file-failed-title">Couldn't parse <code>{file.name}</code></div>
      {file.error?.message && (
        <div className="cmt-file-failed-detail">{file.error.message}</div>
      )}
      <div className="cmt-file-failed-actions">
        <button className="btn btn-secondary" onClick={() => onRetry(file.id)}>Retry parse</button>
        <button className="btn btn-secondary" onClick={() => onRemove(file.id)}>Remove file</button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────
// Upload modal — drag-and-drop → triage → parse → review → approve
// Stages: idle | triage | parsing | review | error
// ─────────────────────────────────────────────────────────────────────
function UploadModal({
  visible = true,
  onMinimize,
  onCancel,
  onApprove,
  onProgress,
  onParsingComplete,
  existingContractIds = [],
  initialDrafts = null,
}) {
  // Build a synthetic batch+file when opened from passive-account classification
  // so the review code path is the same as a freshly-parsed file.
  const seededBatches = useMemo(() => {
    if (!initialDrafts) return null;
    const fileEntry = {
      id: uploadId("file"),
      file: null,
      name: initialDrafts[0]?.sourceFile || "Seeded drafts",
      ext: "",
      size: 0,
      headers: null,
      sheetName: null,
      sheetInfo: null,
      inspectionKind: "document",
      inspectionError: null,
      status: "ready",
      progress: { stage: "done" },
      drafts: initialDrafts,
      parsedBy: "claude",
      error: null,
    };
    return [{
      id: uploadId("batch"),
      kind: "document",
      fingerprint: null,
      representativeHeaders: [],
      files: [fileEntry],
      conflict: null,
      appliedMapping: null,
    }];
    // initialDrafts is referentially stable across renders within one modal mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [stage, setStage] = useState(initialDrafts ? "review" : "idle");
  const [batches, setBatches] = useState(seededBatches);
  const [activeBatchId, setActiveBatchId] = useState(seededBatches?.[0]?.id || null);
  const [activeFileId, setActiveFileId] = useState(seededBatches?.[0]?.files?.[0]?.id || null);
  const [activeIdx, setActiveIdx] = useState(0);
  const [errorMsg, setErrorMsg] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [parsedBy, setParsedBy] = useState(initialDrafts ? "claude" : null);
  const fileInputRef = useRef(null);
  const dragDepth = useRef(0);
  // Per-file AbortController — keyed by file.id. Allows per-file cancel.
  const abortRefs = useRef(new Map());

  // Detect API key once. When absent, the modal explains how to add it and
  // offers the mock parser so the demo flow still completes.
  const hasApiKey = !!import.meta.env.VITE_ANTHROPIC_API_KEY;

  // Which review surface is showing — Form (existing labeled grid),
  // Grid (Excel-style cell editor), Source (rendered original doc), SQL
  // (generated DuckDB SQL), or "fields" (per-column mapping override).
  const [reviewView, setReviewView] = useState("grid");
  // True while a user-driven re-map is running (DuckDB transform on the
  // current rows); disables the dropdowns so a flurry of clicks doesn't queue
  // overlapping rebuilds.
  const [remapping, setRemapping] = useState(false);

  // Close the modal: if there's an active session (inspecting/triage/parsing/
  // review), keep it alive in the background (minimize). Else discard.
  const closeOrMinimize = useCallback(() => {
    if (stage !== "idle" && stage !== "error" && onMinimize) onMinimize();
    else onCancel();
  }, [stage, onMinimize, onCancel]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") closeOrMinimize(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeOrMinimize]);

  // Tear down every in-flight parse on unmount.
  useEffect(() => () => {
    for (const ctl of abortRefs.current.values()) ctl.abort();
    abortRefs.current.clear();
  }, []);

  // Mutate a single file inside the batches tree immutably.
  const updateFile = useCallback((fileId, patch) => {
    setBatches(prev => prev?.map(b => ({
      ...b,
      files: b.files.map(f => f.id === fileId ? { ...f, ...(typeof patch === "function" ? patch(f) : patch) } : f),
    })));
  }, []);

  // Parse a single file — used both for the initial parse and for retries.
  const parseOneFile = useCallback(async (fileEntry) => {
    const controller = new AbortController();
    abortRefs.current.set(fileEntry.id, controller);
    updateFile(fileEntry.id, { status: "parsing", progress: { stage: "extracting" }, error: null });
    try {
      const parsed = await parseCommitmentDocument(fileEntry.file, {
        signal: controller.signal,
        existingContractIds,
        sheetName: fileEntry.sheetName || undefined,
      });
      if (controller.signal.aborted) return;
      updateFile(fileEntry.id, {
        status: "ready",
        progress: { stage: "done" },
        drafts: parsed,
        parsedBy: "claude",
      });
    } catch (err) {
      if (err.code === "CANCELLED") {
        updateFile(fileEntry.id, { status: "cancelled", progress: { stage: "cancelled" } });
        return;
      }
      if (err.code === "MISSING_KEY") {
        try {
          const parsed = await mockParseDocument(fileEntry.file);
          updateFile(fileEntry.id, {
            status: "ready",
            progress: { stage: "done" },
            drafts: parsed.map(d => ({ ...d, _usingMock: true })),
            parsedBy: "mock",
          });
          setParsedBy(prev => prev || "mock");
          return;
        } catch (mockErr) {
          updateFile(fileEntry.id, {
            status: "failed",
            progress: { stage: "failed" },
            error: { code: mockErr.code || "MOCK_FAILED", message: mockErr.message || String(mockErr) },
          });
          return;
        }
      }
      console.error("LLM parse failed:", err);
      updateFile(fileEntry.id, {
        status: "failed",
        progress: { stage: "failed" },
        error: { code: err.code || "PARSE_FAILED", message: err.message || String(err) },
      });
    } finally {
      abortRefs.current.delete(fileEntry.id);
    }
  }, [existingContractIds, updateFile]);

  // Kick off parallel parsing of every queued file in every batch.
  const startParsingAll = useCallback(async (batchesSnapshot) => {
    setStage("parsing");
    setParsedBy("claude");
    const limit = createLimiter(PARSE_CONCURRENCY);
    const allFiles = batchesSnapshot.flatMap(b => b.files);
    // For files without a backing File (shouldn't happen post-triage, defensive),
    // mark them failed up front.
    const parseable = allFiles.filter(f => f.file);
    await Promise.all(parseable.map(f => limit(() => parseOneFile(f))));
    setStage("review");
  }, [parseOneFile]);

  // Track how many files we're inspecting so the loading view can show a count.
  const [inspectingCount, setInspectingCount] = useState(0);

  // Inspect a single picked file: header read + (for multi-sheet xlsx) the
  // LLM-driven smart sheet picker. Returns a FileEntry ready to group.
  const inspectAndMakeEntry = useCallback(async (file) => {
    const inspection = await inspectFileForGrouping(file);
    let entry = makeFileEntry(file, inspection);
    if (entry.inspectionKind === "tabular-pending") {
      try {
        const smart = await inspectSheets(file);
        if (smart && smart.sheets.length > 0) {
          const recommendedSheet = smart.sheets.find(s => s.name === smart.recommended) || smart.sheets[0];
          const headers = recommendedSheet?.headers || [];
          const key = fingerprintFromHeaders(entry.ext, headers);
          if (key) {
            entry = {
              ...entry,
              inspectionKind: "tabular",
              headers,
              sheetName: smart.recommended,
              sheetInfo: smart,
            };
          } else {
            entry = { ...entry, sheetInfo: smart };
          }
        }
      } catch (err) {
        console.warn("Smart sheet inspection failed for", file.name, err?.message || err);
      }
    }
    return entry;
  }, []);

  // Triage entry point: inspect picked files, group into batches, show triage UI.
  const triageFiles = useCallback(async (filesArray) => {
    setErrorMsg(null);
    setReviewView("grid");
    setActiveIdx(0);

    if (filesArray.length > MAX_FILES_PER_UPLOAD) {
      setStage("error");
      setErrorMsg(`Limit is ${MAX_FILES_PER_UPLOAD} files per upload. You selected ${filesArray.length} — please pick at most ${MAX_FILES_PER_UPLOAD}.`);
      return;
    }
    if (filesArray.length === 0) return;

    setStage("inspecting");
    setInspectingCount(filesArray.length);
    setBatches(null);

    const entries = await Promise.all(filesArray.map(inspectAndMakeEntry));
    const grouped = groupFilesIntoBatches(entries);
    setBatches(grouped);
    setActiveBatchId(grouped[0]?.id || null);
    setActiveFileId(grouped[0]?.files[0]?.id || null);
    setStage("triage");
    setInspectingCount(0);
  }, [inspectAndMakeEntry]);

  // Add more files to an existing triage list. New files inspect in the
  // background; existing batches stay visible and editable.
  const [addingFiles, setAddingFiles] = useState(0);
  const [addError, setAddError] = useState(null);
  const addMoreFiles = useCallback(async (filesArray) => {
    if (!filesArray || filesArray.length === 0) return;
    const existingCount = batches?.reduce((n, b) => n + b.files.length, 0) || 0;
    const total = existingCount + filesArray.length;
    if (total > MAX_FILES_PER_UPLOAD) {
      setAddError(`Limit is ${MAX_FILES_PER_UPLOAD} files per upload. You already have ${existingCount}; can't add ${filesArray.length} more.`);
      setTimeout(() => setAddError(null), 5000);
      return;
    }
    setAddError(null);
    setAddingFiles(filesArray.length);
    try {
      const newEntries = await Promise.all(filesArray.map(inspectAndMakeEntry));
      setBatches(prev => {
        const allFiles = [
          ...(prev || []).flatMap(b => b.files),
          ...newEntries,
        ];
        return groupFilesIntoBatches(allFiles);
      });
    } finally {
      setAddingFiles(0);
    }
  }, [batches, inspectAndMakeEntry]);

  // Inline sheet pick (within triage) — assigns a sheet to a pending-tabular
  // file and re-fingerprints it so it can re-bucket with similar files.
  const onTriagePickSheet = useCallback((fileId, sheetName) => {
    setBatches(prev => {
      if (!prev) return prev;
      // Update the file's chosen sheet + recompute its inspection result.
      const updated = prev.map(b => ({
        ...b,
        files: b.files.map(f => {
          if (f.id !== fileId) return f;
          const sheetMeta = f.sheetInfo?.sheets?.find(s => s.name === sheetName);
          const headers = sheetMeta?.headers || [];
          const key = fingerprintFromHeaders(f.ext, headers);
          return {
            ...f,
            sheetName,
            headers,
            inspectionKind: key ? "tabular" : "error",
            inspectionError: key ? null : "Selected sheet is empty.",
          };
        }),
      }));
      // Re-group so newly-resolved files bucket with their schema mates.
      const regrouped = regroupAfterSheetPicks(updated);
      // Keep the active batch pointing at something sensible.
      const nextActive = regrouped.find(b => b.id === activeBatchId) || regrouped[0];
      if (nextActive && nextActive.id !== activeBatchId) setActiveBatchId(nextActive.id);
      return regrouped;
    });
  }, [activeBatchId]);

  // Remove a single file from triage. If a batch becomes empty, drop it too.
  const onTriageRemoveFile = useCallback((fileId) => {
    setBatches(prev => {
      if (!prev) return prev;
      const next = prev.map(b => ({ ...b, files: b.files.filter(f => f.id !== fileId) })).filter(b => b.files.length > 0);
      if (next.length === 0) {
        // No files left — bounce back to idle.
        setStage("idle");
        return null;
      }
      // Re-group in case removing a file changes nothing structurally but it's
      // cheap and keeps state simple.
      const regrouped = regroupAfterSheetPicks(next);
      const nextActive = regrouped.find(b => b.id === activeBatchId) || regrouped[0];
      if (nextActive && nextActive.id !== activeBatchId) setActiveBatchId(nextActive.id);
      return regrouped;
    });
  }, [activeBatchId]);

  // Confirm triage → start parallel parsing.
  const onTriageConfirm = useCallback(() => {
    if (!batches || batches.length === 0) return;
    // Skip any error-only batches that the user left in the list.
    const parseable = batches.filter(b => b.kind !== "error" && b.files.some(f => f.file));
    if (parseable.length === 0) {
      setStage("idle");
      return;
    }
    // Reset the active batch/file pointers to the first parseable batch.
    setActiveBatchId(parseable[0].id);
    setActiveFileId(parseable[0].files[0]?.id || null);
    startParsingAll(parseable);
  }, [batches, startParsingAll]);

  // Cancel-all: abort every in-flight parse and return to triage (preserve list).
  const cancelAll = useCallback(() => {
    for (const ctl of abortRefs.current.values()) ctl.abort();
    abortRefs.current.clear();
    setStage("triage");
  }, []);

  // After parsing finishes, compute per-batch conflicts.
  useEffect(() => {
    if (stage !== "review" || !batches) return;
    setBatches(prev => prev?.map(b => {
      if (b.kind !== "tabular") return b;
      const ready = b.files.filter(f => f.status === "ready");
      const conflict = detectBatchConflict(ready);
      // Avoid identity churn if the conflict didn't change.
      if (JSON.stringify(b.conflict) === JSON.stringify(conflict)) return b;
      return { ...b, conflict };
    }));
    // We intentionally only re-run when the stage transitions to review.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  // Find the active batch / file / draft tuple every render.
  const activeBatch = batches?.find(b => b.id === activeBatchId) || null;
  const activeFile = activeBatch?.files.find(f => f.id === activeFileId) || null;
  const drafts = activeFile?.drafts || null;

  // Re-run the draft pipeline with a user-edited column mapping. When the
  // active file belongs to a tabular batch with siblings, propagate the
  // mapping to every ready sibling so the batch stays consistent.
  const onRemap = useCallback(async (newMapping) => {
    if (!activeBatch || !activeFile || !activeFile.drafts?.[0]?._rawRows) return;
    const apiKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
    const client = apiKey ? new Anthropic({ apiKey, dangerouslyAllowBrowser: true }) : null;
    setRemapping(true);
    try {
      // Build the list of files to re-derive: the active file plus any other
      // ready siblings in the same tabular batch.
      const siblings = activeBatch.kind === "tabular"
        ? activeBatch.files.filter(f => f.status === "ready" && f.drafts?.[0]?._rawRows)
        : [activeFile];

      for (const target of siblings) {
        const rows = target.drafts[0]._rawRows;
        const fileName = target.drafts[0].sourceFile;
        const remapped = target.id === activeFile.id
          ? newMapping
          : realignMappingToFileHeaders(newMapping, Object.keys(rows[0] || {}));
        try {
          const next = await buildDraftsFromMapping(
            client, rows, remapped, fileName, existingContractIds,
            { mappedBy: "user-edited", runLLMRowRecovery: false },
          );
          if (next[0]) {
            next[0]._rawRows = rows;
            next[0]._originalMapping = {
              contractFields: { ...remapped.contractFields },
              laneFields: { ...remapped.laneFields },
            };
          }
          updateFile(target.id, { drafts: next });
        } catch (err) {
          console.error(`Re-map failed for ${target.name}:`, err);
        }
      }

      // Stash the canonical mapping on the batch + recompute conflict state.
      setBatches(prev => prev?.map(b => {
        if (b.id !== activeBatch.id) return b;
        const next = { ...b, appliedMapping: newMapping };
        if (b.kind === "tabular") {
          const ready = b.files
            .map(f => f.id === activeFile.id || siblings.some(s => s.id === f.id)
              // Files we just re-derived — find their latest from React state in next render;
              // for conflict recompute, pass through ready files (best-effort).
              ? f : f)
            .filter(f => f.status === "ready");
          next.conflict = detectBatchConflict(ready);
        }
        return next;
      }));

      if (activeIdx >= (activeFile.drafts?.length || 0)) setActiveIdx(0);
    } catch (err) {
      console.error("Re-map failed:", err);
    } finally {
      setRemapping(false);
    }
  }, [activeBatch, activeFile, activeIdx, existingContractIds, updateFile]);

  // Recompute conflicts after any file's drafts changed (e.g. propagation finished).
  useEffect(() => {
    if (stage !== "review" || !batches) return;
    setBatches(prev => prev?.map(b => {
      if (b.kind !== "tabular") return b;
      const ready = b.files.filter(f => f.status === "ready");
      const conflict = detectBatchConflict(ready);
      if (JSON.stringify(b.conflict) === JSON.stringify(conflict)) return b;
      return { ...b, conflict };
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    // Re-run when any ready file's drafts identity changes.
    batches?.flatMap(b => b.files.map(f => f.drafts)).map(d => d?.[0]).join("|"),
  ]);

  const onDragEnter = (e) => {
    e.preventDefault(); e.stopPropagation();
    dragDepth.current++;
    setDragging(true);
  };
  const onDragLeave = (e) => {
    e.preventDefault(); e.stopPropagation();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };
  const onDragOver = (e) => { e.preventDefault(); e.stopPropagation(); };
  const onDrop = (e) => {
    e.preventDefault(); e.stopPropagation();
    dragDepth.current = 0;
    setDragging(false);
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) triageFiles(Array.from(files));
  };
  const onFilePick = (e) => {
    const fs = e.target.files;
    if (fs && fs.length > 0) triageFiles(Array.from(fs));
    // Reset the input so the same file can be re-picked after a cancel.
    if (e.target) e.target.value = "";
  };

  const onSelectBatch = useCallback((batchId) => {
    setActiveBatchId(batchId);
    const b = batches?.find(x => x.id === batchId);
    const firstReady = b?.files.find(f => f.status === "ready") || b?.files[0];
    setActiveFileId(firstReady?.id || null);
    setActiveIdx(0);
    setReviewView("grid");
  }, [batches]);

  const onSelectFile = useCallback((fileId) => {
    setActiveFileId(fileId);
    setActiveIdx(0);
    setReviewView("grid");
  }, []);

  const onRetryFile = useCallback((fileId) => {
    const target = batches?.flatMap(b => b.files).find(f => f.id === fileId);
    if (!target || !target.file) return;
    parseOneFile(target);
  }, [batches, parseOneFile]);

  const onRemoveActiveBatchFile = useCallback((fileId) => {
    // Abort in case still parsing
    const ctl = abortRefs.current.get(fileId);
    if (ctl) { ctl.abort(); abortRefs.current.delete(fileId); }
    setBatches(prev => {
      if (!prev) return prev;
      const next = prev.map(b => ({ ...b, files: b.files.filter(f => f.id !== fileId) })).filter(b => b.files.length > 0);
      if (next.length === 0) {
        // No files left — close the modal.
        setTimeout(() => onCancel(), 0);
        return null;
      }
      const nextActive = next.find(b => b.id === activeBatchId) || next[0];
      if (nextActive && nextActive.id !== activeBatchId) {
        setActiveBatchId(nextActive.id);
        setActiveFileId(nextActive.files[0]?.id || null);
      } else if (nextActive && activeFileId === fileId) {
        setActiveFileId(nextActive.files[0]?.id || null);
      }
      return next;
    });
  }, [activeBatchId, activeFileId, onCancel]);

  // Patch helpers that operate on the active file's drafts.
  const draft = drafts ? drafts[activeIdx] : null;
  const setActiveFileDrafts = useCallback((updater) => {
    if (!activeFile) return;
    updateFile(activeFile.id, f => ({ drafts: typeof updater === "function" ? updater(f.drafts) : updater }));
  }, [activeFile, updateFile]);
  const patchActive = (fn) => setActiveFileDrafts(arr => arr.map((d, i) => i === activeIdx ? withLegacyAliases(fn(d)) : d));
  const updateDraft = (patch) => patchActive(d => ({ ...d, ...patch }));
  const updateLane = (i, patch) => patchActive(d => ({
    ...d,
    lanes: d.lanes.map((ln, idx) => idx === i ? { ...ln, ...patch } : ln),
  }));
  const addLane = () => patchActive(d => ({
    ...d,
    lanes: [...d.lanes, {
      // Operational lane shape — withLegacyAliases below adds the legacy mirror.
      origin: "", destination: "",
      lane_cid: "", equipment_type: "", facility_id: "",
      is_origin_live_load: false, is_destination_live_unload: false,
      revenue: null, revenue_basis: "FLAT",
      fuel_surcharge: null, fuel_surcharge_basis: "BY-MILE",
      accessorial_surcharge: null, other_revenue_charges: null, static_cost: null,
      total_loaded_mileage: null, weight: null,
      number_of_pallets: null, are_pallets_required: false,
      driver_type: [],
      origin_region: "", destination_region: "", lane_volume: null,
    }],
  }));
  const removeLane = (i) => patchActive(d => ({ ...d, lanes: d.lanes.filter((_, idx) => idx !== i) }));

  // Fill-down: copy a lane's field value onto every lane below it. Triggered
  // from the small ↓ icon shown on hover in each editable grid cell.
  const fillLanesBelow = (fromIndex, field, value) => patchActive(d => ({
    ...d,
    lanes: d.lanes.map((ln, idx) => idx > fromIndex ? { ...ln, [field]: value } : ln),
  }));

  // ── Validation (active file only) ───────────────────────────────────────
  const validations = drafts ? drafts.map(validateDraft) : [];
  const invalidIndexes = validations
    .map((v, i) => ({ i, v }))
    .filter(({ v }) => !v.ok)
    .map(({ i }) => i);

  // Active-batch all-or-nothing approve: every ready file's drafts must validate.
  const activeBatchReadyFiles = activeBatch ? activeBatch.files.filter(f => f.status === "ready") : [];
  const activeBatchFailedFiles = activeBatch ? activeBatch.files.filter(f => f.status === "failed") : [];
  const activeBatchAllValid = activeBatchReadyFiles.length > 0
    && activeBatchReadyFiles.every(f => (f.drafts || []).every(d => validateDraft(d).ok));
  const activeBatchHasUnresolvedFailures = activeBatchFailedFiles.length > 0;
  const activeBatchCanApprove = activeBatchAllValid && !activeBatchHasUnresolvedFailures;
  const activeBatchDraftCount = activeBatchReadyFiles.reduce((n, f) => n + (f.drafts?.length || 0), 0);

  // First invalid file/draft in the active batch (for "Show first issue").
  const findFirstInvalidInActiveBatch = () => {
    if (!activeBatch) return null;
    for (const f of activeBatchReadyFiles) {
      for (let i = 0; i < (f.drafts?.length || 0); i++) {
        const v = validateDraft(f.drafts[i]);
        if (!v.ok) return { fileId: f.id, idx: i, missing: v.missing };
      }
    }
    return null;
  };

  const [pendingScrollField, setPendingScrollField] = useState(null);
  useEffect(() => {
    if (!pendingScrollField) return;
    const id = `cmt-field-${pendingScrollField}`;
    const tries = [0, 50, 150];
    tries.forEach(delay => setTimeout(() => {
      const el = document.getElementById(id);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        if (typeof el.focus === "function") el.focus({ preventScroll: true });
      }
    }, delay));
    setPendingScrollField(null);
  }, [pendingScrollField, activeIdx, activeFileId]);

  const showFirstIssue = () => {
    const first = findFirstInvalidInActiveBatch();
    if (!first) return;
    if (first.fileId !== activeFileId) setActiveFileId(first.fileId);
    setActiveIdx(first.idx);
    setReviewView("grid");
    setPendingScrollField(first.missing[0]);
  };

  const approveActiveBatch = () => {
    if (!activeBatch || !activeBatchCanApprove) return;
    // Strip internal-only stash fields from every draft across every ready file.
    const cleaned = activeBatchReadyFiles.flatMap(f => (f.drafts || []).map(d => {
      const { _rawRows, _originalMapping, ...rest } = d;
      return rest;
    }));
    onApprove(cleaned);
    // Drop the approved batch from state. If none remain, close the modal.
    setBatches(prev => {
      if (!prev) return prev;
      const next = prev.filter(b => b.id !== activeBatch.id);
      if (next.length === 0) {
        setTimeout(() => onCancel(), 0);
        return null;
      }
      setActiveBatchId(next[0].id);
      setActiveFileId(next[0].files[0]?.id || null);
      setActiveIdx(0);
      return next;
    });
  };

  // Aggregate progress for the parsing stage header.
  const allFiles = batches?.flatMap(b => b.files) || [];
  const parseProgress = {
    total: allFiles.length,
    ready: allFiles.filter(f => f.status === "ready").length,
    failed: allFiles.filter(f => f.status === "failed").length,
    parsing: allFiles.filter(f => f.status === "parsing").length,
    queued: allFiles.filter(f => f.status === "queued").length,
  };

  // Emit progress upward so the parent can drive the upload-icon ring and
  // toast on completion even when the modal is minimized.
  useEffect(() => {
    if (onProgress) onProgress({ stage, ...parseProgress });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, parseProgress.total, parseProgress.ready, parseProgress.failed, parseProgress.parsing, parseProgress.queued]);

  // Fire onParsingComplete exactly once when the stage transitions from
  // parsing → review (signals "ready to review" to the parent so it can
  // toast / clear the spinner if the modal is minimized).
  const prevStageRef = useRef(stage);
  useEffect(() => {
    if (prevStageRef.current === "parsing" && stage === "review" && onParsingComplete) {
      onParsingComplete({
        ready: parseProgress.ready,
        failed: parseProgress.failed,
        total: parseProgress.total,
      });
    }
    prevStageRef.current = stage;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  // Count active-batch invalids across all ready files for the approve gate message.
  const activeBatchInvalidCount = activeBatchReadyFiles.reduce(
    (n, f) => n + (f.drafts || []).filter(d => !validateDraft(d).ok).length,
    0,
  );

  const totalSelectedFiles = batches?.reduce((n, b) => n + b.files.length, 0) || 0;

  return (
    <div
      className="cmt-modal-backdrop"
      onClick={closeOrMinimize}
      style={visible ? undefined : { display: "none" }}
    >
      <div className="cmt-modal" onClick={e => e.stopPropagation()}>
        <div className="cmt-modal-head">
          <div className="cmt-modal-icon"><Icon.upload/></div>
          <div className="cmt-modal-head-text">
            <div className="cmt-modal-kicker">UPLOAD · AI-ASSISTED</div>
            <div className="cmt-modal-title">
              {stage === "review" ? "Review parsed commitments" :
               stage === "parsing" ? `Parsing ${parseProgress.total} file${parseProgress.total === 1 ? "" : "s"}` :
               stage === "inspecting" ? `Inspecting ${inspectingCount} file${inspectingCount === 1 ? "" : "s"}` :
               stage === "triage" ? `Confirm ${totalSelectedFiles} file${totalSelectedFiles === 1 ? "" : "s"} for parsing` :
               stage === "error" ? "Couldn't accept this upload" :
               "Upload commitment documents"}
            </div>
            <div className="cmt-modal-sub">
              {stage === "review" ? "Review parsed fields per batch — each batch is approved independently" :
               stage === "parsing" ? `${parseProgress.ready + parseProgress.failed} of ${parseProgress.total} done${parseProgress.failed > 0 ? ` · ${parseProgress.failed} failed` : ""}` :
               stage === "inspecting" ? "Reading headers and asking AI which sheets to use…" :
               stage === "triage" ? "Tabular files are grouped by schema. A column mapping change applies to every file in its batch." :
               stage === "error" ? errorMsg || "Couldn't proceed with these files" :
               `Drag in up to ${MAX_FILES_PER_UPLOAD} files — PDF, Word, Excel, or CSV. AI extracts the contract fields.`}
            </div>
          </div>
          {stage === "parsing" ? (
            <button
              className="cmt-modal-minimize-btn"
              onClick={closeOrMinimize}
              title="Hide this window — parsing continues in the background"
            >
              <Icon.cross/>
              <span>Close uploader — processing will continue</span>
            </button>
          ) : (
            <button
              className="cmt-icon-btn"
              onClick={closeOrMinimize}
              title={stage !== "idle" && onMinimize ? "Hide — work continues in the background" : "Close"}
              aria-label="Close"
            >
              <Icon.cross/>
            </button>
          )}
        </div>

        <div className="cmt-modal-body">
          {stage === "idle" && (
            <div
              className={"cmt-dropzone" + (dragging ? " dragging" : "")}
              onDragEnter={onDragEnter}
              onDragLeave={onDragLeave}
              onDragOver={onDragOver}
              onDrop={onDrop}
              onClick={() => fileInputRef.current && fileInputRef.current.click()}
              role="button" tabIndex={0}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.docx,.doc,.xlsx,.xls,.csv,.txt,.md"
                onChange={onFilePick}
                style={{display: "none"}}
              />
              <div className="cmt-dropzone-icon">
                <Icon.upload/>
              </div>
              <div className="cmt-dropzone-title">
                {dragging ? "Drop to parse" : "Drag contract documents here"}
              </div>
              <div className="cmt-dropzone-sub">
                or <span className="cmt-link">click to browse</span>
              </div>
              <div className="cmt-dropzone-formats">
                Up to {MAX_FILES_PER_UPLOAD} files · PDF · Word (.docx) · Excel (.xlsx, .xls) · CSV · TXT · MD
              </div>
              <div className={"cmt-dropzone-hint" + (hasApiKey ? "" : " warn")}>
                <Icon.sparkle/>
                <span>
                  {hasApiKey
                    ? "AI groups files by schema, extracts contract fields, and surfaces conflicts before save."
                    : "No API key — uploads will use the mock parser. Add VITE_ANTHROPIC_API_KEY to .env.local for real AI parsing."
                  }
                </span>
              </div>
            </div>
          )}

          {stage === "inspecting" && (
            <TriageLoading fileCount={inspectingCount}/>
          )}

          {stage === "triage" && batches && (
            <TriageView
              batches={batches}
              onConfirm={onTriageConfirm}
              onCancel={onCancel}
              onRemoveFile={onTriageRemoveFile}
              onPickSheet={onTriagePickSheet}
              onAddMoreFiles={addMoreFiles}
              addingFiles={addingFiles}
              addError={addError}
            />
          )}

          {stage === "parsing" && (
            <div className="cmt-parsing">
              <div className="cmt-parsing-anim"><Spinner/></div>
              <div className="cmt-parsing-file">
                Parsing {parseProgress.total} file{parseProgress.total === 1 ? "" : "s"} ·{" "}
                {parseProgress.ready} ready · {parseProgress.parsing} in flight · {parseProgress.queued} queued
                {parseProgress.failed > 0 ? ` · ${parseProgress.failed} failed` : ""}
              </div>
              <div className="cmt-overall-progress">
                {batches?.map(b => (
                  <div key={b.id} className="cmt-overall-progress-batch">
                    <div className="cmt-overall-progress-label">{batchTitle(b, batches.indexOf(b))}</div>
                    <div className="cmt-overall-progress-files">
                      {b.files.map(f => (
                        <span key={f.id} className={"cmt-overall-progress-dot status-" + f.status} title={`${f.name} — ${f.status}`}/>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <button className="btn btn-secondary cmt-parsing-cancel" onClick={cancelAll}>
                Cancel all
              </button>
            </div>
          )}

          {stage === "error" && (
            <div className="cmt-error">
              <Icon.warn/>
              <div className="cmt-error-title">{errorMsg || "Couldn't proceed with this upload."}</div>
              <button className="btn btn-secondary" onClick={() => { setStage("idle"); setBatches(null); setErrorMsg(null); }}>
                Try again
              </button>
            </div>
          )}

          {stage === "review" && activeBatch && (
            <>
              <BatchTabBar batches={batches} activeBatchId={activeBatchId} onSelect={onSelectBatch}/>

              <BatchConflictBanner conflict={activeBatch.conflict}/>

              {activeFile && activeFile.status === "failed" ? (
                <FailedFileTile
                  file={activeFile}
                  onRetry={onRetryFile}
                  onRemove={onRemoveActiveBatchFile}
                />
              ) : drafts && draft ? (() => {
                const mappedBy = drafts[0]?._mappedBy;
                const isTabular = mappedBy != null;
                const fallbackReason = drafts[0]?._columnMapping?.fallbackReason;
                const sqlRowsProcessed = drafts[0]?._columnMapping?.sqlRowsProcessed || 0;
                const seededFromClassification = drafts[0]?._seededFrom === "classification";
                const filesInBatch = activeBatch.files.length;
                return (<>
                  <div className={"cmt-review-banner" + (activeFile.parsedBy === "mock" ? " mock" : "")}>
                    <Icon.sparkle/>
                    <div>
                      <div className="cmt-review-banner-title">
                        {seededFromClassification
                          ? <>Seeded from <strong>passive-account classification</strong> · <strong>{drafts.length} new customer{drafts.length === 1 ? "" : "s"}</strong> · fill in contract details</>
                          : activeFile.parsedBy === "claude"
                          ? isTabular
                            ? <>
                                {mappedBy === "user-edited"
                                  ? <>Mapped <strong>by you</strong></>
                                  : mappedBy === "claude" || mappedBy === "llm-full"
                                    ? <>Mapped by <strong>AI</strong></>
                                    : <>Mapped by <strong>header heuristic</strong>{fallbackReason ? <> — {fallbackReason}</> : null}</>}
                                {sqlRowsProcessed > 0 ? <> · <strong>{sqlRowsProcessed} rows</strong> processed via SQL</> : null}
                                {" "}from <code>{draft.sourceFile}</code> · <strong>{drafts.length} contract{drafts.length === 1 ? "" : "s"}</strong>
                                {filesInBatch > 1 ? <> · file {activeBatch.files.indexOf(activeFile) + 1} of {filesInBatch} in batch</> : null}
                              </>
                            : <>Parsed by <strong>AI</strong> from <code>{draft.sourceFile}</code> · {drafts.length > 1 ? <><strong>{drafts.length} contracts</strong> · </> : null}{Math.round((draft.confidence ?? 0) * 100)}% confidence</>
                          : <>Mock-parsed from <code>{draft.sourceFile}</code>{drafts.length > 1 ? <> · <strong>{drafts.length} contracts</strong></> : null} · add <code>VITE_ANTHROPIC_API_KEY</code> to <code>.env.local</code> for real parsing</>
                        }
                      </div>
                      <div className="cmt-review-banner-sub">
                        {seededFromClassification
                          ? drafts.length > 1
                            ? <>Each chip is one passive account that needs a contract. Fill in the required fields per contract, then <strong>Approve & create</strong>.</>
                            : <>Fill in the required fields for this contract, then <strong>Approve & create</strong>.</>
                          : reviewView === "source"
                          ? <>Inline preview of the uploaded document — switch to <strong>Grid</strong> to edit values.</>
                          : filesInBatch > 1
                            ? <>Use the file chips to switch between {filesInBatch} files in this batch. A mapping change in <strong>Map fields</strong> applies to every file in the batch.</>
                            : drafts.length > 1
                              ? <>Use the contract chips to switch between {drafts.length} contracts. <strong>Approve & create</strong> writes all of them.</>
                              : <>Edit any field below — values save when you click <strong>Approve & create</strong>.</>
                        }
                      </div>
                    </div>
                  </div>

                  <FileChipBar
                    files={activeBatch.files}
                    activeFileId={activeFileId}
                    onSelect={onSelectFile}
                    onRetry={onRetryFile}
                    onRemove={onRemoveActiveBatchFile}
                  />

                  {drafts.length > 1 && (
                    <div className="cmt-bulk-switcher" role="tablist" aria-label="Contract selector">
                      {drafts.map((d, i) => {
                        const needsReview = d._mappedBy === "heuristic";
                        const v = validations[i];
                        const isInvalid = v && !v.ok;
                        const titleSuffix = [
                          needsReview ? " — heuristic mapping (review carefully)" : "",
                          isInvalid ? ` — missing: ${v.missing.map(m => REQUIRED_FIELD_LABELS[m] || m).join(", ")}` : "",
                        ].join("");
                        return (
                          <button
                            key={i}
                            role="tab"
                            aria-selected={i === activeIdx}
                            className={"cmt-bulk-chip" + (i === activeIdx ? " on" : "") + (needsReview ? " deterministic" : "") + (isInvalid ? " invalid" : "")}
                            onClick={() => setActiveIdx(i)}
                            title={`${d.customerId} · ${d.contractId}${titleSuffix}`}
                          >
                            {isInvalid && <span className="cmt-bulk-chip-dot" aria-label="Missing required fields"/>}
                            <span className="cmt-bulk-chip-num">{i + 1}</span>
                            <span className="cmt-bulk-chip-id">{d.contractId || `(contract ${i + 1})`}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="cmt-review-tabs" role="tablist" aria-label="Review view">
                    <button
                      role="tab"
                      aria-selected={reviewView === "grid"}
                      className={"cmt-review-tab" + (reviewView === "grid" ? " on" : "")}
                      onClick={() => setReviewView("grid")}
                    >
                      <Icon.grid/> Grid
                    </button>
                    <button
                      role="tab"
                      aria-selected={reviewView === "source"}
                      className={"cmt-review-tab" + (reviewView === "source" ? " on" : "")}
                      onClick={() => setReviewView("source")}
                    >
                      <Icon.search/> Source
                    </button>
                    {drafts[0]?._rawRows && drafts[0]?._columnMapping?.sourceHeaders && (
                      <button
                        role="tab"
                        aria-selected={reviewView === "fields"}
                        className={"cmt-review-tab" + (reviewView === "fields" ? " on" : "")}
                        onClick={() => setReviewView("fields")}
                        title="Override the column mapping for any source field"
                      >
                        <Icon.contract/> Map fields
                      </button>
                    )}
                    {drafts[0]?._columnMapping?.generatedSql && (
                      <button
                        role="tab"
                        aria-selected={reviewView === "sql"}
                        className={"cmt-review-tab" + (reviewView === "sql" ? " on" : "")}
                        onClick={() => setReviewView("sql")}
                        title={sqlRowsProcessed > 0
                          ? `Used DuckDB to transform ${sqlRowsProcessed} rows`
                          : "Generated SQL — would have run for files > 200 rows"}
                      >
                        <Icon.grid/> SQL
                      </button>
                    )}
                    <div style={{flex:1}}/>
                    <span className="cmt-review-tabs-meta">{activeFile?.name}</span>
                  </div>


                  {reviewView === "grid" && (
                    <GridView
                      draft={draft}
                      updateDraft={updateDraft}
                      updateLane={updateLane}
                      addLane={addLane}
                      removeLane={removeLane}
                      fillLanesBelow={fillLanesBelow}
                      validations={validations}
                      activeIdx={activeIdx}
                    />
                  )}

                  {reviewView === "source" && (
                    <SourceView file={activeFile?.file}/>
                  )}

                  {reviewView === "sql" && (
                    <SqlView mapping={drafts[0]?._columnMapping}/>
                  )}

                  {reviewView === "fields" && (
                    <MapFieldsView
                      mapping={drafts[0]?._columnMapping}
                      sampleRow={drafts[0]?._rawRows?.[0]}
                      busy={remapping}
                      onRemap={onRemap}
                    />
                  )}
                </>);
              })() : null}
            </>
          )}
        </div>

        <div className="cmt-modal-footer" style={(stage === "triage" || stage === "inspecting") ? {display: "none"} : undefined}>
          <button className="btn btn-secondary" onClick={onCancel}>Cancel</button>
          {stage === "review" && activeBatch && activeBatchHasUnresolvedFailures && (
            <div className="cmt-approve-gate">
              <span className="cmt-approve-gate-msg">
                {activeBatchFailedFiles.length === 1
                  ? "1 file failed to parse — retry or remove it before approving"
                  : `${activeBatchFailedFiles.length} files failed to parse — retry or remove before approving`}
              </span>
            </div>
          )}
          {stage === "review" && activeBatch && !activeBatchHasUnresolvedFailures && activeBatchInvalidCount > 0 && (
            <div className="cmt-approve-gate">
              <span className="cmt-approve-gate-msg">
                {activeBatchInvalidCount === 1
                  ? "1 contract has missing required fields"
                  : `${activeBatchInvalidCount} contracts have missing required fields`}
              </span>
              <button className="cmt-link-btn" onClick={showFirstIssue}>Show first issue</button>
            </div>
          )}
          <div style={{flex: 1}}/>
          {stage === "review" && activeBatch && (
            <button
              className="btn btn-primary"
              onClick={approveActiveBatch}
              disabled={!activeBatchCanApprove}
              title={activeBatchCanApprove ? "" : "Resolve issues before approving this batch"}
            >
              <Icon.check/> {batches.length > 1
                ? `Approve & create ${activeBatchDraftCount} from this batch`
                : activeBatchDraftCount > 1
                  ? `Approve & create ${activeBatchDraftCount} commitments`
                  : "Approve & create commitment"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// Build a set of upload-modal drafts pre-filled with each passive-account
// customer's identifying fields. Required fields like dates / rates / lanes
// are left empty so the existing validation gates show what still needs work.
function buildPassiveSeedDrafts(rows) {
  return rows.map(r => {
    // `contractId` on a customer row looks like "HERSHEY_0021" — the prefix is
    // the operational customer_id convention used elsewhere in the app.
    const customerId = (r.contractId || "").split("_")[0] || r.id;
    return withLegacyAliases({
      customer_id: customerId,
      customer_name: r.customerName,
      contract_id: "",
      effective_start_date: null,
      effective_end_date: null,
      volume_frequency: "monthly",
      brokerage_permission_status: "Y",
      can_reschedule: false,
      contract_volume: null,
      lanes: [],
      // The review form renders draft.parserNotes.map(...) without a guard,
      // so the seed has to provide an empty array even though we never parsed
      // anything. Same for sourceFile, which a few banner branches read.
      parserNotes: [],
      sourceFile: null,
      _seededFrom: "classification",
    });
  });
}

// ─────────────────────────────────────────────────────────────────────
// Top-level shell — coordinates list ↔ detail and the upload flow
// ─────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────
// Shared header — title + tab strip + (search/filter on Contracts) +
// upload + close. Rendered above both Command Center and Contracts views;
// the Detail view supplies its own breadcrumb header.
// ─────────────────────────────────────────────────────────────────────
function CmtPageHeader({ view, setView, search, setSearch, filterOpen, setFilterOpen, healthFilter, reviewCount = 0, onUpload, onClose, uploadProgress, uploadMinimized }) {
  const showContractsControls = view === "contracts";
  const showReviewControls = view === "needs-review";
  return (
    <div className="cmt-page-head">
      <div className="cmt-page-head-l">
        <div className="cmt-page-icon"><Icon.contract/></div>
        <div className="cmt-page-title">Commitment Manager</div>
        <nav className="cmt-tabs" role="tablist">
          <button
            role="tab"
            className={"cmt-tab" + (view === "command-center" ? " active" : "")}
            onClick={() => setView("command-center")}
          >
            Command Center
          </button>
          <button
            role="tab"
            className={"cmt-tab" + (view === "contracts" ? " active" : "")}
            onClick={() => setView("contracts")}
          >
            Contracts
          </button>
          <button
            role="tab"
            className={"cmt-tab" + (view === "needs-review" ? " active" : "")}
            onClick={() => setView("needs-review")}
          >
            Needs Review
            {reviewCount > 0 && <span className="cmt-tab-badge">{reviewCount}</span>}
          </button>
        </nav>
      </div>
      <div className="cmt-page-head-r">
        {(showContractsControls || showReviewControls) && (
          <>
            <div className="cmt-search">
              <Icon.search/>
              <input
                type="text"
                placeholder="Search customer or contract…"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
              {search && <button className="cmt-search-clear" onClick={() => setSearch("")}><Icon.cross/></button>}
            </div>
            {showContractsControls && (
              <button
                className={"cmt-icon-btn cmt-health-toggle" + (filterOpen || (healthFilter && healthFilter !== "all") ? " active" : "")}
                onClick={() => setFilterOpen(o => !o)}
                title="Filter by health"
                aria-label="Filter by health"
              >
                <Icon.filter/>
              </button>
            )}
          </>
        )}
        <UploadFab onClick={onUpload} progress={uploadProgress} isMinimized={uploadMinimized}/>
        <button className="cmt-icon-btn" onClick={onClose} title="Close" aria-label="Close"><Icon.cross/></button>
      </div>
    </div>
  );
}

function CommitmentManager({ onClose, logAction, showToast, contracts, setContracts, auditLog = [], appendAudit = () => {}, customers = [], initialPassiveSeed = null, loads = [], initialReviewCandidateId = null }) {
  const [view, setView] = useState(initialReviewCandidateId ? "needs-review" : "command-center"); // "command-center" | "contracts" | "needs-review" | "detail"
  const [selectedId, setSelectedId] = useState(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  // A session is "active" from the moment the modal first mounts until the
  // operator explicitly discards it (Cancel button) or approves every batch.
  // While active, closing the modal (X / Escape / backdrop) only hides it —
  // the parse keeps running and the upload icon shows a progress ring.
  const [uploadActive, setUploadActive] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);
  const onUploadClick = useCallback(() => {
    setUploadOpen(true);
    setUploadActive(true);
  }, []);
  const onUploadMinimize = useCallback(() => setUploadOpen(false), []);
  const onUploadSessionEnd = useCallback(() => {
    setUploadOpen(false);
    setUploadActive(false);
    setUploadProgress(null);
  }, []);
  const onUploadParsingComplete = useCallback(({ ready, failed, total }) => {
    // Only notify if the modal is minimized — otherwise the operator can see
    // the review screen directly.
    if (!uploadOpen && showToast) {
      const failTail = failed > 0 ? ` · ${failed} failed` : "";
      showToast(`Parsing complete — ${ready} of ${total} file${total === 1 ? "" : "s"} ready to review${failTail}`);
    }
  }, [uploadOpen, showToast]);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState({ key: "contractId", dir: "asc" });
  const [healthFilter, setHealthFilter] = useState("all");
  const [filterOpen, setFilterOpen] = useState(false);
  // Explicit contractId allow-list set by hero action cards that bundle a
  // specific set of contracts (e.g. "Renew 3 KIMKTN contracts expiring soon").
  // null = no override; an array narrows the contracts list to those ids.
  const [selectedContractIds, setSelectedContractIds] = useState(null);
  // Customer ID for the open Customer Insights side panel. null = closed.
  const [insightsCustomerId, setInsightsCustomerId] = useState(null);
  // Optional interaction id to focus (auto-expand + scroll-into-view) when the
  // panel opens — set by warning-marker clicks on the activity strip.
  const [insightsFocusId, setInsightsFocusId] = useState(null);
  // Needs Review tab — dismissed candidate ids (in-session) + focus target
  // for deep links from Atlas tasks + selected customer for the parent/child
  // drill-through (null = list of customers; set = detail view).
  const [dismissedCandidateIds, setDismissedCandidateIds] = useState(() => new Set());
  const [focusCandidateId, setFocusCandidateId] = useState(initialReviewCandidateId);
  const [reviewCustomerId, setReviewCustomerId] = useState(null);
  const reviewCandidates = useMemo(
    () => detectImplicitCommitments(loads, contracts)
      .filter(c => !dismissedCandidateIds.has(c.id)),
    [loads, contracts, dismissedCandidateIds]
  );
  const reviewGroups = useMemo(
    () => groupCandidatesByCustomer(reviewCandidates),
    [reviewCandidates]
  );
  const selectedReviewGroup = useMemo(
    () => reviewCustomerId ? reviewGroups.find(g => g.customerId === reviewCustomerId) || null : null,
    [reviewGroups, reviewCustomerId]
  );

  // Atlas deep-link: when an initialReviewCandidateId is supplied, resolve
  // it to its owning customer and pop the detail view automatically so the
  // operator lands directly on the lane they were nudged to review.
  useEffect(() => {
    if (!initialReviewCandidateId) return;
    const owner = reviewCandidates.find(c => c.id === initialReviewCandidateId);
    if (owner) setReviewCustomerId(owner.customerId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialReviewCandidateId]);

  // If the selected group's last lane gets dismissed (approved or rejected),
  // bounce back to the parent list automatically.
  useEffect(() => {
    if (reviewCustomerId && !selectedReviewGroup) setReviewCustomerId(null);
  }, [reviewCustomerId, selectedReviewGroup]);
  const insightsCustomerName = useMemo(
    () => customers.find(c => c.id === insightsCustomerId)?.name || insightsCustomerId,
    [customers, insightsCustomerId]
  );
  const insightsCustomerContracts = useMemo(
    () => insightsCustomerId ? contracts.filter(c => c.customerId === insightsCustomerId) : [],
    [contracts, insightsCustomerId]
  );
  const openInsights = useCallback((customerId, focusId = null) => {
    setInsightsCustomerId(customerId);
    setInsightsFocusId(focusId);
  }, []);
  const closeInsights = useCallback(() => {
    setInsightsCustomerId(null);
    setInsightsFocusId(null);
  }, []);

  // ── Tab nav helpers ─────────────────────────────────────────────────────
  // Used by the Command Center hero actions + customer roll-up — switch to
  // Contracts tab and pre-apply a health filter, contractId bundle, or search
  // by customer.
  const jumpToContracts = useCallback((preFilter, opts = {}) => {
    if (opts.contractIds?.length) {
      setSelectedContractIds(opts.contractIds);
      setHealthFilter("all");
      setSearch("");
      setView("contracts");
      return;
    }
    setSelectedContractIds(null);
    if (preFilter) {
      setHealthFilter(preFilter);
      setFilterOpen(true);
    } else {
      setHealthFilter("all");
    }
    setView("contracts");
  }, []);
  const jumpToContractsForCustomer = useCallback((customerId) => {
    setSelectedContractIds(null);
    setSearch(customerId);
    setHealthFilter("all");
    setView("contracts");
  }, []);

  // Resolve the selected contract live so inline edits show up immediately.
  const selected = useMemo(
    () => contracts.find(c => c.contractId === selectedId) || null,
    [contracts, selectedId]
  );

  // Audit entries scoped to the currently-viewed contract.
  const selectedAudit = useMemo(
    () => (selectedId ? auditLog.filter(e => e.contractId === selectedId) : []),
    [auditLog, selectedId]
  );

  // Read-current-contracts ref so edit helpers can diff before/after without
  // capturing stale closures. React 18 strict mode can call updaters twice,
  // so audit-emission must happen outside setContracts.
  const contractsRef = useRef(contracts);
  useEffect(() => { contractsRef.current = contracts; }, [contracts]);

  // When the manager opens with a passive-classification seed, jump straight
  // into the upload modal so the operator can fill in the new contracts.
  useEffect(() => {
    if (initialPassiveSeed && initialPassiveSeed.length > 0) {
      setUploadOpen(true);
      setUploadActive(true);
    }
  }, [initialPassiveSeed]);

  // Memoize so the drafts identity is stable across re-renders — otherwise
  // UploadModal's `useState(initialDrafts)` would still only run once, but
  // keeping a stable reference avoids surprises if the prop is read elsewhere.
  const seededInitialDrafts = useMemo(
    () => (initialPassiveSeed && initialPassiveSeed.length > 0 ? buildPassiveSeedDrafts(initialPassiveSeed) : null),
    [initialPassiveSeed]
  );

  const onSelectContract = (c) => {
    setSelectedId(c.contractId);
    setView("detail");
  };
  const onBack = () => {
    setView("contracts");
    setSelectedId(null);
  };

  // ── Edit helpers ────────────────────────────────────────────────────────
  // All inline edits route through these so audit entries fire consistently
  // and lastReviewedAt always updates.

  const updateContract = useCallback((contractId, patch, reasonOverride) => {
    const now = new Date().toISOString();
    const existing = contractsRef.current.find(c => c.contractId === contractId);
    if (!existing) return;

    Object.entries(patch).forEach(([field, after]) => {
      if (field === "lanes") return; // lane edits use updateLane/addLane/deleteLane
      const before = existing[field];
      if (Object.is(before, after)) return;
      const isCompleting = before == null || before === "";
      const reason = reasonOverride || (isCompleting ? "Field completed" : "Manual edit");
      appendAudit({ contractId, user: OPERATOR, field, before, after, reason, at: now });
    });

    setContracts(prev => prev.map(c =>
      c.contractId === contractId ? { ...c, ...patch, lastReviewedAt: now } : c
    ));
  }, [setContracts, appendAudit]);

  const updateLane = useCallback((contractId, laneIdx, patch) => {
    const now = new Date().toISOString();
    const existing = contractsRef.current.find(c => c.contractId === contractId);
    if (!existing) return;
    const lane = existing.lanes[laneIdx];
    if (!lane) return;

    Object.entries(patch).forEach(([field, after]) => {
      const before = lane[field];
      if (Object.is(before, after)) return;
      const isCompleting = before == null || before === "";
      const reason = isCompleting ? "Field completed" : "Manual edit";
      appendAudit({
        contractId,
        user: OPERATOR,
        field: `lane[${laneIdx}].${field}`,
        before, after, reason, at: now,
      });
    });

    setContracts(prev => prev.map(c => {
      if (c.contractId !== contractId) return c;
      const lanes = c.lanes.map((l, i) => i === laneIdx ? { ...l, ...patch } : l);
      return { ...c, lanes, lastReviewedAt: now };
    }));
  }, [setContracts, appendAudit]);

  const addLane = useCallback((contractId) => {
    const now = new Date().toISOString();
    const blankLane = {
      origin: "", originRegion: "",
      dest: "", destRegion: "",
      facilityId: "",
      committedVol: 0, volFrequency: "BY-WEEK",
      committedRate: 0, fuelSurcharge: null,
      delivered: 0, target: 0,
    };
    setContracts(prev => prev.map(c => {
      if (c.contractId !== contractId) return c;
      const lanes = [...c.lanes, blankLane];
      return { ...c, lanes, totalLanes: lanes.length, lastReviewedAt: now };
    }));
    appendAudit({
      contractId, user: OPERATOR,
      field: "lanes", before: null, after: "Lane added",
      reason: "Lane added", at: now,
    });
  }, [setContracts, appendAudit]);

  const deleteLane = useCallback((contractId, laneIdx) => {
    const now = new Date().toISOString();
    setContracts(prev => prev.map(c => {
      if (c.contractId !== contractId) return c;
      const lanes = c.lanes.filter((_, i) => i !== laneIdx);
      return { ...c, lanes, totalLanes: lanes.length, lastReviewedAt: now };
    }));
    appendAudit({
      contractId, user: OPERATOR,
      field: "lanes", before: `Lane ${laneIdx + 1}`, after: null,
      reason: "Lane removed", at: now,
    });
  }, [setContracts, appendAudit]);

  // ── Needs Review handlers ──────────────────────────────────────────────
  const dismissCandidate = useCallback((candidate) => {
    setDismissedCandidateIds(prev => {
      const next = new Set(prev);
      next.add(candidate.id);
      return next;
    });
    if (logAction) {
      logAction({
        icon: "cross",
        source: "Commitment Manager",
        title: "Rejected pattern · " + candidate.customerName,
        detail: `${candidate.origin}→${candidate.destination} · ${candidate.loadCount} loads`,
        count: 1,
      });
    }
  }, [logAction]);

  // Build a contract lane from a detected candidate. Used by both the
  // single-lane and multi-lane (bundle) approve flows.
  const candidateToLane = (candidate) => {
    const laneOrigin = candidate.originCity && candidate.originState
      ? `${candidate.originCity}, ${candidate.originState}`
      : candidate.origin;
    const laneDest = candidate.destCity && candidate.destState
      ? `${candidate.destCity}, ${candidate.destState}`
      : candidate.destination;
    const committedRate = candidate.loadCount > 0
      ? Math.round(candidate.totalRevenue / candidate.loadCount)
      : 0;
    return {
      origin: laneOrigin,
      originRegion: candidate.originRegion || "",
      dest: laneDest,
      destRegion: candidate.destinationRegion || "",
      facilityId: "",
      committedVol: candidate.loadCount,
      volFrequency: "BY-WEEK",
      committedRate,
      fuelSurcharge: null,
      delivered: 0,
      target: candidate.loadCount,
    };
  };

  const nextContractId = (customerId) => {
    const existingIds = contractsRef.current
      .filter(c => c.customerId === customerId)
      .map(c => {
        const m = /_(\d+)$/.exec(c.contractId || "");
        return m ? parseInt(m[1], 10) : 0;
      });
    const nextSeq = (existingIds.length ? Math.max(...existingIds) : 0) + 1;
    return `${customerId}_${String(nextSeq).padStart(2, "0")}`;
  };

  // Approve a set of candidates as one contract. When `candidates` has a
  // single entry → a single-lane contract; multiple → a bundled multi-lane
  // contract. Always lands the operator on the new contract's Detail view.
  const approveCandidates = useCallback((customerId, customerName, candidates, opts = {}) => {
    if (!candidates.length) return;
    const now = new Date().toISOString();
    const contractId = nextContractId(customerId);
    const lanes = candidates.map(candidateToLane);
    const totalVol = candidates.reduce((s, c) => s + c.loadCount, 0);
    const laneSummary = candidates.map(c => `${c.origin}→${c.destination}`).join(", ");

    const newContract = {
      customerId,
      contractId,
      startDate: "",
      endDate: "",
      totalLanes: lanes.length,
      totalCommittedVolume: totalVol,
      volFrequency: "BY-WEEK",
      canBroker: false,
      canReschedule: false,
      contractType: null,
      internalSource: null,
      canReallocate: null,
      equipmentType: null,
      percentAcceptanceRequired: null,
      source: candidates.length > 1 ? "detected-pattern-bundle" : "detected-pattern",
      createdAt: now,
      lastReviewedAt: now,
      progress: { delivered: 0, target: totalVol },
      lanes,
    };

    setContracts(prev => [newContract, ...prev]);
    appendAudit({
      contractId, user: OPERATOR,
      field: "_created", before: null, after: "draft",
      reason: candidates.length > 1
        ? `Approved as bundle from Needs Review (${candidates.length} lanes: ${laneSummary})`
        : `Approved from Needs Review (${laneSummary})`,
      at: now,
    });
    setDismissedCandidateIds(prev => {
      const next = new Set(prev);
      candidates.forEach(c => next.add(c.id));
      return next;
    });
    setSelectedId(contractId);
    setView("detail");
    if (logAction) {
      logAction({
        icon: "doc",
        source: "Commitment Manager",
        title: "Created commitment · " + contractId,
        detail: candidates.length > 1
          ? `${customerName} · ${candidates.length} lanes bundled from detected pattern`
          : `${customerName} · ${laneSummary} · from detected pattern`,
        count: 1,
      });
    }
    if (showToast) {
      showToast(
        candidates.length > 1
          ? `${contractId} created · ${candidates.length} lanes bundled`
          : `Commitment ${contractId} created from detected pattern`,
        1,
      );
    }
  }, [setContracts, appendAudit, logAction, showToast]);

  const approveCandidate = useCallback((candidate) => {
    approveCandidates(candidate.customerId, candidate.customerName, [candidate]);
  }, [approveCandidates]);

  const approveBundle = useCallback((group) => {
    approveCandidates(group.customerId, group.customerName, group.lanes);
  }, [approveCandidates]);

  const dismissBundle = useCallback((group) => {
    setDismissedCandidateIds(prev => {
      const next = new Set(prev);
      group.lanes.forEach(l => next.add(l.id));
      return next;
    });
    if (logAction) {
      logAction({
        icon: "cross",
        source: "Commitment Manager",
        title: `Rejected ${group.lanes.length} pattern${group.lanes.length === 1 ? "" : "s"} · ${group.customerName}`,
        detail: group.lanes.map(l => `${l.origin}→${l.destination}`).join(", "),
        count: group.lanes.length,
      });
    }
  }, [logAction]);

  const onApproveDrafts = (drafts) => {
    const now = new Date().toISOString();
    // Synthesize contract records for App state. Each record carries:
    //   • the legacy shape (customerId, contractId, etc.) so the existing
    //     list / detail views keep rendering without changes;
    //   • the strategy fields (contractType, internalSource, canReallocate,
    //     equipmentType, percentAcceptanceRequired) for health derivation;
    //   • provenance (source, createdAt, lastReviewedAt) for auditability;
    //   • a `_operational` payload — the canonical save shape produced by
    //     toOperationalRecord.
    const newContracts = drafts.map(draft => ({
      customerId: draft.customerId,
      contractId: draft.contractId,
      startDate: draft.startDate,
      endDate: draft.endDate,
      totalLanes: draft.lanes.length,
      totalCommittedVolume: draft.totalCommittedVolume,
      volFrequency: draft.volFrequency,
      canBroker: draft.canBroker,
      canReschedule: draft.canReschedule,
      contractType: draft.contractType || null,
      internalSource: draft.internalSource || null,
      canReallocate: typeof draft.canReallocate === "boolean" ? draft.canReallocate : null,
      equipmentType: draft.equipmentType || null,
      percentAcceptanceRequired: draft.percentAcceptanceRequired ?? null,
      source: "upload",
      _sourceFile: draft._sourceFile || draft.sourceFile || null,
      createdAt: now,
      lastReviewedAt: now,
      progress: { delivered: 0, target: 0 },
      lanes: draft.lanes.map(l => ({
        ...l,
        delivered: 0, target: l.committedVol,
      })),
      _operational: toOperationalRecord(draft),
    }));
    setContracts(prev => [...newContracts, ...prev]);
    // Emit a creation audit entry per contract.
    newContracts.forEach(c => {
      appendAudit({
        contractId: c.contractId, user: OPERATOR,
        field: "_created", before: null, after: "draft",
        reason: c._sourceFile ? `Created from upload (${c._sourceFile})` : "Created from upload",
        at: now,
      });
    });
    // Don't close the modal here — UploadModal calls onCancel itself once the
    // last batch is approved (it manages multi-batch progression internally).
    const n = newContracts.length;
    if (showToast) showToast(
      n === 1
        ? `Commitment ${newContracts[0].contractId} created`
        : `${n} commitments created`,
      1,
    );
    if (logAction) {
      if (n === 1) {
        const c = newContracts[0];
        logAction({
          icon: "doc",
          source: "Commitment Manager",
          title: "Created commitment · " + c.contractId,
          detail: `${c.customerId} · ${c.totalLanes} lane${c.totalLanes !== 1 ? "s" : ""} · ${c.totalCommittedVolume} ${c.volFrequency}`,
          count: 1,
        });
      } else {
        logAction({
          icon: "doc",
          source: "Commitment Manager",
          title: `Created ${n} commitments`,
          detail: newContracts.map(c => c.contractId).join(", "),
          count: n,
        });
      }
    }
  };

  // Close on ESC. Insights panel owns its own Esc listener — skip here so
  // pressing Esc with the panel open only closes the panel.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape" && !uploadOpen && !insightsCustomerId) {
        if (view === "detail") onBack();
        else if (view === "needs-review" && selectedReviewGroup) { setReviewCustomerId(null); setFocusCandidateId(null); }
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, uploadOpen, insightsCustomerId, onClose, selectedReviewGroup]);

  return (
    <div className="cmt-overlay">
      <div className="cmt-page">
        {view !== "detail" && !(view === "needs-review" && selectedReviewGroup) && (
          <>
            <CmtPageHeader
              view={view}
              setView={setView}
              search={search}
              setSearch={setSearch}
              filterOpen={filterOpen}
              setFilterOpen={setFilterOpen}
              healthFilter={healthFilter}
              reviewCount={reviewCandidates.length}
              onUpload={onUploadClick}
              onClose={onClose}
              uploadProgress={uploadProgress}
              uploadMinimized={uploadActive && !uploadOpen}
            />
            <KpiRow contracts={contracts} onJumpToContracts={jumpToContracts}/>
          </>
        )}

        {view === "command-center" && (
          <CommitmentCommandCenterView
            contracts={contracts}
            auditLog={auditLog}
            customers={customers}
            onJumpToContracts={jumpToContracts}
            onJumpToContractsForCustomer={jumpToContractsForCustomer}
            onSelectContract={onSelectContract}
            implicitCommitments={reviewCandidates}
            onJumpToReview={(customerId) => {
              setReviewCustomerId(customerId || null);
              setFocusCandidateId(null);
              setView("needs-review");
            }}
          />
        )}
        {view === "contracts" && (
          <CommitmentListView
            contracts={contracts}
            onSelectContract={onSelectContract}
            sort={sort}
            setSort={setSort}
            search={search}
            healthFilter={healthFilter}
            setHealthFilter={setHealthFilter}
            filterOpen={filterOpen}
            selectedContractIds={selectedContractIds}
            onClearSelectedContractIds={() => setSelectedContractIds(null)}
          />
        )}
        {view === "needs-review" && !selectedReviewGroup && (
          <CommitmentReviewView
            candidates={reviewCandidates}
            search={search}
            onSelectCustomer={(customerId) => setReviewCustomerId(customerId)}
            onApproveBundle={approveBundle}
            onRejectBundle={dismissBundle}
          />
        )}
        {view === "needs-review" && selectedReviewGroup && (
          <CommitmentReviewDetailView
            group={selectedReviewGroup}
            search={search}
            focusCandidateId={focusCandidateId}
            onClearFocus={() => setFocusCandidateId(null)}
            onBack={() => { setReviewCustomerId(null); setFocusCandidateId(null); }}
            onApproveLane={approveCandidate}
            onRejectLane={dismissCandidate}
            onApproveBundle={approveBundle}
            onRejectBundle={dismissBundle}
          />
        )}
        {view === "detail" && selected && (
          <CommitmentDetailView
            contract={selected}
            auditEntries={selectedAudit}
            onUpdateContract={(patch) => updateContract(selected.contractId, patch)}
            onUpdateLane={(idx, patch) => updateLane(selected.contractId, idx, patch)}
            onAddLane={() => addLane(selected.contractId)}
            onDeleteLane={(idx) => deleteLane(selected.contractId, idx)}
            onBack={onBack}
            onClose={onClose}
            onUpload={onUploadClick}
            uploadProgress={uploadProgress}
            uploadMinimized={uploadActive && !uploadOpen}
            onOpenInsights={(cid, focusId) => openInsights(cid, focusId)}
          />
        )}
      </div>

      <CustomerInsightsPanel
        customerId={insightsCustomerId}
        customerName={insightsCustomerName}
        contracts={insightsCustomerContracts}
        focusInteractionId={insightsFocusId}
        onClose={closeInsights}
      />

      {(uploadOpen || uploadActive) && (
        <UploadModal
          visible={uploadOpen}
          onMinimize={onUploadMinimize}
          onCancel={onUploadSessionEnd}
          onProgress={setUploadProgress}
          onParsingComplete={onUploadParsingComplete}
          onApprove={onApproveDrafts}
          existingContractIds={contracts.map(c => c.contractId)}
          initialDrafts={seededInitialDrafts}
        />
      )}
    </div>
  );
}

export { CommitmentManager };
