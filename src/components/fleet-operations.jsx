import React from "react";
import { Icon } from "./icons.jsx";
import { computeWeekTotals, DEFAULT_KPI_THRESHOLDS } from "../data/fleets.js";
import { FleetGantt } from "./fleet-gantt.jsx";
import { FleetDayPicker } from "./fleet-day-picker.jsx";
import { deriveFleetActions, ConfidencePill } from "./explainer.jsx";

const { useMemo, useState } = React;

// Six KPI definitions for the local-fleet "Operational efficiency" cluster.
// Values are now per-selected-day (was week-totals); the sparkline still spans
// the whole 7-day series so the operator sees how the selected day compares.
// `op` is the alert direction: "<" means red when below threshold (utilization,
// on-time), ">" means red when above (deadhead). Cards without `op` have no
// threshold.
const KPI_DEFS = [
  { id: "loads",          label: "Loads",         unit: "",   tone: "primary",                 fmt: (v) => Math.round(v).toLocaleString() },
  { id: "miles",          label: "Miles / truck", unit: "mi", tone: "primary",                 fmt: (v) => Math.round(v).toLocaleString() },
  { id: "utilizationPct", label: "Utilization",   unit: "%",  tone: "success", op: "<",        fmt: (v) => Math.round(v) },
  { id: "deadheadPct",    label: "Deadhead",      unit: "%",  tone: "warning", op: ">",        fmt: (v) => Math.round(v) },
  { id: "onTimePct",      label: "On-time",       unit: "%",  tone: "success", op: "<",        fmt: (v) => Math.round(v) },
  { id: "revenue",        label: "Revenue",       unit: "",   tone: "primary",                 fmt: (v) => "$" + Math.round(v).toLocaleString() },
];

function isBreach(op, value, threshold) {
  if (!op || threshold == null) return false;
  return op === ">" ? value > threshold : value < threshold;
}

// Compact 7-point line over the weekly series. The selected day is drawn with
// a vertical guide and a larger dot so the operator can see how the day they're
// looking at compares to the rest of the week. Breach days are red.
function Sparkline({ weekly, weeklyKey, op, threshold, selectedIndex }) {
  const W = 110, H = 28, pad = 3;
  const vals = weekly.map((e) => e[weeklyKey]);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const range = max - min || 1;
  const stepX = (W - pad * 2) / (vals.length - 1);
  const pts = vals.map((v, i) => {
    const x = pad + stepX * i;
    const y = H - pad - ((v - min) / range) * (H - pad * 2);
    return [x, y, v];
  });
  const path = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return (
    <svg className="fleet-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
      {selectedIndex != null && pts[selectedIndex] && (
        <line
          x1={pts[selectedIndex][0]}
          y1={0}
          x2={pts[selectedIndex][0]}
          y2={H}
          stroke="currentColor"
          strokeWidth="1"
          strokeDasharray="2 2"
          opacity="0.35"
        />
      )}
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={path}
        opacity="0.55"
      />
      {pts.map(([x, y, v], i) => {
        const breach = isBreach(op, v, threshold);
        const sel = i === selectedIndex;
        const r = sel ? 3 : breach ? 2.4 : 1.6;
        return (
          <circle
            key={i}
            cx={x}
            cy={y}
            r={r}
            fill={breach ? "var(--danger)" : "currentColor"}
            opacity={sel ? 1 : breach ? 1 : 0.5}
            stroke={sel ? "var(--bg-elev)" : "none"}
            strokeWidth={sel ? 1.5 : 0}
          />
        );
      })}
    </svg>
  );
}

// Inline editor for a per-KPI threshold value. Reads from `tweaks.kpiThresholds`,
// writes back via `onChange(kpiId, newValue)`. Click the text → enters edit
// mode; Enter/blur to commit, Escape to cancel.
function ThresholdEditor({ kpiId, op, value, onChange }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(value));
  const startEdit = () => {
    setDraft(String(value));
    setEditing(true);
  };
  const commit = () => {
    const n = parseFloat(draft);
    if (Number.isFinite(n) && n >= 0 && n <= 100) onChange(kpiId, n);
    setEditing(false);
  };
  if (editing) {
    return (
      <span className="fleet-threshold editing">
        <span className="ft-label">Alert if {op}</span>
        <input
          type="number"
          className="ft-input"
          value={draft}
          autoFocus
          min={0}
          max={100}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            else if (e.key === "Escape") setEditing(false);
          }}
        />
        <span className="ft-unit">%</span>
      </span>
    );
  }
  return (
    <span className="fleet-threshold" onClick={startEdit} title="Click to edit threshold">
      Alert if {op} <strong>{value}%</strong>
    </span>
  );
}

function VsAvgPill({ delta }) {
  if (delta === 0 || Math.abs(delta) < 0.5) {
    return <span className="cc-kpi-delta flat">±0%</span>;
  }
  const up = delta > 0;
  return (
    <span className={"cc-kpi-delta " + (up ? "up" : "down")}>
      {up ? "▲" : "▼"} {Math.abs(Math.round(delta))}%
    </span>
  );
}

function KpiCard({ def, dayEntry, weekly, weekTotals, selectedIndex, threshold, onThresholdChange }) {
  const value = dayEntry[def.id];
  const breach = isBreach(def.op, value, threshold);
  const valueClass = breach
    ? "danger"
    : def.id === "deadheadPct"
      ? "warn"
      : def.tone === "success" ? "ok"
      : def.tone === "primary" ? "primary"
      : "";

  // "vs week avg" — derive from weekTotals using the matching key
  const weekAvgKey =
    def.id === "loads" ? "loadsPerDay" :
    def.id === "miles" ? "milesPerDay" :
    def.id === "revenue" ? "revenuePerDay" :
    def.id;
  const weekAvg = weekTotals?.[weekAvgKey];
  const deltaPct = weekAvg ? ((value - weekAvg) / weekAvg) * 100 : 0;

  return (
    <div className="cc-kpi-card fleet-kpi-card">
      <div className="cc-kpi-head">
        <span className="cc-kpi-label">{def.label}</span>
      </div>
      <div className={"cc-kpi-value " + valueClass}>
        {def.fmt(value)}{def.unit && <span className="unit">{def.unit}</span>}
      </div>
      <div className="cc-kpi-sub">
        <VsAvgPill delta={deltaPct}/>
        <span style={{color:"var(--text-faint)"}}>vs wk avg</span>
      </div>
      <div className={"cc-kpi-spark " + valueClass} style={{display:"flex"}}>
        <Sparkline weekly={weekly} weeklyKey={def.id} op={def.op} threshold={threshold} selectedIndex={selectedIndex}/>
      </div>
      {def.op && threshold != null && (
        <div className="fleet-threshold-row">
          <ThresholdEditor kpiId={def.id} op={def.op} value={threshold} onChange={onThresholdChange}/>
        </div>
      )}
    </div>
  );
}

// Compute booked / forecasted / to-procure for the selected day, using the SAME
// math the network grid uses (decompose() in explainer.jsx, exposed via
// procurementHero). The three numbers sum to `target`:
//   booked    — customer-committed inbound loads (already locked)
//   forecasted — covered by local driver balance (not yet locked but capacity exists)
//   toProcure — must actively source: this is "how many more loads to book"
function loadsBreakdown(cell) {
  if (!cell) return null;
  const target = cell.target || 0;
  const balance = cell.balance || 0;
  const incoming = cell.customerLoadsIncoming || 0;
  const booked = Math.min(incoming, target);
  const needToProcure = Math.max(0, target - booked);
  const forecasted = Math.min(balance, needToProcure);
  const toProcure = Math.max(0, needToProcure - balance);
  return { target, booked, forecasted, toProcure };
}

function LoadsToBookPanel({ regionCell, day, fleet }) {
  const bd = loadsBreakdown(regionCell);
  if (!bd) {
    return (
      <div className="loads-to-book-panel empty-state">
        <div className="ltb-headline">
          <span className="ltb-title">Loads to book</span>
          <span className="ltb-sub">No regional demand data for {day.full}</span>
        </div>
      </div>
    );
  }

  const { target, booked, forecasted, toProcure } = bd;
  const total = Math.max(target, booked + forecasted + toProcure);
  const pct = (n) => (total > 0 ? (n / total) * 100 : 0);
  const fullyBooked = toProcure === 0;
  const customer = fleet.primaryCustomerLabel || "the customer";

  return (
    <div className={"loads-to-book-panel" + (fullyBooked ? " is-booked" : " has-gap")}>
      <div className="ltb-headline">
        <div className="ltb-title-block">
          <span className="ltb-title">Loads to book</span>
          <span className="ltb-sub">{day.full}</span>
        </div>
        {fullyBooked ? (
          <div className="ltb-headline-num ok">
            <Icon.check/>
            <span className="big">All {target}</span>
            <span className="unit">loads covered</span>
          </div>
        ) : (
          <div className="ltb-headline-num warn">
            <span className="big">{toProcure}</span>
            <span className="unit">{toProcure === 1 ? "load still needs" : "loads still need"} to be booked</span>
          </div>
        )}
      </div>

      {!fullyBooked && (
        <>
          <div className="ltb-bar" role="img" aria-label={`${booked} booked, ${forecasted} forecasted, ${toProcure} to procure`}>
            <div className="ltb-bar-seg booked" style={{ width: pct(booked) + "%" }} title={`${booked} booked`}/>
            <div className="ltb-bar-seg forecasted" style={{ width: pct(forecasted) + "%" }} title={`${forecasted} forecasted`}/>
            <div className="ltb-bar-seg procure" style={{ width: pct(toProcure) + "%" }} title={`${toProcure} to procure`}/>
          </div>

          <div className="ltb-chips">
            <span className="ltb-chip booked">
              <span className="dot"/> Booked <strong>{booked}</strong>
              <span className="hint">committed by {customer}</span>
            </span>
            <span className="ltb-chip forecasted">
              <span className="dot"/> Forecasted <strong>{forecasted}</strong>
              <span className="hint">covered by current capacity</span>
            </span>
            <span className="ltb-chip procure">
              <span className="dot"/> To procure <strong>{toProcure}</strong>
              <span className="hint">need spot loads / brokerage</span>
            </span>
          </div>

          <div className="ltb-cta-row">
            <button className="btn btn-primary btn-sm">
              <Icon.bell/> Find {toProcure} spot load{toProcure !== 1 ? "s" : ""}
            </button>
            <button className="btn btn-secondary btn-sm">
              <Icon.swap/> Open procurement
            </button>
          </div>
        </>
      )}

      {fullyBooked && (
        <div className="ltb-empty-msg">
          {customer} demand is fully covered by current capacity. No procurement action needed.
        </div>
      )}
    </div>
  );
}

// Inline panel that folds the old DetailDrawer "recommended actions" block into
// the main view. Same `deriveFleetActions` source as the (now removed) drawer.
function FleetActionsPanel({ fleet, day, dayEntry, kpiThresholds, weekTotals }) {
  const actions = useMemo(
    () => deriveFleetActions(fleet, day, dayEntry, kpiThresholds, weekTotals),
    [fleet, day, dayEntry, kpiThresholds, weekTotals]
  );
  const breachCount = actions.filter(a => a.tone === "warning" || a.tone === "danger").length;

  return (
    <div className="fleet-actions-panel">
      <div className="fleet-actions-head">
        <span className="title">Recommended actions</span>
        <span
          className="sub"
          style={{
            color: breachCount > 0 ? "var(--warning)" : "var(--success)",
            textTransform: "uppercase",
            fontWeight: 500,
            letterSpacing: "0.04em",
          }}
        >
          {breachCount > 0
            ? `${breachCount} breach${breachCount !== 1 ? "es" : ""}`
            : "On plan"}
        </span>
      </div>

      {actions.map((a) => {
        const IconC = Icon[a.icon] || Icon.info;
        const wrapClass =
          "recommendation" +
          (a.tone === "ok" ? " ok" : a.tone === "primary" ? " balanced-ok" : "");
        return (
          <div key={a.id} className={wrapClass}>
            <div
              className="head"
              style={{
                color: a.color,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span style={{display:"inline-flex", alignItems:"center", gap:6}}>
                <IconC/> {a.title}
              </span>
              {a.confidence != null && ConfidencePill && (
                <ConfidencePill score={a.confidence} label="Match"/>
              )}
            </div>
            <div className="body">{a.body}</div>
            <div className="cta" style={{display:"flex", gap:6, flexWrap:"wrap"}}>
              {a.ctas.map((cta, i) => {
                const CtaIcon = cta.icon ? (Icon[cta.icon] || null) : null;
                return (
                  <button
                    key={i}
                    className={cta.primary ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
                  >
                    {CtaIcon && <CtaIcon/>} {cta.label}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function FleetOperations({ fleet, data, kpiThresholds, onThresholdChange, onResetThresholds, selectedDay, onSelectDay, launched, onLaunchAgent, nowTick }) {
  const weekTotals = useMemo(() => computeWeekTotals(fleet), [fleet]);
  const region = useMemo(
    () => data.regions.find((r) => r.id === fleet.regionId),
    [data.regions, fleet.regionId]
  );
  if (!fleet || !weekTotals) return null;

  const safeSelected = Math.max(0, Math.min(selectedDay ?? 0, fleet.weekly.length - 1));
  const day = data.days[safeSelected];
  const dayEntry = fleet.weekly[safeSelected];
  const regionCell = data.cells?.[fleet.regionId]?.[safeSelected];

  const isCustomThresholds =
    kpiThresholds.utilizationPct !== DEFAULT_KPI_THRESHOLDS.utilizationPct ||
    kpiThresholds.deadheadPct    !== DEFAULT_KPI_THRESHOLDS.deadheadPct    ||
    kpiThresholds.onTimePct      !== DEFAULT_KPI_THRESHOLDS.onTimePct;

  return (
    <div className="fleet-ops">
      <div className="fleet-ops-header">
        <div className="fleet-ops-title">
          <div className="fleet-ops-name">
            <Icon.truck/>
            <span>{fleet.name}</span>
            <span className="fleet-ops-type">{fleet.type}</span>
          </div>
          <div className="fleet-ops-meta">
            Region <strong>{region ? region.name : fleet.regionId}</strong>
            {" · "}<strong>{fleet.drivers}</strong> drivers
            {" · "}<strong>{fleet.tractors}</strong> tractors
          </div>
        </div>
        <div className="fleet-ops-week">
          <span className="k">7-day revenue</span>
          <span className="v">${weekTotals.revenueWeek.toLocaleString()}</span>
          <span className="sep">·</span>
          <span className="k">{weekTotals.loadsWeek} loads</span>
        </div>
      </div>

      <FleetDayPicker
        days={data.days}
        weekly={fleet.weekly}
        kpiThresholds={kpiThresholds}
        weekTotals={weekTotals}
        selectedDay={safeSelected}
        onSelectDay={onSelectDay}
      />

      <div className="fleet-kpi-strip">
        {KPI_DEFS.map((def) => (
          <KpiCard
            key={def.id}
            def={def}
            dayEntry={dayEntry}
            weekly={fleet.weekly}
            weekTotals={weekTotals}
            selectedIndex={safeSelected}
            threshold={def.op ? kpiThresholds[def.id] : null}
            onThresholdChange={onThresholdChange}
          />
        ))}
      </div>

      {isCustomThresholds && (
        <div className="fleet-threshold-reset">
          <span>Custom thresholds in effect</span>
          <button className="link-btn" onClick={onResetThresholds}>
            Reset to defaults
          </button>
        </div>
      )}

      <LoadsToBookPanel regionCell={regionCell} day={day} fleet={fleet}/>

      <FleetActionsPanel
        fleet={fleet}
        day={day}
        dayEntry={dayEntry}
        kpiThresholds={kpiThresholds}
        weekTotals={weekTotals}
      />

      <div className="fleet-day-strip-wrap">
        <div className="fleet-day-strip-title">
          <span>Driver timeline</span>
          <span className="sub">
            One row per modeled driver. Click an orange bar to launch a procurement agent.
          </span>
        </div>
        <FleetGantt
          fleet={fleet}
          days={data.days}
          cells={data.cells}
          selectedDay={safeSelected}
          launched={launched}
          onLaunchAgent={onLaunchAgent}
          nowTick={nowTick}
        />
      </div>
    </div>
  );
}
