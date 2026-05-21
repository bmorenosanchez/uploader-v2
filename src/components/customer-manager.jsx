import React from "react";
import { Icon, Spinner } from "./icons.jsx";
import { CUSTOMER_DATA } from "../data/customer-data.js";
import { NETWORK_DATA } from "../data/network-data.js";
import { ConfirmModal, useHoldToConfirm } from "./confirm-modal.jsx";
import { isAllFleets } from "../data/fleets.js";
import { FleetScopeBanner } from "./fleet-scope-banner.jsx";
// ──────────────────────────────────────────────────────────────
// Customer Manager — one row per CUSTOMER, aggregating across
// their contracts. Drill into the drawer to see per-contract detail.
// ──────────────────────────────────────────────────────────────

const { useState: useStateCM, useMemo: useMemoCM, useEffect: useEffectCM } = React;

// ---- helpers ----
function ComplianceDot({ status }) {
  const map = {
    "on-track": { color: "var(--success)", label: "On-track" },
    "at-risk":  { color: "var(--warning)", label: "At risk" },
    "breach":   { color: "var(--danger)",  label: "Breach" },
    "mixed":    { color: "var(--warning)", label: "Mixed" },
    "—":        { color: "var(--text-faint)", label: "—" },
  };
  const m = map[status] || map["—"];
  return (
    <span className="cmp-dot-wrap">
      <span className="cmp-dot" style={{background: m.color}}/>
      <span style={{color:"var(--text-dim)"}}>{m.label}</span>
    </span>
  );
}

function ProgressDonut({ pct, status, size = 20 }) {
  const p = Math.max(0, Math.min(1, pct || 0));
  const r = (size - 3) / 2;
  const C = 2 * Math.PI * r;
  const color = status === "breach" ? "var(--danger)"
              : status === "at-risk" ? "var(--warning)"
              : p >= 1 ? "var(--success)"
              : "var(--primary)";
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{flex:"none"}}>
      <circle cx={size/2} cy={size/2} r={r} fill="none" stroke="var(--border)" strokeWidth="2.5"/>
      <circle
        cx={size/2} cy={size/2} r={r}
        fill="none" stroke={color} strokeWidth="2.5"
        strokeDasharray={`${C * p} ${C}`}
        strokeDashoffset={C/4}
        transform={`rotate(-90 ${size/2} ${size/2})`}
        strokeLinecap="round"
      />
      {p >= 1 && (
        <path d={`M${size*0.32} ${size*0.52} L${size*0.45} ${size*0.65} L${size*0.7} ${size*0.38}`}
              fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      )}
    </svg>
  );
}

function TenderBell({ count, muted }) {
  const color = muted || count === 0 ? "var(--text-faint)" : "var(--success)";
  return (
    <span className="tender-bell" style={{color}}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill={color}>
        {(!muted && count > 0) ? (
          <path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6V11c0-3.07-1.63-5.64-4.5-6.32V4a1.5 1.5 0 1 0-3 0v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/>
        ) : (
          <path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm8.7-3.8L6.3 4.7 5.3 5.7l3 3v2.3c0 3.07-1.6 5.6-4.3 6.3v1h13L19 19.9l1-1L20.7 18.2zM12 5a1.5 1.5 0 0 1 1.5 1.5v.2c2.9.7 4.5 3.2 4.5 6.3v4.6L9 7.6V6.5A1.5 1.5 0 0 1 10.5 5h1.5z"/>
        )}
      </svg>
      <span className="tender-count">{count}</span>
    </span>
  );
}

// Build customer-level aggregate from its contracts
function aggregateCustomer(contracts) {
  const totalTarget    = contracts.reduce((s,c) => s + c.target, 0);
  const totalDelivered = contracts.reduce((s,c) => s + c.delivered, 0);
  const totalTenders   = contracts.reduce((s,c) => s + c.tenders, 0);
  const totalRevenueMTD= contracts.reduce((s,c) => s + c.revenueMTD, 0);
  const totalLanes     = contracts.reduce((s,c) => s + c.lanes.length, 0);

  // Worst compliance wins
  const rank = { "breach": 3, "at-risk": 2, "on-track": 1, "—": 0 };
  let worst = "—";
  contracts.forEach(c => { if (rank[c.compliance] > rank[worst]) worst = c.compliance; });

  // Source type: if all same, use it; else "Mixed"
  const sourceTypes = new Set(contracts.map(c => c.sourceType));
  const sourceType = sourceTypes.size === 1 ? [...sourceTypes][0] : "Mixed";

  // Weighted on-time by target; if no targets, simple mean
  const weighted = contracts.reduce((s, c) => s + c.onTime * Math.max(1, c.target), 0);
  const weight   = contracts.reduce((s, c) => s + Math.max(1, c.target), 0);
  const onTime = Math.round(weighted / Math.max(1, weight));

  // Earliest contract end (in days) — soonest expiring
  const soonestDaysLeft = Math.min(...contracts.map(c => c.daysLeft));

  return {
    totalTarget, totalDelivered, totalTenders, totalRevenueMTD, totalLanes,
    deliveredPct: totalTarget > 0 ? totalDelivered / totalTarget : 0,
    compliance: worst,
    sourceType,
    onTime,
    soonestDaysLeft,
  };
}

// Sparkline: dashed expected line (full 0→1 commitment cycle) + gradient actual
// line that ends at `todayX` partway across, with a dot showing "you are here".
// Both axes are normalized 0..1 — x is the fraction of the commitment period
// elapsed, y is the fraction of total commitment fulfilled. Per-point color
// shifts ahead (success) → mild behind (warning) → behind (danger).
function ProgressSparkline({ timeline }) {
  const gradId = React.useId();
  if (!timeline || !timeline.points || timeline.points.length < 2) return null;
  const { points } = timeline;
  const W = 220, H = 100, P = 6;
  const xAt = (pct) => P + Math.max(0, Math.min(1, pct)) * (W - 2 * P);
  const yAt = (pct) => (H - P) - Math.max(0, Math.min(1, pct)) * (H - 2 * P);
  // Variance relative to the ideal y=x diagonal at the same x.
  const colorFor = (p) => {
    const v = p.y - p.x;
    if (v >= 0) return "var(--success)";
    if (v > -0.04) return "var(--warning)";
    return "var(--danger)";
  };
  const expPath = `M${xAt(0).toFixed(1)},${yAt(0).toFixed(1)} L${xAt(1).toFixed(1)},${yAt(1).toFixed(1)}`;
  const actPath = points.map((p, i) => `${i === 0 ? "M" : "L"}${xAt(p.x).toFixed(1)},${yAt(p.y).toFixed(1)}`).join("");
  const last = points[points.length - 1];
  const gradX1 = xAt(points[0].x);
  const gradX2 = xAt(last.x);
  return (
    <svg
      className="cm-kpi-spark"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} gradientUnits="userSpaceOnUse" x1={gradX1} x2={gradX2} y1="0" y2="0">
          {points.map((p, i) => (
            <stop key={i} offset={`${((i / (points.length - 1)) * 100).toFixed(2)}%`} stopColor={colorFor(p)} />
          ))}
        </linearGradient>
      </defs>
      <path d={expPath} fill="none" stroke="var(--border-strong)" strokeWidth="1.25" strokeDasharray="3 3" opacity="0.7" vectorEffect="non-scaling-stroke" />
      <path d={actPath} fill="none" stroke={`url(#${gradId})`} strokeWidth="2.25" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <circle cx={xAt(last.x)} cy={yAt(last.y)} r="3.25" fill="var(--surface)" stroke={colorFor(last)} strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ---- KPI band ----
function KPIBand({ custCount, meta, onFilter, activeFilter, coverageRiskCount }) {
  const tl = meta.progressTimeline;
  const lastPoint = tl && tl.points.length > 0 ? tl.points[tl.points.length - 1] : null;
  // Variance in loads: (actual_y - expected_y_at_same_x) * totalTarget, where
  // expected on the diagonal at x = todayX is just todayX itself.
  const variance = lastPoint ? (lastPoint.y - lastPoint.x) * meta.totalTarget : 0;
  const items = [
    {
      id: "customers",
      label: "Customers",
      value: custCount,
      detail: `${meta.totalContracts} contracts`,
      icon: "users",
      tone: "neutral",
    },
    {
      id: "tenders",
      label: "Active EDI tenders",
      value: meta.activeTenders,
      detail: "awaiting acceptance",
      icon: "edi",
      tone: "accent",
    },
    {
      id: "coverage-risk",
      label: "Committed tenders at risk for coverage",
      value: coverageRiskCount,
      detail: coverageRiskCount > 0
        ? "within contract · no coverage at origin"
        : "all origins have coverage",
      icon: "shield",
      tone: coverageRiskCount > 0 ? "warning" : "success",
    },
    {
      id: "delivered",
      label: "Commitment progress",
      value: `${Math.round((meta.totalDelivered / Math.max(1,meta.totalTarget)) * 100)}%`,
      detail: `${meta.totalDelivered} of ${meta.totalTarget} loads`,
      icon: "trend",
      tone: "neutral",
      chart: true,
      variance,
    },
  ];
  return (
    <div className="cm-kpi-band">
      {items.map(k => {
        const I = Icon[k.icon] || Icon.dot;
        const active = activeFilter === k.id;
        const clickable = k.id === "tenders" || k.id === "coverage-risk";
        const ahead = k.variance >= 0;
        return (
          <button
            key={k.id}
            className={"cm-kpi" + (active ? " active" : "") + (clickable ? " clickable" : "") + (k.chart ? " with-chart" : "")}
            onClick={() => clickable && onFilter(active ? null : k.id)}
            disabled={!clickable}
          >
            <div className={`cm-kpi-icon tone-${k.tone}`}><I/></div>
            <div className="cm-kpi-body">
              <div className="cm-kpi-label">{k.label}</div>
              <div className="cm-kpi-value">{k.value}</div>
              <div className="cm-kpi-detail">
                <span>{k.detail}</span>
                {k.chart && Math.abs(k.variance) >= 1 && (
                  <span className={"cm-kpi-chip " + (ahead ? "ahead" : "behind")}>
                    {ahead ? "▲" : "▼"} {Math.abs(Math.round(k.variance))} {ahead ? "ahead" : "behind"}
                  </span>
                )}
              </div>
            </div>
            {k.chart && (
              <div className="cm-kpi-chart">
                <ProgressSparkline timeline={meta.progressTimeline} />
              </div>
            )}
            {clickable && <div className="cm-kpi-filter">{active ? "Clear" : "Filter"}</div>}
          </button>
        );
      })}
    </div>
  );
}

// Map customer-data region strings to network-data region IDs.
// Customer data uses friendly names like "Chicago"; the network solver
// keyed every region-day by its compact code ("CHICAGO", "NE-C", …) so
// the two datasets need a translation layer to cross-reference capacity.
const CUSTOMER_TO_NETWORK_REGION = {
  "Nebraska Central": "NE-C",
  "Chicago": "CHICAGO",
  "Pennsylvania Central": "PA-C",
  "Nebraska East": "NE-E",
  "West": "WEST",
  "South Jersey": "NJ-S/PA-SE/DE",
  "Florida": "FL",
  "Georgia North": "GA-N",
  "Memphis": "TN/AL-N/MS-N",
  "Ohio": "OH",
  "Texas North": "TX-N",
  "California South": "WEST",
};

// Evaluate whether the network can cover this tender's pickup.
// Returns { coverage: "ok" | "tight" | "gap" | "unknown", reason, regionId, regionName, day }
// - "gap"   → origin region-day has a deficit and no procurement agent launched;
//             accepting adds pressure to something that isn't already being solved.
// - "tight" → origin region-day has a deficit but a procurement agent is already
//             working the cell — it will consume spot capacity we expect to win.
// - "ok"    → region-day is on plan or in surplus; accepting is safe.
// `launched` is the app's Map<"regionId:dayIdx", ts>; pass null if unavailable.
function evaluateNetworkRisk(tender, launched) {
  const net = NETWORK_DATA;
  const regionId = CUSTOMER_TO_NETWORK_REGION[tender.origin];
  if (!regionId || !net.cells[regionId]) {
    return { coverage: "unknown", reason: "Origin not in covered network", regionId: null, regionName: tender.origin, day: null };
  }
  const dayIdx = Math.max(0, Math.min((net.days.length - 1), tender.pickupDay || 0));
  const day = net.days[dayIdx];
  const cell = net.cells[regionId][dayIdx];
  const region = net.regions.find(r => r.id === regionId);
  const regionName = region ? region.name : regionId;

  const diff = cell.target - cell.balance;
  const short = Math.max(0, diff);
  const surplus = Math.max(0, -diff);
  const committed = Math.min(cell.customerLoadsIncoming || 0, short);
  const toProcure = Math.max(0, short - committed);

  const agentLaunched = launched && launched.has(regionId + ":" + dayIdx);

  if (toProcure > 0 && !agentLaunched) {
    return {
      coverage: "gap",
      reason: `${regionName} on ${day.label} is short ${toProcure} load${toProcure !== 1 ? "s" : ""} — no procurement agent working it`,
      regionId, regionName, day, dayIdx, toProcure, surplus,
    };
  }
  if (toProcure > 0 && agentLaunched) {
    return {
      coverage: "tight",
      reason: `${regionName} on ${day.label} is short ${toProcure} — procurement agent already securing capacity`,
      regionId, regionName, day, dayIdx, toProcure, surplus,
    };
  }
  if (surplus > 0) {
    return {
      coverage: "ok",
      reason: `${regionName} on ${day.label} has +${surplus} surplus driver${surplus !== 1 ? "s" : ""}`,
      regionId, regionName, day, dayIdx, toProcure: 0, surplus,
    };
  }
  return {
    coverage: "ok",
    reason: `${regionName} on ${day.label} is on plan`,
    regionId, regionName, day, dayIdx, toProcure: 0, surplus: 0,
  };
}

// Bucket a pending tender into one of three outcomes — this drives the
// accept-all workflow so the user sees why each tender is being accepted.
//   recommended     → within contract + network can cover → safe auto-accept
//   commitment-risk → within contract BUT origin region-day has a coverage
//                     gap (no surplus, no agent). Accepting is still the
//                     right call for committed contracts, but it must be
//                     flagged because the network can't currently cover.
//   review          → outside contract OR low fit → manual review required
// Every within-contract tender lands in recommended or commitment-risk —
// there is no silent middle bucket.
function classifyTender(tender, contract, fit, risk) {
  if (!fit.withinContract || fit.fit === "low") return "review";
  if (risk.coverage === "gap") return "commitment-risk";
  return "recommended";
}

// Coverage chip — tiny pill rendered next to the "Within/Outside contract"
// chip so reviewers can see, at a glance, whether the origin region-day
// has capacity today.
function CoverageChip({ risk, compact }) {
  if (!risk || risk.coverage === "unknown") return null;
  const map = {
    ok:    { cls: "cov-ok",    icon: "check", label: compact ? "Network ready"     : "Coverage ready"        },
    tight: { cls: "cov-tight", icon: "clock", label: compact ? "Tight — agent on"  : "Tight — agent working" },
    gap:   { cls: "cov-gap",   icon: "warn",  label: compact ? "Coverage gap"      : "Coverage gap"          },
  };
  const m = map[risk.coverage];
  if (!m) return null;
  const IconC = Icon[m.icon] || Icon.info;
  return (
    <span className={"cm-coverage-chip " + m.cls} title={risk.reason}>
      <IconC/>
      {m.label}
    </span>
  );
}

// Evaluate how well a tender fits the contract.
// Returns: { fit: "high" | "mid" | "low", rateDiffPct, bestLaneRate, withinContract }
function evaluateTenderFit(t, contract) {
  // Best matching lane: same O/D if possible, else cheapest-miles match
  const oDmatch = contract.lanes.find(l => l.origin === t.origin && l.destination === t.destination);
  const best = oDmatch || contract.lanes[0];
  const bestRate = best ? best.rate : t.rate;
  const rateDiffPct = ((t.rate - bestRate) / Math.max(1, bestRate)) * 100;
  // Within contract parameters: rate within ±7% AND matchScore >= 70
  const rateOK = Math.abs(rateDiffPct) <= 7;
  const withinContract = rateOK && t.matchScore >= 70;
  let fit;
  if (t.matchScore >= 85 && rateOK) fit = "high";
  else if (t.matchScore < 70 || Math.abs(rateDiffPct) > 12) fit = "low";
  else fit = "mid";
  return { fit, rateDiffPct, bestLaneRate: bestRate, withinContract };
}

// ---- Per-contract block (inside drawer) ----
function ContractBlock({ contract, acceptedTenders, rejectedTenders, onAcceptTenders, onRejectTender, expandSignal, launched }) {
  const pct = Math.round((contract.deliveredPct || 0) * 100);
  const pendingTenders = contract.tenderList.filter(t => !acceptedTenders.has(t.id) && !rejectedTenders.has(t.id));
  // Auto-accept = high fit AND network coverage is OK or tight (agent working)
  // Coverage gaps require user review even if contract says yes.
  const autoAcceptIds = pendingTenders
    .filter(t => {
      const fit = evaluateTenderFit(t, contract);
      const risk = evaluateNetworkRisk(t, launched);
      return classifyTender(t, contract, fit, risk) === "recommended";
    })
    .map(t => t.id);
  // Committed tenders that must be accepted but have a coverage gap — these
  // get a visible secondary action so the operator can bulk-accept with an
  // informed eye.
  const commitmentAtRiskIds = pendingTenders
    .filter(t => {
      const fit = evaluateTenderFit(t, contract);
      const risk = evaluateNetworkRisk(t, launched);
      return classifyTender(t, contract, fit, risk) === "commitment-risk";
    })
    .map(t => t.id);
  const allAccepted = contract.tenders > 0 && pendingTenders.length === 0;
  const [expanded, setExpanded] = React.useState(true);
  const [lanesExpanded, setLanesExpanded] = React.useState(true);
  React.useEffect(() => {
    if (expandSignal && expandSignal.ts) {
      setExpanded(expandSignal.value);
      setLanesExpanded(expandSignal.value);
    }
  }, [expandSignal]);
  return (
    <div className={"cm-contract-block" + (expanded ? "" : " collapsed")}>
      <div
        className="cm-cb-head cm-cb-head-clickable"
        onClick={() => setExpanded(v => !v)}
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        title={expanded ? "Collapse contract" : "Expand contract"}
      >
        <div className="cm-cb-head-l">
          <button
            className="cm-cb-chevron"
            onClick={(e) => { e.stopPropagation(); setExpanded(v => !v); }}
            aria-label={expanded ? "Collapse contract" : "Expand contract"}
            tabIndex={-1}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"
                 style={{transform: expanded ? "rotate(90deg)" : "rotate(0deg)", transition: "transform 180ms ease"}}>
              <path d="M9 6l6 6-6 6z"/>
            </svg>
          </button>
          <code className="cm-contract">{contract.contractId}</code>
          <span className={"cm-cb-source " + (contract.sourceType === "Committed" ? "committed" : "non-committed")}>
            {contract.sourceType === "Committed" ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="var(--primary)"><circle cx="12" cy="12" r="10"/><path fill="white" d="M9.5 16.2L5.3 12l1.4-1.4L9.5 13.4l8-8L18.9 6.8z"/></svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--text-mute)" strokeWidth="1.5"><circle cx="12" cy="12" r="10"/><path d="M5 5l14 14" strokeLinecap="round"/></svg>
            )}
            {contract.sourceType}
          </span>
          <ComplianceDot status={contract.compliance}/>
          <span className="cm-cb-meta">{contract.contractEnd}</span>
        </div>
        <div className="cm-cb-head-r">
          {contract.target > 0 && (
            <>
              <ProgressDonut pct={contract.deliveredPct} status={contract.compliance}/>
              <span className="cm-cb-pct"><b>{pct}%</b> <span>{contract.delivered}/{contract.target}</span></span>
            </>
          )}
          {!expanded && pendingTenders.length > 0 && (
            <span className="cm-cb-collapsed-tag" title={`${pendingTenders.length} pending EDI tender${pendingTenders.length!==1?"s":""}`}>
              <Icon.bell/> {pendingTenders.length} pending
            </span>
          )}
          {!expanded && (
            <span className="cm-cb-collapsed-sub">
              {contract.lanes.length} lane{contract.lanes.length!==1?"s":""}
            </span>
          )}
        </div>
      </div>

      {expanded && (<>

      {/* Mini burnup bar for committed */}
      {contract.target > 0 && (
        <div className="cm-cb-burn">
          <div className="cm-burn-bar" style={{height: 8}}>
            <div
              className={"cm-burn-fill status-" + contract.compliance}
              style={{width: `${Math.min(100, pct)}%`}}
            />
            <div
              className="cm-burn-expected"
              style={{left: `${Math.min(100, Math.max(0, (30 - contract.daysLeft)/30 * 100))}%`}}
            />
          </div>
        </div>
      )}

      {/* Lanes */}
      <div className={"cm-cb-lanes" + (lanesExpanded ? "" : " collapsed")}>
        <button
          type="button"
          className="cm-cb-label cm-cb-label-toggle"
          onClick={() => setLanesExpanded(v => !v)}
          aria-expanded={lanesExpanded}
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"
               style={{transform: lanesExpanded ? "rotate(90deg)" : "rotate(0deg)", transition: "transform 180ms ease"}}>
            <path d="M9 6l6 6-6 6z"/>
          </svg>
          Lanes · {contract.lanes.length}
        </button>
        {lanesExpanded && contract.lanes.map((l, i) => (
          <div key={i} className="cm-lane compact">
            <div className="cm-lane-od">
              <span className="cm-lane-or">{l.origin}</span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style={{color:"var(--text-mute)"}}>
                <path d="M8 5v14l11-7z"/>
              </svg>
              <span className="cm-lane-dest">{l.destination}</span>
            </div>
            <div className="cm-lane-stats">
              <span className="cm-lane-rate">${l.rate.toLocaleString()}</span>
              <span className="cm-lane-sep">·</span>
              <span>{l.miles.toLocaleString()} mi</span>
              <span className="cm-lane-sep">·</span>
              <span>{l.weeklyVolume}/wk</span>
            </div>
          </div>
        ))}
      </div>

      {/* Tenders */}
      {contract.tenderList.length > 0 && (
        <div className="cm-cb-tenders">
          <div className="cm-cb-tenders-head">
            <div className="cm-cb-label">EDI tenders · {contract.tenderList.length} <span style={{color:"var(--text-mute)", fontWeight:400}}>
              {allAccepted ? "(resolved)" : `(${pendingTenders.length} pending)`}
            </span></div>
            <div className="cm-cb-tender-actions">
              {autoAcceptIds.length > 1 && (
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => onAcceptTenders(autoAcceptIds, contract)}
                  title="Accept all high-match tenders that fit contract parameters AND have network coverage"
                >
                  <Icon.check/> Accept {autoAcceptIds.length} recommended
                </button>
              )}
              {commitmentAtRiskIds.length > 0 && (
                <button
                  className="btn btn-warning btn-sm"
                  onClick={() => onAcceptTenders(commitmentAtRiskIds, contract)}
                  title="These loads must be accepted to honor the contract, but the origin region-day has no coverage. Accepting will log a coverage-gap warning."
                >
                  <Icon.warn/> {commitmentAtRiskIds.length} at risk
                </button>
              )}
            </div>
          </div>
          <div className="cm-tender-list">
            {contract.tenderList.map(t => {
              const accepted = acceptedTenders.has(t.id);
              const rejected = rejectedTenders.has(t.id);
              const fit = evaluateTenderFit(t, contract);
              const risk = evaluateNetworkRisk(t, launched);
              const cls = classifyTender(t, contract, fit, risk);
              const resolved = accepted || rejected;
              // Accept is the primary action when the row is auto-recommendable
              // OR when the contract commitment requires it (flagged at-risk).
              const acceptPrimary = cls === "recommended";
              const acceptAtRisk  = cls === "commitment-risk";
              const rejectPrimary = fit.fit === "low";
              return (
                <div key={t.id} className={
                  "cm-tender fit-" + fit.fit +
                  " cls-" + cls +
                  (accepted ? " accepted" : rejected ? " rejected" : "")
                }>
                  <div className="cm-tender-left">
                    <div className="cm-tender-id">
                      <code>{t.id}</code>
                      <span className={
                        "cm-match-tag " +
                        (t.matchScore >= 85 ? "high" : t.matchScore >= 70 ? "mid" : "low")
                      }>
                        {t.matchScore >= 85 ? "High" : t.matchScore >= 70 ? "Mid" : "Low"} match {t.matchScore}%
                      </span>
                      {fit.withinContract ? (
                        <span className="cm-fit-tag in">
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M9 16.2L5 12l-1.4 1.4L9 19l12-12-1.4-1.4z"/></svg>
                          Within contract
                        </span>
                      ) : (
                        <span className="cm-fit-tag out">
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>
                          Outside contract
                        </span>
                      )}
                      <CoverageChip risk={risk} compact/>
                      {cls === "recommended" && (
                        <span className="cm-outcome-badge rec" title="System recommends accepting — within contract and network coverage ready">
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l1.8 5.4 5.4 1.8-5.4 1.8L12 16.4l-1.8-5.4L4.8 9.2l5.4-1.8z"/></svg>
                          Recommended
                        </span>
                      )}
                      {cls === "commitment-risk" && (
                        <span className="cm-outcome-badge at-risk" title="Within contract but origin region-day has no coverage — accepting is required by commitment but flagged for dispatch">
                          <Icon.warn/>
                          Accept with risk
                        </span>
                      )}
                    </div>
                    <div className="cm-tender-od">
                      {t.origin} → {t.destination}
                      <span className="cm-tender-meta"> · {t.equipment} · {(t.weight/1000).toFixed(0)}k lb · {t.miles}mi</span>
                    </div>
                    <div className="cm-tender-foot">
                      Pickup {t.pickupDay===0?"today":t.pickupDay===1?"tomorrow":`in ${t.pickupDay} days`}
                      <span className="cm-tender-sep">·</span>
                      Received {t.receivedMinsAgo < 60 ? `${t.receivedMinsAgo}m` : `${Math.floor(t.receivedMinsAgo/60)}h`} ago
                      {contract.lanes.length > 0 && (
                        <>
                          <span className="cm-tender-sep">·</span>
                          <span className={Math.abs(fit.rateDiffPct) <= 3 ? "" : Math.abs(fit.rateDiffPct) <= 7 ? "rate-warn" : "rate-bad"}>
                            {fit.rateDiffPct === 0 ? "at contract rate" :
                             fit.rateDiffPct > 0 ? `+${fit.rateDiffPct.toFixed(1)}% vs. contract` :
                             `${fit.rateDiffPct.toFixed(1)}% vs. contract`}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="cm-tender-right">
                    <div className="cm-tender-rate">${t.rate.toLocaleString()}</div>
                    {accepted ? (
                      <div className="cm-tender-accepted"><Icon.check/> Accepted</div>
                    ) : rejected ? (
                      <div className="cm-tender-rejected">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M19 6.4L17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>
                        Rejected
                      </div>
                    ) : (
                      <div className="cm-tender-actions">
                        <button
                          className={
                            acceptPrimary ? "btn btn-success btn-sm"
                            : acceptAtRisk ? "btn btn-warning btn-sm"
                            : "btn btn-ghost btn-sm"
                          }
                          onClick={() => onAcceptTenders([t.id], contract)}
                          title={
                            acceptPrimary ? "Recommended — high match within contract · network coverage ready"
                            : acceptAtRisk ? "Required by commitment — but origin region has no coverage. Accepting logs a coverage-gap flag."
                            : "Accept tender"
                          }
                        >
                          <Icon.check/> Accept{acceptAtRisk ? " at risk" : ""}
                        </button>
                        <button
                          className={rejectPrimary ? "btn btn-danger btn-sm" : "btn btn-ghost btn-sm"}
                          onClick={() => onRejectTender(t.id, contract)}
                          title={rejectPrimary ? "Recommended — low match or outside contract" : "Reject tender"}
                        >
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M19 6.4L17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      </>)}
    </div>
  );
}

// ---- Contracts section with expand/collapse-all toggle ----
function CMContractsSection({ customer, acceptedTenders, rejectedTenders, onAcceptTenders, onRejectTender, launched }) {
  const [expandSignal, setExpandSignal] = React.useState(null);
  const setAll = (value) => setExpandSignal({ ts: Date.now(), value });
  return (
    <div className="cm-section">
      <div className="cm-section-head">
        <div style={{display:"flex", alignItems:"center", gap:10, flexWrap:"wrap"}}>
          <h4>Contracts</h4>
          <span className="cm-section-sub">{customer.contracts.length} contract{customer.contracts.length!==1?"s":""} with {customer.name}</span>
        </div>
        <div className="cm-section-actions">
          <button className="btn btn-ghost btn-sm" onClick={() => setAll(true)} title="Expand all contracts">Expand all</button>
          <button className="btn btn-ghost btn-sm" onClick={() => setAll(false)} title="Collapse all contracts">Collapse all</button>
        </div>
      </div>
      <div className="cm-contract-stack">
        {customer.contracts.map(c => (
          <ContractBlock
            key={c.id}
            contract={c}
            acceptedTenders={acceptedTenders}
            rejectedTenders={rejectedTenders}
            onAcceptTenders={onAcceptTenders}
            onRejectTender={onRejectTender}
            expandSignal={expandSignal}
            launched={launched}
          />
        ))}
      </div>
    </div>
  );
}

// ---- Detail Drawer (customer-level, listing contracts) ----
function CMDetailDrawer({ customer, onClose, onAcceptTenders, onRejectTender, acceptedTenders, rejectedTenders, launched }) {
  if (!customer) return null;
  const agg = customer.agg;
  const pct = Math.round((agg.deliveredPct || 0) * 100);
  const cmpLabel = {
    "on-track": "On-track", "at-risk": "At risk", "breach": "Breach",
    "mixed": "Mixed", "—": "Non-committed"
  }[agg.compliance] || "—";

  return (
    <div className="cm-drawer-wrap" onClick={onClose}>
      <div className="cm-drawer" onClick={e => e.stopPropagation()}>
        <div className="cm-drawer-head">
          <div className="cm-drawer-title-wrap">
            <div className="cm-drawer-brand">
              <span className="cm-brand-mark">{customer.name.slice(0,2).toUpperCase()}</span>
            </div>
            <div>
              <div className="cm-drawer-customer">{customer.name}
                <span className="cm-drawer-tier"> · {customer.tier}</span>
              </div>
              <div className="cm-drawer-sub">
                {customer.industry} · {customer.contracts.length} contract{customer.contracts.length!==1?"s":""} · {agg.totalLanes} lane{agg.totalLanes!==1?"s":""}
              </div>
            </div>
          </div>
          <button className="cm-drawer-close" onClick={onClose} title="Close"><Icon.cross/></button>
        </div>

        <div className="cm-drawer-body">
          {/* Aggregate summary strip */}
          <div className="cm-drawer-summary">
            <div className="cm-summary-cell">
              <div className="cm-summary-label">Commitment</div>
              <div className="cm-summary-value">
                {agg.totalTarget > 0 ? `${agg.totalDelivered} / ${agg.totalTarget}` : "—"}
                {agg.totalTarget > 0 && <span className="cm-summary-unit">loads</span>}
              </div>
              <div className={"cm-summary-sub status-" + agg.compliance}>
                <span className="cmp-dot" style={{background:
                  agg.compliance==="on-track"?"var(--success)":
                  agg.compliance==="at-risk"?"var(--warning)":
                  agg.compliance==="breach"?"var(--danger)":
                  agg.compliance==="mixed"?"var(--warning)":
                  "var(--text-faint)"}}/>
                {cmpLabel}
              </div>
            </div>
            <div className="cm-summary-cell">
              <div className="cm-summary-label">On-time performance</div>
              <div className="cm-summary-value">{agg.onTime}<span className="cm-summary-unit">%</span></div>
              <div className="cm-summary-sub">Weighted across contracts</div>
            </div>
            <div className="cm-summary-cell">
              <div className="cm-summary-label">Revenue MTD</div>
              <div className="cm-summary-value">${(agg.totalRevenueMTD/1000).toFixed(1)}<span className="cm-summary-unit">k</span></div>
              <div className="cm-summary-sub">{agg.totalLanes} active lane{agg.totalLanes!==1?"s":""}</div>
            </div>
            <div className="cm-summary-cell">
              <div className="cm-summary-label">Pending EDI tenders</div>
              <div className="cm-summary-value" style={{color: agg.totalTenders>0 ? "var(--success)":"var(--text-faint)"}}>{agg.totalTenders}</div>
              <div className="cm-summary-sub">Across {customer.contracts.length} contract{customer.contracts.length!==1?"s":""}</div>
            </div>
          </div>

          {/* Per-contract blocks */}
          <CMContractsSection
            customer={customer}
            acceptedTenders={acceptedTenders}
            rejectedTenders={rejectedTenders}
            onAcceptTenders={onAcceptTenders}
            onRejectTender={onRejectTender}
            launched={launched}
          />
        </div>
      </div>
    </div>
  );
}

// ---- Accept confirmation modal (customer-level bulk) ----
function AcceptModal({ selectedCustomers, onClose, onConfirm, recommendedLoads, atRiskLoads, onOpenProcurement, mode }) {
  // Two modes:
  //   mode === "customers" (default): selectedCustomers provided — per-customer bulk accept
  //   mode === "at-risk-bulk":        review the coverage-gap bucket before committing
  const isAtRiskBulk = mode === "at-risk-bulk";
  if (!isAtRiskBulk && (!selectedCustomers || selectedCustomers.length === 0)) return null;
  if (isAtRiskBulk && (!atRiskLoads || atRiskLoads.length === 0)) return null;

  // Compute per-customer tender breakdowns by classification.
  // For the customer-bulk mode we enrich each customer with tender counts
  // per bucket using the pre-classified allLoads list so the reviewer can
  // see at a glance which of their selected customers have coverage risk.
  const recommendedByCustomer = new Map();
  const atRiskByCustomer      = new Map();
  const reviewByCustomer      = new Map();
  (recommendedLoads || []).forEach(L => {
    recommendedByCustomer.set(L.customer.key, (recommendedByCustomer.get(L.customer.key) || 0) + 1);
  });
  (atRiskLoads || []).forEach(L => {
    atRiskByCustomer.set(L.customer.key, (atRiskByCustomer.get(L.customer.key) || 0) + 1);
  });

  // Summarize at-risk loads by origin region for the bulk view
  const riskByRegion = new Map();
  (atRiskLoads || []).forEach(L => {
    const k = (L.risk.regionName || L.tender.origin) + " · " + (L.risk.day ? L.risk.day.label : "?");
    const entry = riskByRegion.get(k) || { key: k, count: 0, region: L.risk.regionId, day: L.risk.day, regionName: L.risk.regionName };
    entry.count++;
    riskByRegion.set(k, entry);
  });
  const riskRegionList = [...riskByRegion.values()].sort((a, b) => b.count - a.count);

  const totalLoads = isAtRiskBulk
    ? atRiskLoads.length
    : selectedCustomers.reduce((s, c) => s + c.agg.totalTenders, 0);
  const totalContracts = isAtRiskBulk ? 0 : selectedCustomers.reduce((s, c) => s + c.contracts.length, 0);

  return (
    <div className="cm-modal-scrim" onClick={onClose}>
      <div className="cm-modal" onClick={e=>e.stopPropagation()}>
        <div className="cm-modal-head">
          <div>
            <div className="cm-modal-title">
              {isAtRiskBulk
                ? "Accept at-risk committed loads"
                : "Confirm loads to accept"}
            </div>
            <div className="cm-modal-sub">
              {isAtRiskBulk
                ? `${atRiskLoads.length} load${atRiskLoads.length!==1?"s":""} required by commitment · origin regions lack coverage`
                : `${totalLoads} load${totalLoads!==1?"s":""} across ${selectedCustomers.length} customer${selectedCustomers.length!==1?"s":""} · ${totalContracts} contract${totalContracts!==1?"s":""}`}
            </div>
          </div>
          <button className="cm-drawer-close" onClick={onClose}><Icon.cross/></button>
        </div>

        <div className="cm-modal-body">
          {/* Legend banner — always present to set expectations */}
          <div className="cm-modal-legend">
            <div className="cm-modal-legend-row">
              <span className="cm-coverage-chip cov-ok"><Icon.check/>Coverage ready</span>
              <span className="cm-modal-legend-txt">within contract AND origin has capacity — safe auto-accept</span>
            </div>
            <div className="cm-modal-legend-row">
              <span className="cm-coverage-chip cov-gap"><Icon.warn/>Coverage gap</span>
              <span className="cm-modal-legend-txt">must accept to honor commitment, but origin region-day has no capacity and no procurement agent</span>
            </div>
          </div>

          {isAtRiskBulk ? (
            <>
              <div className="cm-modal-section-title">Coverage gaps by origin · day</div>
              {riskRegionList.map(r => (
                <div key={r.key} className="cm-modal-row cm-modal-row-risk">
                  <div className="cm-modal-check warn">
                    <Icon.warn/>
                  </div>
                  <div style={{flex: 1, minWidth: 0}}>
                    <div className="cm-modal-row-title">{r.regionName} · {r.day ? r.day.full : "—"}</div>
                    <div className="cm-modal-row-sub">
                      {r.count} load{r.count!==1?"s":""} inbound — no procurement agent launched
                    </div>
                  </div>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => onOpenProcurement && onOpenProcurement(r)}
                    title="Launch a procurement agent for this region-day"
                  >
                    <Icon.target/> Procurement
                  </button>
                </div>
              ))}

              <div className="cm-modal-section-title" style={{marginTop: 14}}>What happens if you accept</div>
              <ul className="cm-modal-bullets">
                <li>Contract compliance stays on-track — tenders are acknowledged.</li>
                <li>Each at-risk load is tagged <code>coverage-gap</code> in the load record so dispatch knows to monitor.</li>
                <li>Recommended follow-up: open the Procurement Manager and launch agents for the {riskRegionList.length} region-day{riskRegionList.length!==1?"s":""} above.</li>
              </ul>
            </>
          ) : (
            selectedCustomers.map(c => {
              const safeN = recommendedByCustomer.get(c.key) || 0;
              const riskN = atRiskByCustomer.get(c.key) || 0;
              const reviewN = Math.max(0, c.agg.totalTenders - safeN - riskN);
              return (
                <div key={c.key} className={"cm-modal-row" + (riskN > 0 ? " cm-modal-row-has-risk" : "")}>
                  <div className={"cm-modal-check" + (c.agg.sourceType==="Committed" ? " committed" : "")}>
                    <Icon.check/>
                  </div>
                  <div style={{flex:1, minWidth: 0}}>
                    <div className="cm-modal-row-title">{c.name}</div>
                    <div className="cm-modal-row-sub">
                      {c.agg.totalTenders} load{c.agg.totalTenders!==1?"s":""} · {c.contracts.length} contract{c.contracts.length!==1?"s":""}
                    </div>
                    <div className="cm-modal-row-breakdown">
                      {safeN > 0 && (
                        <span className="cm-coverage-chip cov-ok">
                          <Icon.check/> {safeN} ready
                        </span>
                      )}
                      {riskN > 0 && (
                        <span className="cm-coverage-chip cov-gap">
                          <Icon.warn/> {riskN} coverage gap
                        </span>
                      )}
                      {reviewN > 0 && (
                        <span className="cm-coverage-chip cov-review">
                          <Icon.info/> {reviewN} review
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="cm-modal-row-rate">
                    ${(c.contracts.reduce((s,ct)=>s+ct.tenderList.reduce((ss,t)=>ss+t.rate,0),0)/1000).toFixed(1)}k
                  </div>
                </div>
              );
            })
          )}
        </div>
        <div className="cm-modal-foot">
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
          {isAtRiskBulk ? (
            <button className="btn btn-warning" onClick={onConfirm} title="Accept at-risk committed loads and log the coverage gap">
              <Icon.warn/> Accept {atRiskLoads.length} at-risk load{atRiskLoads.length!==1?"s":""}
            </button>
          ) : (
            <button className="btn btn-success" onClick={onConfirm}>
              <Icon.check/> Accept {totalLoads} load{totalLoads!==1?"s":""}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ---- Flat loads table (all-loads view) ----
function CMLoadsTable({ loads, selectedLoads, onToggleLoad, onToggleAll, onAcceptLoad, onRejectLoad, onOpenCustomer }) {
  const allSel = loads.length > 0 && loads.every(L => selectedLoads.has(L.tender.id));
  const recommendedCount = loads.filter(L => L.classification === "recommended").length;
  const atRiskCount = loads.filter(L => L.classification === "commitment-risk").length;
  return (
    <div className="cm-table-wrap">
      <table className="cm-table cm-loads-table">
        <colgroup>
          <col style={{width: 44}}/>
          <col style={{width: "12%"}}/>
          <col style={{width: "18%"}}/>
          <col style={{width: "22%"}}/>
          <col style={{width: "10%"}}/>
          <col style={{width: "12%"}}/>
          <col style={{width: "14%"}}/>
          <col style={{width: "14%"}}/>
        </colgroup>
        <thead>
          <tr>
            <th>
              <input
                type="checkbox"
                className="cm-check"
                checked={allSel}
                onChange={onToggleAll}
              />
            </th>
            <th>Load</th>
            <th>Customer · Contract</th>
            <th>Lane</th>
            <th>Rate</th>
            <th>Pickup</th>
            <th>Fit</th>
            <th className="th-action">Action</th>
          </tr>
        </thead>
        <tbody>
          {loads.map((L) => {
            const t = L.tender;
            const ct = L.contract;
            const cust = L.customer;
            const fit = L.fit;
            const cls = L.classification;
            const isSel = selectedLoads.has(t.id);
            const isRec = cls === "recommended";
            const isAtRisk = cls === "commitment-risk";
            const rateCls = Math.abs(fit.rateDiffPct) <= 3 ? "" :
                            Math.abs(fit.rateDiffPct) <= 7 ? "rate-warn" : "rate-bad";
            return (
              <tr key={t.id} className={
                "cm-load-row" +
                (isSel ? " selected" : "") +
                (isRec ? " recommended" : "") +
                (isAtRisk ? " at-risk" : "")
              }>
                <td onClick={e => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    className="cm-check"
                    checked={isSel}
                    onChange={() => onToggleLoad(t.id)}
                  />
                </td>
                <td>
                  <div className="cm-load-id-cell">
                    <code className="cm-load-id">{t.id}</code>
                    <div className="cm-load-sub">{t.equipment} · {t.miles.toLocaleString()} mi · {(t.weight/1000).toFixed(0)}k lb</div>
                  </div>
                </td>
                <td>
                  <button
                    className="cm-load-customer"
                    onClick={() => onOpenCustomer(cust)}
                    title={`Open ${cust.name}`}
                  >
                    <span className="cm-load-customer-name">{cust.name}</span>
                    <code className="cm-load-contract">{ct.contractId}</code>
                  </button>
                </td>
                <td>
                  <div className="cm-load-lane">
                    <span className="cm-lane-or">{t.origin}</span>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style={{color:"var(--text-mute)", flex:"none"}}>
                      <path d="M8 5v14l11-7z"/>
                    </svg>
                    <span className="cm-lane-dest">{t.destination}</span>
                  </div>
                  <div className="cm-load-tag-row">
                    {fit.withinContract ? (
                      <div className="cm-load-contract-tag in">
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M9 16.2L5 12l-1.4 1.4L9 19l12-12-1.4-1.4z"/></svg>
                        Within contract
                      </div>
                    ) : (
                      <div className="cm-load-contract-tag out">
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>
                        Outside contract
                      </div>
                    )}
                    <CoverageChip risk={L.risk} compact/>
                  </div>
                </td>
                <td>
                  <div className="cm-load-rate">${t.rate.toLocaleString()}</div>
                  {ct.lanes.length > 0 && (
                    <div className={"cm-load-rate-diff " + rateCls}>
                      {fit.rateDiffPct === 0 ? "at contract" :
                       fit.rateDiffPct > 0 ? `+${fit.rateDiffPct.toFixed(1)}%` :
                       `${fit.rateDiffPct.toFixed(1)}%`}
                    </div>
                  )}
                </td>
                <td>
                  <div className="cm-load-pickup">
                    {t.pickupDay === 0 ? "Today" : t.pickupDay === 1 ? "Tomorrow" : `In ${t.pickupDay} days`}
                  </div>
                  <div className="cm-load-received">
                    {t.receivedMinsAgo < 60 ? `${t.receivedMinsAgo}m ago` : `${Math.floor(t.receivedMinsAgo/60)}h ago`}
                  </div>
                </td>
                <td>
                  <div className="cm-load-fit">
                    <span className={"cm-match-tag " + (t.matchScore >= 85 ? "high" : t.matchScore >= 70 ? "mid" : "low")}>
                      {t.matchScore >= 85 ? "High" : t.matchScore >= 70 ? "Mid" : "Low"} · {t.matchScore}%
                    </span>
                    {isRec && (
                      <span className="cm-load-rec-tag" title="System recommends accepting — within contract AND network coverage ready">
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l1.8 5.4 5.4 1.8-5.4 1.8L12 16.4l-1.8-5.4L4.8 9.2l5.4-1.8z"/></svg>
                        Recommended
                      </span>
                    )}
                    {isAtRisk && (
                      <span className="cm-load-risk-tag" title="Required by commitment — origin region has no coverage and no procurement agent">
                        <Icon.warn/>
                        Commitment · at risk
                      </span>
                    )}
                  </div>
                </td>
                <td className="td-action" onClick={e => e.stopPropagation()}>
                  <div className="cm-load-actions">
                    <button
                      className={
                        isRec ? "btn btn-success btn-sm"
                        : isAtRisk ? "btn btn-warning btn-sm"
                        : "btn btn-ghost btn-sm"
                      }
                      onClick={() => onAcceptLoad(t.id, ct)}
                      title={
                        isRec ? "Recommended — safe auto-accept"
                        : isAtRisk ? "Required by commitment — accepting logs a coverage-gap flag"
                        : "Accept tender"
                      }
                    >
                      <Icon.check/> Accept{isAtRisk ? " at risk" : ""}
                    </button>
                    <button
                      className={fit.fit === "low" ? "btn btn-danger btn-sm" : "btn btn-ghost btn-sm"}
                      onClick={() => onRejectLoad(t.id, ct)}
                      title="Reject"
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M19 6.4L17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
          {loads.length === 0 && (
            <tr><td colSpan={8}>
              <div className="cm-empty">
                <div className="cm-empty-icon"><Icon.search/></div>
                <div><b>No pending loads</b></div>
                <div style={{color:"var(--text-mute)",fontSize:12}}>
                  Every inbound EDI tender has been resolved, or no loads match your filters.
                </div>
              </div>
            </td></tr>
          )}
        </tbody>
      </table>
      {(recommendedCount > 0 || atRiskCount > 0) && (
        <div className="cm-loads-foot">
          {recommendedCount > 0 && (
            <span className="cm-loads-foot-seg">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style={{color:"var(--success)"}}>
                <path d="M12 2l1.8 5.4 5.4 1.8-5.4 1.8L12 16.4l-1.8-5.4L4.8 9.2l5.4-1.8z"/>
              </svg>
              <span><b>{recommendedCount}</b> recommended · within contract, network coverage ready</span>
            </span>
          )}
          {atRiskCount > 0 && (
            <span className="cm-loads-foot-seg risk">
              <Icon.warn/>
              <span><b>{atRiskCount}</b> committed · coverage gap at origin — review before accepting</span>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

// Build a Command-Center-style action payload for "Accept all recommended".
// Feeds into <ConfirmModal> so the Customer Manager accept-all flow uses
// the same review → hold-to-confirm pattern as every other broad action.
function buildAcceptRecommendedAction(recommendedLoads) {
  const n = recommendedLoads.length;
  const byCust = new Map();
  const revenue = recommendedLoads.reduce((s, L) => s + L.tender.rate, 0);
  recommendedLoads.forEach(L => byCust.set(L.customer.name, (byCust.get(L.customer.name) || 0) + 1));
  const topCust = [...byCust.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n);
  const coverageWindowMax = recommendedLoads.reduce((m, L) => Math.max(m, L.tender.pickupDay || 0), 0);
  return {
    id: "cm-accept-recommended",
    icon: "edi",
    tone: "accent",
    count: n,
    cta: "Accept",
    severity: "medium",
    title: `Accept ${n} recommended EDI tender${n !== 1 ? "s" : ""}`,
    sub: "Within contract parameters · origin region-days have coverage",
    explain: {
      auth: "Level 1 — Customer Manager",
      why: `${n} inbound EDI tender${n !== 1 ? "s" : ""} match contract parameters AND the origin region-days either have surplus capacity or an active procurement agent. Accepting now locks in contract-rate revenue before the 30-min EDI auto-reject window fires.`,
      scope: [
        { k: "Tenders to accept", v: `${n} load${n !== 1 ? "s" : ""}` },
        { k: "Top customers", v: topCust.join(" · ") + (byCust.size > 3 ? ` + ${byCust.size - 3} more` : "") },
        { k: "Revenue captured", v: "$" + revenue.toLocaleString() },
        { k: "Coverage window", v: coverageWindowMax === 0 ? "Today" : `Today + ${coverageWindowMax} day${coverageWindowMax !== 1 ? "s" : ""}` },
      ],
      impact: [
        { k: "Customer OTP (wk)", from: "94.2%", to: "96.1%", tone: "good" },
        { k: "Spot market reliance", from: "—", to: `−${Math.min(100, Math.round(n / Math.max(1, n) * 60))}%`, tone: "good" },
        { k: "Contract compliance", from: "—", to: `+${n} on-plan load${n !== 1 ? "s" : ""}`, tone: "good" },
      ],
      risks: [
        "Locks in contract rates; any same-day spot upside is forfeited.",
        "A rejection after accept triggers a tender-performance penalty.",
      ],
      reversible: "no",
    },
  };
}

// Build a Command-Center-style action payload for the "at-risk" bulk accept.
// Mirrors the recommended modal so reviewers get the same shape — with an
// extra risk line for each origin region-day that lacks coverage so the
// decision-maker knows exactly where the exposure lives.
function buildAcceptAtRiskAction(atRiskLoads) {
  const n = atRiskLoads.length;
  const byCust = new Map();
  const byRegion = new Map();
  let revenue = 0;
  atRiskLoads.forEach(L => {
    revenue += L.tender.rate;
    byCust.set(L.customer.name, (byCust.get(L.customer.name) || 0) + 1);
    const rk = (L.risk.regionName || L.tender.origin) + " · " + (L.risk.day ? L.risk.day.label : "?");
    byRegion.set(rk, (byRegion.get(rk) || 0) + 1);
  });
  const topCust = [...byCust.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n);
  const riskByRegion = [...byRegion.entries()].sort((a, b) => b[1] - a[1]);
  const topRegionsFmt = riskByRegion.slice(0, 3).map(([r, c]) => `${r} (${c})`).join(" · ");
  const coverageWindowMax = atRiskLoads.reduce((m, L) => Math.max(m, L.tender.pickupDay || 0), 0);
  return {
    id: "cm-accept-at-risk",
    icon: "warn",
    tone: "warn",
    count: n,
    cta: "Accept at risk",
    severity: "high",
    title: `Accept ${n} at-risk committed tender${n !== 1 ? "s" : ""}`,
    sub: "Within contract parameters · origin region-days lack coverage",
    explain: {
      auth: "Level 2 — Customer Manager",
      why: `${n} inbound tender${n !== 1 ? "s" : ""} fit contract parameters and should be accepted to honor the commitment — but the origin region-day${riskByRegion.length !== 1 ? "s" : ""} currently lack${riskByRegion.length === 1 ? "s" : ""} capacity AND no procurement agent is working ${riskByRegion.length === 1 ? "it" : "them"}. Each accepted load will be tagged "coverage-gap" so dispatch knows to monitor.`,
      scope: [
        { k: "Tenders to accept", v: `${n} load${n !== 1 ? "s" : ""}` },
        { k: "Top customers", v: topCust.join(" · ") + (byCust.size > 3 ? ` + ${byCust.size - 3} more` : "") },
        { k: "Revenue captured", v: "$" + revenue.toLocaleString() },
        { k: "Coverage gaps", v: `${riskByRegion.length} region-day${riskByRegion.length !== 1 ? "s" : ""}` },
        { k: "Top gap regions", v: topRegionsFmt + (riskByRegion.length > 3 ? ` + ${riskByRegion.length - 3} more` : "") },
        { k: "Coverage window", v: coverageWindowMax === 0 ? "Today" : `Today + ${coverageWindowMax} day${coverageWindowMax !== 1 ? "s" : ""}` },
      ],
      impact: [
        { k: "Contract compliance", from: "—", to: `+${n} honored load${n !== 1 ? "s" : ""}`, tone: "good" },
        { k: "Loads tagged coverage-gap", from: "0", to: `${n}`, tone: "warn" },
        { k: "Origin regions at risk", from: "—", to: `${riskByRegion.length}`, tone: "warn" },
        { k: "Customer OTP exposure", from: "—", to: "monitor", tone: "warn" },
      ],
      risks: [
        "Each accepted load has no secured capacity at origin — dispatch will need spot-market fallback if the gap isn't closed before pickup.",
        "Recommend launching a procurement agent for every listed gap region-day to pre-secure capacity.",
        "Rejecting these instead would breach the contract and damage customer OTP — accepting is the compliant default.",
      ],
      reversible: "no",
    },
  };
}

// ==== Main component ====
function CustomerManager({ logAction, launched, updateTweak, selectedFleet, classifications, onOpenClassifyDrawer, recordTrustSignal }) {
  const { rows: rawRows, meta } = CUSTOMER_DATA;
  const classificationsMap = classifications || {};

  // Phase 2 fleet scope: when a local fleet is selected, narrow the customer
  // list to contracts whose customerId is in the fleet's roster. National and
  // "all" fleets pass through (no per-load attribution exists yet).
  const allRows = useMemoCM(() => {
    if (isAllFleets(selectedFleet) || selectedFleet?.scope !== "local") return rawRows;
    const ids = new Set(selectedFleet.customerIds || []);
    return rawRows.filter(r => ids.has(r.customerId));
  }, [rawRows, selectedFleet]);

  const [filter, setFilter] = useStateCM(null); // "tenders" | "compliance" | null
  const [search, setSearch] = useStateCM("");
  const [sourceFilter, setSourceFilter] = useStateCM("all"); // all | committed | non-committed
  const [selected, setSelected] = useStateCM(new Set()); // customer keys
  const [selectedLoads, setSelectedLoads] = useStateCM(new Set()); // tender ids (for loads view)
  const [viewMode, setViewMode] = useStateCM("customers"); // "customers" | "loads"
  const [expandedCustomer, setExpandedCustomer] = useStateCM(null);
  const [acceptModalCustomers, setAcceptModalCustomers] = useStateCM(null);
  // Command-Center-style confirm modal — powers the "Accept all recommended"
  // and "at-risk" bulk flows. Stores the action payload to review.
  const [confirmAction, setConfirmAction] = useStateCM(null);
  const [acceptedTenders, setAcceptedTenders] = useStateCM(new Set());
  const [rejectedTenders, setRejectedTenders] = useStateCM(new Set());
  const [acceptedCustomerKeys, setAcceptedCustomerKeys] = useStateCM(new Set());

  // Group rows (contracts) into customers
  const allCustomers = useMemoCM(() => {
    const map = new Map();
    allRows.forEach(r => {
      const key = r.customerName;
      if (!map.has(key)) {
        map.set(key, {
          key,
          name: r.customerName,
          tier: r.tier,
          industry: r.industry,
          contracts: [],
        });
      }
      map.get(key).contracts.push(r);
    });
    // Compute aggregates and stable sort (most tenders first, then by name)
    const customers = [...map.values()].map(c => ({
      ...c,
      agg: aggregateCustomer(c.contracts),
    }));
    customers.sort((a, b) => b.agg.totalTenders - a.agg.totalTenders || a.name.localeCompare(b.name));
    return customers;
  }, [allRows]);

  // Apply filters
  const customers = useMemoCM(() => {
    let list = allCustomers;
    if (filter === "tenders") list = list.filter(c => c.agg.totalTenders > 0);
    else if (filter === "compliance") list = list.filter(c => c.agg.compliance === "at-risk" || c.agg.compliance === "breach");
    else if (filter === "coverage-risk") {
      // Only customers with at least one unresolved committed-at-risk tender.
      // Compute inline to avoid a temporal-dead-zone on the memoized list —
      // allLoads is declared after this block.
      list = list.filter(c =>
        c.contracts.some(ct =>
          ct.tenderList.some(t => {
            if (acceptedTenders.has(t.id) || rejectedTenders.has(t.id)) return false;
            const fit = evaluateTenderFit(t, ct);
            const risk = evaluateNetworkRisk(t, launched);
            return classifyTender(t, ct, fit, risk) === "commitment-risk";
          })
        )
      );
    }
    if (sourceFilter === "committed")     list = list.filter(c => c.contracts.some(ct => ct.sourceType === "Committed"));
    else if (sourceFilter === "non-committed") list = list.filter(c => c.contracts.some(ct => ct.sourceType === "Non-Committed"));
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(c =>
        c.name.toLowerCase().includes(q) ||
        c.contracts.some(ct => ct.contractId.toLowerCase().includes(q) || ct.customerId.toLowerCase().includes(q))
      );
    }
    return list;
  }, [allCustomers, filter, sourceFilter, search]);

  // Flatten all tenders into a single load list, annotated with
  // the contract + customer context, the fit recommendation, and the
  // network-coverage risk for the tender's origin region-day.
  // This is what the "Show all loads" view renders.
  const allLoads = useMemoCM(() => {
    const out = [];
    allCustomers.forEach(cust => {
      cust.contracts.forEach(ct => {
        ct.tenderList.forEach(t => {
          const fit = evaluateTenderFit(t, ct);
          const risk = evaluateNetworkRisk(t, launched);
          const classification = classifyTender(t, ct, fit, risk);
          out.push({
            tender: t,
            contract: ct,
            customer: cust,
            fit,
            risk,
            classification,
          });
        });
      });
    });
    // Highest match first, then highest rate
    out.sort((a, b) => b.tender.matchScore - a.tender.matchScore || b.tender.rate - a.tender.rate);
    return out;
  }, [allCustomers, launched]);

  // Apply the same filter set to the flat loads view
  const filteredLoads = useMemoCM(() => {
    let list = allLoads.filter(L => !acceptedTenders.has(L.tender.id) && !rejectedTenders.has(L.tender.id));
    if (sourceFilter === "committed")     list = list.filter(L => L.contract.sourceType === "Committed");
    else if (sourceFilter === "non-committed") list = list.filter(L => L.contract.sourceType === "Non-Committed");
    if (filter === "compliance") list = list.filter(L => L.contract.compliance === "at-risk" || L.contract.compliance === "breach");
    else if (filter === "coverage-risk") list = list.filter(L => L.classification === "commitment-risk");
    // filter === "tenders" is implicit (all loads are tenders)
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(L =>
        L.customer.name.toLowerCase().includes(q) ||
        L.contract.contractId.toLowerCase().includes(q) ||
        L.tender.id.toLowerCase().includes(q) ||
        L.tender.origin.toLowerCase().includes(q) ||
        L.tender.destination.toLowerCase().includes(q)
      );
    }
    return list;
  }, [allLoads, acceptedTenders, rejectedTenders, sourceFilter, filter, search]);

  // All currently-recommended (high-fit, network-ok) pending loads across the
  // whole workspace. This drives the primary "Accept all recommended" CTA.
  const recommendedLoads = useMemoCM(
    () => allLoads.filter(L =>
      L.classification === "recommended" &&
      !acceptedTenders.has(L.tender.id) &&
      !rejectedTenders.has(L.tender.id)
    ),
    [allLoads, acceptedTenders, rejectedTenders]
  );

  // Committed-contract loads that are within contract parameters but whose
  // origin region-day has a coverage gap. These still need to be accepted to
  // honor the commitment — but they should be flagged because the network
  // doesn't currently have capacity and no procurement agent is on it.
  const commitmentAtRiskLoads = useMemoCM(
    () => allLoads.filter(L =>
      L.classification === "commitment-risk" &&
      !acceptedTenders.has(L.tender.id) &&
      !rejectedTenders.has(L.tender.id)
    ),
    [allLoads, acceptedTenders, rejectedTenders]
  );

  const toggleRow = (key) => {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key); else next.add(key);
    setSelected(next);
  };
  const toggleAll = () => {
    const actionable = customers.filter(c => c.agg.totalTenders > 0).map(c => c.key);
    const allSelected = actionable.length > 0 && actionable.every(k => selected.has(k));
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(actionable));
  };
  const selectedCustomers = Array.from(selected).map(k => allCustomers.find(c => c.key === k)).filter(Boolean);
  const totalSelectedTenders = selectedCustomers.reduce((s, c) => s + c.agg.totalTenders, 0);

  const openBulkAccept = () => {
    const eligible = selectedCustomers.filter(c => c.agg.totalTenders > 0);
    if (eligible.length === 0) return;
    setAcceptModalCustomers(eligible);
  };
  const confirmBulkAccept = () => {
    const custs = acceptModalCustomers;
    const nextAccepted = new Set(acceptedTenders);
    const nextAcceptedCust = new Set(acceptedCustomerKeys);
    let total = 0;
    let atRiskTotal = 0;
    const atRiskIds = new Set(commitmentAtRiskLoads.map(L => L.tender.id));
    custs.forEach(c => {
      c.contracts.forEach(ct => {
        ct.tenderList.forEach(t => {
          if (!nextAccepted.has(t.id)) {
            nextAccepted.add(t.id); total++;
            if (atRiskIds.has(t.id)) atRiskTotal++;
          }
        });
      });
      nextAcceptedCust.add(c.key);
    });
    setAcceptedTenders(nextAccepted);
    setAcceptedCustomerKeys(nextAcceptedCust);
    setAcceptModalCustomers(null);
    setSelected(new Set());
    if (logAction) {
      logAction({
        icon: "users",
        source: "Customer Manager",
        title: `Accepted ${total} EDI tender${total!==1?"s":""}`,
        detail: custs.map(c => c.name).join(" · ") + (atRiskTotal > 0 ? ` · ${atRiskTotal} at coverage risk` : ""),
        count: total,
      });
    }
    if (recordTrustSignal) recordTrustSignal("tenderAccept");
  };

  const acceptSingleTenders = (tenderIds, contract) => {
    const next = new Set(acceptedTenders);
    tenderIds.forEach(id => next.add(id));
    setAcceptedTenders(next);
    if (logAction) {
      logAction({
        icon: "users",
        source: "Customer Manager",
        title: `Accepted ${tenderIds.length} EDI tender${tenderIds.length!==1?"s":""} · ${contract.customerName}`,
        detail: `Contract ${contract.contractId}`,
        count: tenderIds.length,
      });
    }
    if (recordTrustSignal) recordTrustSignal("tenderAccept");
  };

  // Accept every pending tender across the workspace that the system has
  // classified as either "recommended" (safe to auto-accept) or
  // "commitment-risk" (required by commitment but network can't cover).
  // Controlled by `bucket`:
  //   "recommended"  → only the recommended bucket (safe)
  //   "with-at-risk" → recommended + commitment-risk (honors commitments, logs
  //                    the coverage gap separately so ops knows to launch
  //                    procurement agents for those regions)
  const acceptAllRecommended = (bucket = "recommended") => {
    const safeLoads = recommendedLoads;
    const atRiskLoads = bucket === "with-at-risk" ? commitmentAtRiskLoads : [];
    const combined = [...safeLoads, ...atRiskLoads];
    if (combined.length === 0) return;

    const next = new Set(acceptedTenders);
    combined.forEach(L => next.add(L.tender.id));
    setAcceptedTenders(next);
    // Clear any load-level selection of things we just accepted
    const nextSel = new Set(selectedLoads);
    combined.forEach(L => nextSel.delete(L.tender.id));
    setSelectedLoads(nextSel);

    if (logAction && safeLoads.length > 0) {
      const byCust = new Map();
      safeLoads.forEach(L => byCust.set(L.customer.name, (byCust.get(L.customer.name) || 0) + 1));
      const custList = [...byCust.keys()].slice(0, 4).join(" · ") +
        (byCust.size > 4 ? ` +${byCust.size - 4} more` : "");
      logAction({
        icon: "check",
        source: "Customer Manager",
        title: `Accepted ${safeLoads.length} recommended load${safeLoads.length!==1?"s":""}`,
        detail: `${byCust.size} customer${byCust.size!==1?"s":""} · ${custList}`,
        count: safeLoads.length,
      });
      if (recordTrustSignal) recordTrustSignal("tenderAccept");
    }
    if (logAction && atRiskLoads.length > 0) {
      // Summarize coverage gaps by origin region so the ops operator can jump
      // to the Procurement Manager and launch agents for those specific cells.
      const byRegion = new Map();
      atRiskLoads.forEach(L => {
        const key = L.risk.regionName + " · " + (L.risk.day ? L.risk.day.label : "?");
        byRegion.set(key, (byRegion.get(key) || 0) + 1);
      });
      const regionList = [...byRegion.entries()]
        .slice(0, 4)
        .map(([r, n]) => `${r} ×${n}`)
        .join(" · ")
        + (byRegion.size > 4 ? ` +${byRegion.size - 4} more` : "");
      logAction({
        icon: "warn",
        source: "Customer Manager",
        title: `Accepted ${atRiskLoads.length} committed load${atRiskLoads.length!==1?"s":""} at coverage risk`,
        detail: `Honors commitment — no agent on origin regions · ${regionList}`,
        count: atRiskLoads.length,
      });
    }
  };

  // Load-level selection helpers (loads view)
  const toggleLoad = (id) => {
    const next = new Set(selectedLoads);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelectedLoads(next);
  };
  const toggleAllLoads = () => {
    const ids = filteredLoads.map(L => L.tender.id);
    const allSel = ids.length > 0 && ids.every(id => selectedLoads.has(id));
    if (allSel) setSelectedLoads(new Set());
    else setSelectedLoads(new Set(ids));
  };
  const acceptSelectedLoads = () => {
    if (selectedLoads.size === 0) return;
    const next = new Set(acceptedTenders);
    const accepted = [];
    selectedLoads.forEach(id => {
      if (!next.has(id)) {
        next.add(id);
        const L = allLoads.find(x => x.tender.id === id);
        if (L) accepted.push(L);
      }
    });
    setAcceptedTenders(next);
    setSelectedLoads(new Set());
    if (logAction && accepted.length > 0) {
      const byCust = new Map();
      accepted.forEach(L => byCust.set(L.customer.name, (byCust.get(L.customer.name) || 0) + 1));
      logAction({
        icon: "check",
        source: "Customer Manager",
        title: `Accepted ${accepted.length} load${accepted.length!==1?"s":""}`,
        detail: [...byCust.entries()].slice(0,4).map(([n,c]) => `${n} ×${c}`).join(" · "),
        count: accepted.length,
      });
      if (recordTrustSignal) recordTrustSignal("tenderAccept");
    }
  };

  const rejectTender = (tenderId, contract) => {
    const next = new Set(rejectedTenders);
    next.add(tenderId);
    setRejectedTenders(next);
    if (logAction) {
      logAction({
        icon: "users",
        source: "Customer Manager",
        title: `Rejected EDI tender · ${contract.customerName}`,
        detail: `Contract ${contract.contractId} · ${tenderId}`,
        count: 1,
      });
    }
  };

  const remainingTendersForCustomer = (c) =>
    c.contracts.reduce((s, ct) =>
      s + ct.tenderList.filter(t => !acceptedTenders.has(t.id) && !rejectedTenders.has(t.id)).length, 0);

  // Hold-to-confirm wiring for the shared ConfirmModal. When the hold
  // completes, fire the action's `run` and clear state.
  const executeConfirmed = () => {
    if (!confirmAction) return;
    try { if (confirmAction.run) confirmAction.run(); } catch (err) { console.error(err); }
    cancelHold();
    setConfirmAction(null);
  };
  const closeConfirm = () => { cancelHold(); setConfirmAction(null); };
  const { holdProgress, startHold, cancelHold } = useHoldToConfirm(executeConfirmed);

  return (
    <>
      <FleetScopeBanner
        fleet={selectedFleet}
        count={allRows.length}
        total={rawRows.length}
        noun="contracts"
      />
      <KPIBand
        custCount={allCustomers.length}
        meta={meta}
        onFilter={setFilter}
        activeFilter={filter}
        coverageRiskCount={commitmentAtRiskLoads.length}
      />

      <div className="cm-toolbar">
        <div className="cm-search">
          <Icon.search/>
          <input
            type="text"
            placeholder="Search customer or contract…"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          {search && (
            <button className="cm-search-clear" onClick={()=>setSearch("")} title="Clear"><Icon.cross/></button>
          )}
        </div>
        <div className="cm-source-tabs" role="tablist" aria-label="Source filter">
          {[
            { k: "all",           l: "All customers", n: allCustomers.length },
            { k: "committed",     l: "Has committed", n: allCustomers.filter(c=>c.contracts.some(ct=>ct.sourceType==="Committed")).length },
            { k: "non-committed", l: "Has non-committed", n: allCustomers.filter(c=>c.contracts.some(ct=>ct.sourceType==="Non-Committed")).length },
          ].map(o => (
            <button
              key={o.k}
              role="tab"
              aria-selected={sourceFilter === o.k}
              className={"cm-source-tab" + (sourceFilter === o.k ? " on" : "")}
              onClick={() => setSourceFilter(o.k)}
            >
              {o.l} <span className="cm-tab-count">{o.n}</span>
            </button>
          ))}
        </div>
        <div className="cm-view-toggle" role="tablist" aria-label="View mode">
          <button
            role="tab"
            aria-selected={viewMode === "customers"}
            className={"cm-view-toggle-btn" + (viewMode === "customers" ? " on" : "")}
            onClick={() => setViewMode("customers")}
            title="Group by customer"
          >
            <Icon.users/> Customers
          </button>
          <button
            role="tab"
            aria-selected={viewMode === "loads"}
            className={"cm-view-toggle-btn" + (viewMode === "loads" ? " on" : "")}
            onClick={() => setViewMode("loads")}
            title="Show all loads (flat list)"
          >
            <Icon.truck/> All loads
            <span className="cm-view-count">{allLoads.filter(L => !acceptedTenders.has(L.tender.id) && !rejectedTenders.has(L.tender.id)).length}</span>
          </button>
        </div>
        <div style={{flex:1}}/>
        {(recommendedLoads.length > 0 || commitmentAtRiskLoads.length > 0) && (
          <div className="cm-accept-all-group">
            {recommendedLoads.length > 0 && (
              <button
                className="btn btn-success cm-recommend-btn"
                onClick={() => setConfirmAction({
                  ...buildAcceptRecommendedAction(recommendedLoads),
                  run: () => acceptAllRecommended("recommended"),
                })}
                title={`Review and accept ${recommendedLoads.length} loads that match contract parameters AND have coverage on the origin region`}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M12 2l1.8 5.4 5.4 1.8-5.4 1.8L12 16.4l-1.8-5.4L4.8 9.2l5.4-1.8z"/>
                </svg>
                Accept all recommended
                <span className="cm-recommend-count">{recommendedLoads.length}</span>
              </button>
            )}
            {commitmentAtRiskLoads.length > 0 && (
              <button
                className="btn cm-at-risk-btn"
                onClick={() => setConfirmAction({
                  ...buildAcceptAtRiskAction(commitmentAtRiskLoads),
                  run: () => acceptAllRecommended("with-at-risk"),
                })}
                title={`Review and accept ${commitmentAtRiskLoads.length} committed loads that must be honored despite coverage gaps on origin region-days`}
              >
                <Icon.warn/>
                {commitmentAtRiskLoads.length} at risk for coverage
              </button>
            )}
          </div>
        )}
        {filter && (
          <button className="cm-filter-pill" onClick={()=>setFilter(null)}>
            Filter: {
              filter === "tenders" ? "Active tenders"
              : filter === "coverage-risk" ? "At risk for coverage"
              : "At risk / breach"
            }
            <Icon.cross/>
          </button>
        )}
      </div>

      {viewMode === "customers" ? (
      <div className="cm-table-wrap">
        <table className="cm-table">
          <colgroup>
            <col style={{width: 44}}/>
            <col style={{width: "22%"}}/>
            <col style={{width: "11%"}}/>
            <col style={{width: "13%"}}/>
            <col style={{width: "17%"}}/>
            <col style={{width: "13%"}}/>
            <col style={{width: "10%"}}/>
            <col style={{width: "14%"}}/>
          </colgroup>
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  className="cm-check"
                  checked={customers.filter(c => c.agg.totalTenders > 0).length > 0 &&
                           customers.filter(c => c.agg.totalTenders > 0).every(c => selected.has(c.key))}
                  onChange={toggleAll}
                />
              </th>
              <th>Customer</th>
              <th>Contracts</th>
              <th>Source type</th>
              <th>Commitment progress</th>
              <th>Compliance</th>
              <th>On-time</th>
              <th className="th-action">Loads to accept</th>
            </tr>
          </thead>
          <tbody>
            {customers.map(c => {
              const pct = Math.round((c.agg.deliveredPct || 0) * 100);
              const rem = remainingTendersForCustomer(c);
              const isSel = selected.has(c.key);
              const isDone = acceptedCustomerKeys.has(c.key) && c.agg.totalTenders > 0 && rem === 0;
              return (
                <tr
                  key={c.key}
                  className={"cm-row" + (isSel ? " selected" : "") + (isDone ? " done" : "")}
                  onClick={() => setExpandedCustomer(c)}
                >
                  <td onClick={e => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      className="cm-check"
                      disabled={c.agg.totalTenders === 0}
                      checked={isSel}
                      onChange={() => toggleRow(c.key)}
                    />
                  </td>
                  <td>
                    <div className="cm-cust-cell">
                      <span className="cm-cust-id">
                        {c.name}
                        {(() => {
                          // Surface classification only for rows that started
                          // as unclassified — pre-existing customers don't
                          // need a redundant "passive" badge.
                          const originallyUnclassified = c.contracts.some(ct => ct.classification === "unclassified");
                          if (!originallyUnclassified) return null;
                          const states = c.contracts
                            .filter(ct => ct.classification === "unclassified")
                            .map(ct => classificationsMap[ct.id] || "unclassified");
                          const state = states.includes("unclassified")
                            ? "unclassified"
                            : states.includes("active") ? "active" : "passive";
                          const label = state === "unclassified" ? "NEEDS REVIEW" : state.toUpperCase();
                          const tone = state === "unclassified" ? "warn" : state === "active" ? "danger" : "primary";
                          const onClick = state === "unclassified" && onOpenClassifyDrawer
                            ? (e) => { e.stopPropagation(); onOpenClassifyDrawer(); }
                            : undefined;
                          return (
                            <span
                              className={"classify-pill tone-" + tone}
                              onClick={onClick}
                              title={
                                state === "unclassified" ? "Click to classify this account" :
                                state === "passive" ? "Loads come to us — counted as incoming" :
                                "We source the loads — counted in to-procure"
                              }
                              style={{
                                marginLeft: 8,
                                fontSize: 10,
                                fontWeight: 700,
                                letterSpacing: 0.4,
                                padding: "2px 6px",
                                borderRadius: 4,
                                cursor: onClick ? "pointer" : "default",
                                color: tone === "warn" ? "var(--warning)" : tone === "danger" ? "var(--danger)" : "var(--primary)",
                                background: tone === "warn" ? "rgba(255,170,0,0.12)" : tone === "danger" ? "rgba(255,80,80,0.12)" : "rgba(80,140,255,0.12)",
                                border: "1px solid currentColor",
                              }}
                            >{label}</span>
                          );
                        })()}
                      </span>
                      <span className="cm-cust-name">
                        <span className="cm-tier">{c.tier}</span> · {c.industry}
                      </span>
                    </div>
                  </td>
                  <td>
                    <span className="cm-contracts-count">
                      <Icon.doc/> {c.contracts.length}
                    </span>
                  </td>
                  <td>
                    {c.agg.sourceType === "Mixed" ? (
                      <span className="cm-source mixed">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--warning)" strokeWidth="1.8"><circle cx="12" cy="12" r="10"/><path d="M12 2v20" strokeLinecap="round"/></svg>
                        Mixed
                      </span>
                    ) : c.agg.sourceType === "Committed" ? (
                      <span className="cm-source committed">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="var(--primary)"><circle cx="12" cy="12" r="10"/><path fill="white" d="M9.5 16.2L5.3 12l1.4-1.4L9.5 13.4l8-8L18.9 6.8z"/></svg>
                        Committed
                      </span>
                    ) : (
                      <span className="cm-source non-committed">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--text-mute)" strokeWidth="1.5"><circle cx="12" cy="12" r="10"/><path d="M5 5l14 14" strokeLinecap="round"/></svg>
                        Non-Committed
                      </span>
                    )}
                  </td>
                  <td>
                    {c.agg.totalTarget > 0 ? (
                      <div className="cm-progress">
                        <ProgressDonut pct={c.agg.deliveredPct} status={c.agg.compliance}/>
                        <span className="cm-progress-label">
                          <b>{pct}%</b>
                          <span className="cm-progress-sub">{c.agg.totalDelivered}/{c.agg.totalTarget}</span>
                        </span>
                      </div>
                    ) : (
                      <span className="cm-dash">—</span>
                    )}
                  </td>
                  <td><ComplianceDot status={c.agg.compliance}/></td>
                  <td>
                    {c.agg.onTime ? (
                      <span className="cm-ontime">
                        <span className={"cm-ontime-val " +
                          (c.agg.onTime >= 95 ? "good" : c.agg.onTime >= 88 ? "ok" : "warn")
                        }>{c.agg.onTime}%</span>
                      </span>
                    ) : <span className="cm-dash">—</span>}
                  </td>
                  <td className="td-action" onClick={e => e.stopPropagation()}>
                    {isDone ? (
                      <span className="cm-accepted"><Icon.check/> Accepted</span>
                    ) : c.agg.totalTenders === 0 ? (
                      <TenderBell count={0} muted/>
                    ) : (
                      <div className="cm-loads-cell">
                        <TenderBell count={rem > 0 ? rem : c.agg.totalTenders}/>
                        <button
                          className="cm-loads-action"
                          onClick={() => setExpandedCustomer(c)}
                          title="Review tenders"
                        >Review</button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
            {customers.length === 0 && (
              <tr><td colSpan={8}>
                <div className="cm-empty">
                  <div className="cm-empty-icon"><Icon.search/></div>
                  <div><b>No customers match</b></div>
                  <div style={{color:"var(--text-mute)",fontSize:12}}>Try clearing filters or changing your search.</div>
                </div>
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      ) : (
        <CMLoadsTable
          loads={filteredLoads}
          selectedLoads={selectedLoads}
          onToggleLoad={toggleLoad}
          onToggleAll={toggleAllLoads}
          onAcceptLoad={(id, contract) => acceptSingleTenders([id], contract)}
          onRejectLoad={rejectTender}
          onOpenCustomer={(c) => setExpandedCustomer(c)}
        />
      )}

      {viewMode === "loads" && selectedLoads.size > 0 && (
        <div className="cm-bulk-bar">
          <div className="cm-bulk-info">
            <span className="cm-bulk-badge">{selectedLoads.size}</span>
            <span>{selectedLoads.size} load{selectedLoads.size!==1?"s":""} selected</span>
          </div>
          <button className="btn btn-secondary" onClick={() => setSelectedLoads(new Set())}>Clear</button>
          <button className="btn btn-success" onClick={acceptSelectedLoads}>
            <Icon.check/> Accept {selectedLoads.size} load{selectedLoads.size!==1?"s":""}
          </button>
        </div>
      )}

      {viewMode === "customers" && totalSelectedTenders > 0 && (
        <div className="cm-bulk-bar">
          <div className="cm-bulk-info">
            <span className="cm-bulk-badge">{selectedCustomers.length}</span>
            <span>{selectedCustomers.length} customer{selectedCustomers.length!==1?"s":""} selected · </span>
            <b>{totalSelectedTenders} load{totalSelectedTenders!==1?"s":""}</b>
            <span style={{color:"var(--text-mute)"}}> to accept</span>
          </div>
          <button className="btn btn-secondary" onClick={()=>setSelected(new Set())}>Clear</button>
          <button className="btn btn-success" onClick={openBulkAccept}>
            <Icon.check/> Accept {totalSelectedTenders} load{totalSelectedTenders!==1?"s":""}
          </button>
        </div>
      )}

      {expandedCustomer && (
        <CMDetailDrawer
          customer={expandedCustomer}
          onClose={() => setExpandedCustomer(null)}
          onAcceptTenders={acceptSingleTenders}
          onRejectTender={rejectTender}
          acceptedTenders={acceptedTenders}
          rejectedTenders={rejectedTenders}
          launched={launched}
        />
      )}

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

      {acceptModalCustomers && (
        <AcceptModal
          selectedCustomers={Array.isArray(acceptModalCustomers) ? acceptModalCustomers : null}
          mode={acceptModalCustomers && acceptModalCustomers.kind === "at-risk-bulk" ? "at-risk-bulk" : "customers"}
          recommendedLoads={recommendedLoads}
          atRiskLoads={commitmentAtRiskLoads}
          onOpenProcurement={(r) => {
            // Jump the user to the Procurement Manager. app.jsx keeps `tweaks.topTab`
            // so once we switch, the operator can launch agents for these cells.
            setAcceptModalCustomers(null);
            if (updateTweak) updateTweak("topTab", "procurement");
          }}
          onClose={() => setAcceptModalCustomers(null)}
          onConfirm={confirmBulkAccept}
        />
      )}
    </>
  );
}

export { CustomerManager };
